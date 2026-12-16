package profile

import (
	"flag"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
)

var update = flag.Bool("update", false, "rewrite the synthetic profiles in testdata")

// synthLine is a line in a simulated program. effect is the program speedup
// when the line is sped up by 100%; the simulated response is linear.
type synthLine struct {
	loc     string
	samples int
	effect  float64
}

// The simulated program is example/main.go: checksum dominates, parse is
// cheap, and runtime/time lines barely matter.
var before = []synthLine{
	{"/home/dev/cozgo/example/main.go:28", 4500, 0.45},
	{"/home/dev/cozgo/example/main.go:29", 3800, 0.38},
	{"/home/dev/cozgo/example/main.go:27", 600, 0.06},
	{"/home/dev/cozgo/example/main.go:20", 700, 0.07},
	{"/home/dev/cozgo/example/main.go:42", 90, 0.01},
	{"/usr/local/go/src/time/time.go:1180", 60, 0.005},
	{"/usr/local/go/src/runtime/malloc.go:1010", 40, 0},
	{"/home/dev/go/pkg/mod/github.com/urjitbhatia/cozgo@v0.1.0/coz.go:112", 30, 0},
	{"/usr/include/coz.h:150", 50, 0}, // instrumentation overhead; must be ignored
}

// beforePeriod is the simulated time per request of the "before" program.
const beforePeriod = 30e3 // ns

// afterPeriod is the time per request once checksum (lines 27-29, 89% of the
// time) has been made 3x faster: 1 - 0.89*(2/3) of the original.
const afterPeriod = beforePeriod * (1 - 0.89*2/3)

// after is that faster program. Each line's effect is its share of the new,
// shorter request: checksum's shrank and parse's grew.
var after = []synthLine{
	{"/home/dev/cozgo/example/main.go:28", 2300, 0.45 / 3 / (afterPeriod / beforePeriod)},
	{"/home/dev/cozgo/example/main.go:29", 2000, 0.38 / 3 / (afterPeriod / beforePeriod)},
	{"/home/dev/cozgo/example/main.go:27", 500, 0.06 / 3 / (afterPeriod / beforePeriod)},
	{"/home/dev/cozgo/example/main.go:20", 900, 0.07 / (afterPeriod / beforePeriod)},
	{"/home/dev/cozgo/example/main.go:42", 120, 0.01 / (afterPeriod / beforePeriod)},
	{"/usr/local/go/src/time/time.go:1180", 80, 0.005 / (afterPeriod / beforePeriod)},
	{"/usr/local/go/src/runtime/malloc.go:1010", 40, 0},
	{"/home/dev/go/pkg/mod/github.com/urjitbhatia/cozgo@v0.1.0/coz.go:112", 30, 0},
	{"/usr/include/coz.h:150", 50, 0},
}

// num is a preformatted number, written unquoted in JSON.
type num string

// writeSynthetic writes a simulated Coz profile. With legacy, it uses the
// tab-separated format of Coz 0.2; otherwise JSON lines.
func writeSynthetic(w io.Writer, lines []synthLine, period float64, runs, experiments int, legacy bool, seed int64) {
	rnd := rand.New(rand.NewSource(seed))
	total := 0
	for _, l := range lines {
		total += l.samples
	}
	pick := func() synthLine {
		n := rnd.Intn(total)
		for _, l := range lines {
			if n < l.samples {
				return l
			}
			n -= l.samples
		}
		return lines[0]
	}
	noise := func() float64 { return 1 + rnd.NormFloat64()*0.02 }
	emit := func(typ string, kv ...any) {
		if legacy {
			fmt.Fprint(w, typ)
			for i := 0; i < len(kv); i += 2 {
				k := kv[i].(string)
				if k == "selected_samples" {
					k = "selected-samples"
				}
				fmt.Fprintf(w, "\t%s=%v", k, kv[i+1])
			}
			fmt.Fprintln(w)
			return
		}
		fmt.Fprintf(w, `{"type":%q`, typ)
		for i := 0; i < len(kv); i += 2 {
			switch v := kv[i+1].(type) {
			case string:
				fmt.Fprintf(w, `,%q:%q`, kv[i], v)
			default:
				fmt.Fprintf(w, `,%q:%v`, kv[i], v)
			}
		}
		fmt.Fprintln(w, "}")
	}

	for run := 0; run < runs; run++ {
		emit("startup", "time", 1_700_000_000_000_000_000+int64(run)*1e11)
		var elapsed int64
		for e := 0; e < experiments/runs; e++ {
			l := pick()
			speedup := 0.0
			if rnd.Float64() >= 0.5 {
				speedup = float64(1+rnd.Intn(20)) * 0.05
			}
			duration := int64(5e8 * (1 + rnd.Float64()))
			elapsed += duration
			effect := l.effect * speedup
			visits := int64(float64(duration) / (period * (1 - effect)) * noise())
			emit("experiment", "selected", l.loc, "speedup", num(fmt.Sprintf("%.2f", speedup)),
				"duration", duration, "selected_samples", rnd.Intn(200))
			emit("throughput-point", "name", "requests", "delta", visits)
			// Coz's viewer negates latency curves, so a helpful line shows up
			// as a rise in the measured value.
			rate := float64(visits) / float64(duration)
			diff := period * (1 + effect) * rate * noise()
			emit("latency-point", "name", "request", "arrivals", visits, "departures", visits,
				"difference", num(fmt.Sprintf("%.4f", diff)))
			if e%100 == 99 {
				emit("runtime", "time", elapsed)
				for _, l := range lines {
					emit("samples", "location", l.loc, "count", l.samples*(e+1)/(experiments/runs))
				}
			}
		}
		emit("runtime", "time", elapsed)
		for _, l := range lines {
			emit("samples", "location", l.loc, "count", l.samples)
		}
	}
}

func TestWriteSyntheticTestdata(t *testing.T) {
	if !*update {
		t.Skip("run with -update to rewrite testdata")
	}
	for name, run := range map[string]struct {
		lines  []synthLine
		period float64
	}{"synthetic-before.coz": {before, beforePeriod}, "synthetic-after.coz": {after, afterPeriod}} {
		f, err := os.Create(filepath.Join("testdata", name))
		if err != nil {
			t.Fatal(err)
		}
		writeSynthetic(f, run.lines, run.period, 2, 1200, false, 1)
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
