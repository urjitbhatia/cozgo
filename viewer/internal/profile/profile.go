// Package profile parses Coz causal profiles and turns them into speedup
// curves.
//
// It accepts both formats Coz writes: JSON lines (Coz 0.3 and later) and the
// older tab-separated key=value lines. The analysis follows Coz's own viewer,
// so the numbers match what `coz plot` shows.
package profile

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"
)

// minDelta is the fewest progress-point visits an experiment bin needs to be
// used, as in Coz's viewer.
const minDelta = 5

// Kind is the type of a progress point.
type Kind string

const (
	Throughput Kind = "throughput" // maximize visits per unit of time
	Latency    Kind = "latency"    // minimize time between Begin and End
)

// Profile is the analyzed result of one .coz file.
type Profile struct {
	Name        string   `json:"name"`
	Runs        int      `json:"runs"`        // program runs appended to the file
	Experiments int      `json:"experiments"` // experiments used (coz.h's own lines excluded)
	RuntimeNS   int64    `json:"runtimeNs"`   // total run time across runs
	Points      []Point  `json:"points"`
	Lines       []Line   `json:"lines"` // lines with at least one usable curve, by Impact
	Warnings    []string `json:"warnings,omitempty"`
}

// Point is a progress point seen in the profile.
type Point struct {
	Name string `json:"name"`
	Kind Kind   `json:"kind"`
	// BaselineNS is the measured time per unit of progress with no virtual
	// speedup: nanoseconds between visits for a throughput point, or mean
	// nanoseconds per transaction for a latency point. Zero if unknown. It
	// turns relative speedups into times that compare across runs:
	// time at speedup s = BaselineNS * (1 - ProgramSpeedup(s)).
	BaselineNS float64 `json:"baselineNs"`
}

// Line is a source line Coz ran experiments on.
type Line struct {
	Location    string   `json:"location"` // file:line as Coz wrote it
	File        string   `json:"file"`
	Line        int      `json:"line"`
	Samples     uint64   `json:"samples"`
	Experiments int      `json:"experiments"`
	Series      []Series `json:"series"` // one per progress point with data
	Impact      float64  `json:"impact"` // best Series.Impact
}

// Series is the speedup curve of one line for one progress point.
type Series struct {
	Point        string        `json:"point"`
	Measurements []Measurement `json:"measurements"` // sorted by Speedup
	// Impact is the mean program speedup over the line speedups tested: the
	// area under the curve divided by its width. It is Coz's ranking metric.
	Impact float64 `json:"impact"`
	// Max is the largest program speedup measured.
	Max float64 `json:"max"`
}

// Measurement is one point on a speedup curve.
type Measurement struct {
	Speedup        float64 `json:"speedup"`        // virtual speedup of the line, 0..1
	ProgramSpeedup float64 `json:"programSpeedup"` // resulting speedup of the progress point
	Experiments    int     `json:"experiments"`    // experiments pooled into this measurement
}

// record is one parsed line of a .coz file. Field names follow Coz's JSON.
type record struct {
	Type        string  `json:"type"`
	Time        int64   `json:"time"`
	Selected    string  `json:"selected"`
	Speedup     float64 `json:"speedup"`
	Duration    int64   `json:"duration"`
	Name        string  `json:"name"`
	Delta       int64   `json:"delta"`
	Arrivals    int64   `json:"arrivals"`
	Departures  int64   `json:"departures"`
	Difference  float64 `json:"difference"`
	Location    string  `json:"location"`
	Count       uint64  `json:"count"`
	SelSamples  int64   `json:"selected_samples"`
	legacyPoint string
}

func parseRecord(s string) (record, error) {
	var r record
	if strings.HasPrefix(s, "{") {
		err := json.Unmarshal([]byte(s), &r)
		return r, err
	}
	fields := strings.Split(s, "\t")
	r.Type = fields[0]
	for _, f := range fields[1:] {
		k, v, ok := strings.Cut(f, "=")
		if !ok {
			continue
		}
		var err error
		switch k {
		case "time":
			r.Time, err = strconv.ParseInt(v, 10, 64)
		case "selected":
			r.Selected = v
		case "speedup":
			r.Speedup, err = strconv.ParseFloat(v, 64)
		case "duration":
			r.Duration, err = strconv.ParseInt(v, 10, 64)
		case "name":
			r.Name = v
		case "delta":
			r.Delta, err = strconv.ParseInt(v, 10, 64)
		case "arrivals":
			r.Arrivals, err = strconv.ParseInt(v, 10, 64)
		case "departures":
			r.Departures, err = strconv.ParseInt(v, 10, 64)
		case "difference":
			r.Difference, err = strconv.ParseFloat(v, 64)
		case "location":
			r.Location = v
		case "count":
			r.Count, err = strconv.ParseUint(v, 10, 64)
		case "type": // very old "progress-point" records carry type=source|...
			r.legacyPoint = v
		}
		if err != nil {
			return r, fmt.Errorf("field %s: %w", k, err)
		}
	}
	return r, nil
}

// bin pools every experiment for one (line, point, speedup).
type bin struct {
	kind        Kind
	delta       int64
	arrivals    int64
	difference  float64 // duration-weighted mean of arrivals - departures
	duration    int64
	experiments int
}

// value returns the quantity to compare against the baseline: the period
// between visits for throughput, or the mean latency (Little's law).
func (b *bin) value() float64 {
	if b.duration < 0 {
		return math.NaN()
	}
	if b.kind == Throughput {
		return float64(b.duration) / float64(b.delta)
	}
	rate := float64(b.arrivals) / float64(b.duration)
	return b.difference / rate
}

func (b *bin) enough() bool {
	if b.kind == Throughput {
		return b.delta >= minDelta
	}
	return b.arrivals >= minDelta
}

// speedupKey turns Coz's speedups (multiples of 0.05) into exact map keys.
func speedupKey(s float64) int { return int(math.Round(s * 100)) }

// Parse reads a .coz file. name is used as Profile.Name.
func Parse(name string, r io.Reader) (*Profile, error) {
	p := &Profile{Name: name}
	data := map[string]map[string]map[int]*bin{} // line -> point -> speedup -> bin
	kinds := map[string]Kind{}
	expPerLine := map[string]int{}
	totalSamples := map[string]uint64{}
	runSamples := map[string]uint64{} // cumulative within a run; last value wins
	var runRuntime int64
	endRun := func() {
		for k, v := range runSamples {
			totalSamples[k] += v
		}
		runSamples = map[string]uint64{}
		p.RuntimeNS += runRuntime
		runRuntime = 0
	}

	var cur *record
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for n := 1; sc.Scan(); n++ {
		text := strings.TrimSpace(sc.Text())
		if text == "" {
			continue
		}
		rec, err := parseRecord(text)
		if err != nil {
			return nil, fmt.Errorf("%s:%d: %w", name, n, err)
		}
		switch rec.Type {
		case "startup":
			if p.Runs > 0 {
				endRun()
			}
			p.Runs++
			cur = nil
		case "shutdown":
		case "runtime":
			runRuntime = rec.Time
		case "samples":
			runSamples[rec.Location] = rec.Count
		case "experiment":
			cur = nil
			// Experiments on coz.h's own lines measure instrumentation overhead.
			if strings.Contains(rec.Selected, "/coz.h:") {
				continue
			}
			rec := rec
			cur = &rec
			p.Experiments++
			expPerLine[rec.Selected]++
		case "throughput-point", "throughput_point", "progress-point", "latency-point", "latency_point":
			if cur == nil {
				continue
			}
			kind := Throughput
			if strings.HasPrefix(rec.Type, "latency") {
				kind = Latency
			}
			kinds[rec.Name] = kind
			points := data[cur.Selected]
			if points == nil {
				points = map[string]map[int]*bin{}
				data[cur.Selected] = points
			}
			bins := points[rec.Name]
			if bins == nil {
				bins = map[int]*bin{}
				points[rec.Name] = bins
			}
			k := speedupKey(cur.Speedup)
			b := bins[k]
			if b == nil {
				b = &bin{kind: kind}
				bins[k] = b
			}
			b.experiments++
			if kind == Throughput {
				b.delta += rec.Delta
			} else {
				b.arrivals += rec.Arrivals
				total := b.duration + cur.Duration
				if b.duration == 0 || total == 0 {
					b.difference = rec.Difference
				} else {
					b.difference = b.difference*float64(b.duration)/float64(total) +
						rec.Difference*float64(cur.Duration)/float64(total)
				}
			}
			b.duration += cur.Duration
		default:
			p.Warnings = append(p.Warnings, fmt.Sprintf("line %d: unknown record type %q", n, rec.Type))
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	endRun()

	for name, kind := range kinds {
		p.Points = append(p.Points, Point{Name: name, Kind: kind, BaselineNS: baseline(data, name)})
	}
	sort.Slice(p.Points, func(i, j int) bool { return p.Points[i].Name < p.Points[j].Name })

	for loc, points := range data {
		line := Line{Location: loc, Samples: totalSamples[loc], Experiments: expPerLine[loc]}
		line.File, line.Line = splitLocation(loc)
		for _, pt := range p.Points {
			if s, ok := curve(pt.Name, points[pt.Name]); ok {
				line.Series = append(line.Series, s)
				if len(line.Series) == 1 || s.Impact > line.Impact {
					line.Impact = s.Impact
				}
			}
		}
		if len(line.Series) > 0 {
			p.Lines = append(p.Lines, line)
		}
	}
	sort.Slice(p.Lines, func(i, j int) bool {
		if p.Lines[i].Impact != p.Lines[j].Impact {
			return p.Lines[i].Impact > p.Lines[j].Impact
		}
		return p.Lines[i].Location < p.Lines[j].Location
	})

	if p.Experiments == 0 {
		p.Warnings = append(p.Warnings, "The profile has no experiments. Check that the program reaches a progress point, was built with debug info, and ran for at least a few seconds.")
	}
	return p, nil
}

// baseline pools the zero-speedup experiments of every line for one progress
// point, weighting each line's value by how long its experiments ran.
func baseline(data map[string]map[string]map[int]*bin, point string) float64 {
	// Sum in a fixed order so results are reproducible to the last bit.
	locs := make([]string, 0, len(data))
	for loc := range data {
		locs = append(locs, loc)
	}
	sort.Strings(locs)
	var sum, weight float64
	for _, loc := range locs {
		b := data[loc][point][0]
		if b == nil || !b.enough() {
			continue
		}
		v := b.value()
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			continue
		}
		sum += v * float64(b.duration)
		weight += float64(b.duration)
	}
	if weight == 0 {
		return 0
	}
	return sum / weight
}

// curve computes the speedup curve for one line and progress point. It needs a
// usable baseline (speedup 0) and at least one other speedup.
func curve(point string, bins map[int]*bin) (Series, bool) {
	s := Series{Point: point}
	base, ok := bins[0]
	if !ok || !base.enough() {
		return s, false
	}
	bv := base.value()
	if math.IsNaN(bv) || math.IsInf(bv, 0) || bv == 0 {
		return s, false
	}
	for k, b := range bins {
		if !b.enough() {
			continue
		}
		v := b.value()
		if math.IsNaN(v) || math.IsInf(v, 0) {
			continue
		}
		ps := (bv - v) / bv
		if b.kind == Latency {
			// Coz's viewer negates latency curves; do the same so results
			// match `coz plot`.
			ps = -ps
		}
		if ps == 0 {
			ps = 0 // not -0 in JSON
		}
		if ps < -1 || ps > 2 { // Coz's viewer drops these as noise too.
			continue
		}
		s.Measurements = append(s.Measurements, Measurement{
			Speedup:        float64(k) / 100,
			ProgramSpeedup: ps,
			Experiments:    b.experiments,
		})
	}
	if len(s.Measurements) < 2 {
		return s, false
	}
	sort.Slice(s.Measurements, func(i, j int) bool { return s.Measurements[i].Speedup < s.Measurements[j].Speedup })

	var area float64
	ms := s.Measurements
	s.Max = ms[0].ProgramSpeedup
	for i := 1; i < len(ms); i++ {
		area += (ms[i].ProgramSpeedup + ms[i-1].ProgramSpeedup) / 2 * (ms[i].Speedup - ms[i-1].Speedup)
		s.Max = math.Max(s.Max, ms[i].ProgramSpeedup)
	}
	if width := ms[len(ms)-1].Speedup - ms[0].Speedup; width > 0 {
		s.Impact = area / width
	}
	return s, true
}

// splitLocation splits "path/file.go:123" into its file and line.
func splitLocation(loc string) (string, int) {
	i := strings.LastIndexByte(loc, ':')
	if i < 0 {
		return loc, 0
	}
	n, err := strconv.Atoi(loc[i+1:])
	if err != nil {
		return loc, 0
	}
	return loc[:i], n
}
