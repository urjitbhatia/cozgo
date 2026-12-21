package source

import (
	"os"
	"path/filepath"
	"testing"
)

func TestClassify(t *testing.T) {
	r := &Resolver{goroot: "/usr/local/go"}
	for path, want := range map[string]Info{
		"/usr/local/go/src/runtime/malloc.go":                          {Scope: Go},
		"/opt/other/go/src/encoding/json/encode.go":                    {Scope: Go},
		"/home/me/go/pkg/mod/github.com/!burnt!sushi/toml@v1.3.2/x.go": {Scope: Dep, Module: "github.com/BurntSushi/toml@v1.3.2"},
		"/home/me/svc/main.go":                                         {Scope: App},
		"/home/me/go/src/github.com/me/svc/main.go":                    {Scope: App},
		"/usr/include/c++/13/bits/stl_vector.h":                        {Scope: C},
	} {
		if got := r.Classify(path); got != want {
			t.Errorf("Classify(%s) = %+v, want %+v", path, got, want)
		}
	}
}

func TestLookup(t *testing.T) {
	dir := t.TempDir()
	src := `package demo

type T struct{}

func (t *T) Method() {
	f := func() {
		_ = 1
	}
	f()
}

func Plain() {}
`
	if err := os.MkdirAll(filepath.Join(dir, "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pkg", "demo.go"), []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	r := NewResolver([]string{dir}, nil)
	// Recorded on another machine: found by suffix under the root.
	for line, want := range map[int]string{5: "(*T).Method", 7: "(*T).Method.func", 9: "(*T).Method", 12: "Plain", 1: ""} {
		info := r.Lookup("/build/ci/pkg/demo.go", line)
		if !info.Found || info.Func != want || info.Package != "demo" {
			t.Errorf("line %d: %+v, want func %q", line, info, want)
		}
	}
	// A bare file name must not match by suffix.
	if r.Lookup("/elsewhere/demo.go", 5).Found {
		t.Error("matched on file name alone")
	}
	// Explicit mappings.
	r = NewResolver(nil, []Mapping{{From: "/app", To: dir}})
	if !r.Lookup("/app/pkg/demo.go", 5).Found {
		t.Error("mapping not applied")
	}
	start, lines, ok := r.Snippet("/app/pkg/demo.go", 2, 1)
	if !ok || start != 1 || len(lines) != 3 || lines[0] != "package demo" {
		t.Errorf("Snippet = %d %q %v", start, lines, ok)
	}
}
