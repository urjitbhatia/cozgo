package cozgo

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// stubSource stands in for libcoz: it hands out counters and logs each
// registration, so tests can check what cozgo asks Coz for.
const stubSource = `
#include <stdio.h>
#include <stdlib.h>
typedef struct { size_t count; size_t backoff; } coz_counter_t;
coz_counter_t* _coz_get_counter(int type, const char* name) {
	FILE* f = fopen(getenv("COZGO_STUB_LOG"), "a");
	if (f) { fprintf(f, "%d %s\n", type, name); fclose(f); }
	return calloc(1, sizeof(coz_counter_t));
}
`

// TestMain runs the tests, then runs them again with the stub preloaded, the same way
// `coz run` preloads libcoz.
func TestMain(m *testing.M) {
	if os.Getenv("COZGO_STUB_LOG") != "" || runtime.GOOS != "linux" {
		os.Exit(m.Run())
	}
	// First run without Coz: tests that need the stub skip themselves.
	if code := m.Run(); code != 0 {
		os.Exit(code)
	}
	cc, err := exec.LookPath("cc")
	if err != nil {
		os.Exit(0)
	}
	dir, err := os.MkdirTemp("", "cozgo-stub")
	if err != nil {
		panic(err)
	}
	src := filepath.Join(dir, "stub.c")
	lib := filepath.Join(dir, "libstub.so")
	if err := os.WriteFile(src, []byte(stubSource), 0o600); err != nil {
		panic(err)
	}
	if out, err := exec.Command(cc, "-shared", "-fPIC", "-o", lib, src).CombinedOutput(); err != nil {
		panic(string(out))
	}
	cmd := exec.Command(os.Args[0], os.Args[1:]...)
	cmd.Env = append(os.Environ(), "LD_PRELOAD="+lib, "COZGO_STUB_LOG="+filepath.Join(dir, "log"))
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	err = cmd.Run()
	os.RemoveAll(dir)
	if ee, ok := err.(*exec.ExitError); ok {
		os.Exit(ee.ExitCode())
	} else if err != nil {
		panic(err)
	}
}

func requireStub(t *testing.T) {
	t.Helper()
	if os.Getenv("COZGO_STUB_LOG") == "" {
		t.Skip("needs a C compiler on linux to build the libcoz stub")
	}
	if !isEnabled() {
		t.Fatal("stub is preloaded but cozgo did not find _coz_get_counter")
	}
}

func registrations(t *testing.T) []string {
	t.Helper()
	b, err := os.ReadFile(os.Getenv("COZGO_STUB_LOG"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	sort.Strings(lines)
	return lines
}

func wantCount(t *testing.T, cache string, key any, want uint64) {
	t.Helper()
	caches := map[string]*sync.Map{"begin": &beginCounters, "end": &endCounters, "throughput": &throughputCounters, "pc": &pcCounters}
	got, ok := loadCount(caches[cache], key)
	if !ok {
		t.Fatalf("%s counter %v was never created", cache, key)
	}
	if got != want {
		t.Errorf("%s counter %v = %d, want %d", cache, key, got, want)
	}
}

// Regression test: names after the first used to be counted under the first
// name, because coz.h caches the counter per call site.
func TestDistinctNamesGetDistinctCounters(t *testing.T) {
	requireStub(t)
	for i := 0; i < 3; i++ {
		Begin("a")
		Begin("b")
		NamedProgress("x")
		NamedProgress("y")
		NamedProgress("y")
		End("a")
		End("b")
	}
	wantCount(t, "begin", "a", 3)
	wantCount(t, "begin", "b", 3)
	wantCount(t, "end", "a", 3)
	wantCount(t, "end", "b", 3)
	wantCount(t, "throughput", "x", 3)
	wantCount(t, "throughput", "y", 6)

	got := strings.Join(registrations(t), ",")
	for _, want := range []string{"1 x", "1 y", "2 a", "2 b", "3 a", "3 b"} {
		if !strings.Contains(got, want) {
			t.Errorf("registrations %q missing %q", got, want)
		}
	}
}

func TestProgressUsesCallerLocation(t *testing.T) {
	requireStub(t)
	for i := 0; i < 2; i++ {
		Progress() // first site
		Progress() // second site
	}
	_, file, line, _ := runtime.Caller(0)
	first := file + ":" + strconv.Itoa(line-3)
	second := file + ":" + strconv.Itoa(line-2)
	wantCount(t, "throughput", first, 2)
	wantCount(t, "throughput", second, 2)
}

func TestNoProfilerIsNoop(t *testing.T) {
	if os.Getenv("COZGO_STUB_LOG") != "" {
		t.Skip("stub is loaded")
	}
	Begin("a")
	End("a")
	NamedProgress("x")
	Progress()
	if isEnabled() {
		t.Fatal("enabled without libcoz")
	}
}

func BenchmarkNamedProgress(b *testing.B) {
	for i := 0; i < b.N; i++ {
		NamedProgress("bench")
	}
}

func BenchmarkProgress(b *testing.B) {
	for i := 0; i < b.N; i++ {
		Progress()
	}
}
