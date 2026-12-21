package profile

import (
	"bytes"
	"math"
	"os"
	"reflect"
	"strings"
	"testing"
)

func parseSynthetic(t *testing.T, lines []synthLine, legacy bool) *Profile {
	t.Helper()
	var buf bytes.Buffer
	writeSynthetic(&buf, lines, beforePeriod, 2, 2400, legacy, 7)
	p, err := Parse("synthetic", &buf)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestFormatsAgree(t *testing.T) {
	j := parseSynthetic(t, before, false)
	l := parseSynthetic(t, before, true)
	if !reflect.DeepEqual(j, l) {
		t.Fatal("JSON and legacy profiles of the same data parsed differently")
	}
}

func TestRecoversSimulatedEffects(t *testing.T) {
	p := parseSynthetic(t, before, false)
	if len(p.Warnings) > 0 {
		t.Fatalf("warnings: %v", p.Warnings)
	}
	if p.Runs != 2 {
		t.Errorf("Runs = %d, want 2", p.Runs)
	}
	if got := []string{p.Points[0].Name, p.Points[1].Name}; got[0] != "request" || got[1] != "requests" {
		t.Errorf("points = %v", got)
	}
	for _, pt := range p.Points {
		if math.Abs(pt.BaselineNS-beforePeriod)/beforePeriod > 0.02 {
			t.Errorf("%s BaselineNS = %.0f, want ~%.0f", pt.Name, pt.BaselineNS, beforePeriod)
		}
	}
	if p.Lines[0].Location != before[0].loc {
		t.Errorf("top line = %s, want %s", p.Lines[0].Location, before[0].loc)
	}
	byLoc := map[string]Line{}
	for _, l := range p.Lines {
		byLoc[l.Location] = l
		if strings.Contains(l.Location, "coz.h") {
			t.Errorf("coz.h line was not excluded")
		}
	}
	for _, sl := range before[:4] {
		l, ok := byLoc[sl.loc]
		if !ok {
			t.Errorf("%s missing", sl.loc)
			continue
		}
		if l.Samples != uint64(2*sl.samples) {
			t.Errorf("%s samples = %d, want %d (summed over 2 runs)", sl.loc, l.Samples, 2*sl.samples)
		}
		for _, s := range l.Series {
			// Linear response: mean over speedups 0..1 is effect/2, max is effect.
			if math.Abs(s.Max-sl.effect) > 0.05 {
				t.Errorf("%s %s Max = %.3f, want ~%.3f", sl.loc, s.Point, s.Max, sl.effect)
			}
			if math.Abs(s.Impact-sl.effect/2) > 0.03 {
				t.Errorf("%s %s Impact = %.3f, want ~%.3f", sl.loc, s.Point, s.Impact, sl.effect/2)
			}
		}
	}
}

func TestEdgeCases(t *testing.T) {
	p, err := Parse("x", strings.NewReader("startup\ttime=1\nbogus\ta=1\n"))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 2 {
		t.Errorf("warnings = %q, want unknown-record and no-experiments", p.Warnings)
	}
	if _, err := Parse("x", strings.NewReader(`{"type":"experiment","speedup":"oops"}`)); err == nil {
		t.Error("malformed JSON was accepted")
	}
}

func TestTestdataParses(t *testing.T) {
	for _, name := range []string{"testdata/synthetic-before.coz", "testdata/synthetic-after.coz"} {
		f, err := os.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		p, err := Parse(name, f)
		f.Close()
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if len(p.Lines) == 0 || len(p.Warnings) > 0 {
			t.Errorf("%s: %d lines, warnings %q", name, len(p.Lines), p.Warnings)
		}
	}
}
