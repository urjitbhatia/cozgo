// Package source maps the file:line locations in a Coz profile back to Go
// source on this machine: it finds the file, says whether it belongs to the
// program, a dependency or the Go distribution, and names the enclosing
// function.
package source

import (
	"bufio"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// Scope says who owns a source file.
type Scope string

const (
	App Scope = "app" // the program being profiled
	Dep Scope = "dep" // a module from the module cache
	Go  Scope = "go"  // the Go distribution: runtime and standard library
	C   Scope = "c"   // system C/C++ sources and headers
)

// Info describes a source location.
type Info struct {
	Scope    Scope  `json:"scope"`
	Module   string `json:"module,omitempty"` // module@version for Dep
	Package  string `json:"package,omitempty"`
	Func     string `json:"func,omitempty"` // e.g. "checksum" or "(*Server).Handle"
	Resolved string `json:"-"`              // path on this machine, if found
	Found    bool   `json:"found"`
}

// Mapping rewrites a path prefix, for profiles recorded on another machine or
// in a container: /app=/Users/me/project.
type Mapping struct{ From, To string }

// Resolver finds source files. It is safe for concurrent use.
type Resolver struct {
	roots    []string // tried in order for paths that do not exist as written
	goroot   string
	modcache string
	mappings []Mapping

	mu    sync.Mutex
	files map[string]*file
}

type file struct {
	path  string
	lines []string
	pkg   string
	funcs []funcRange
}

type funcRange struct {
	name       string
	start, end int
}

// NewResolver returns a resolver that looks for files in roots (in addition to
// the paths as written), GOROOT and the module cache.
func NewResolver(roots []string, mappings []Mapping) *Resolver {
	r := &Resolver{roots: roots, mappings: mappings, files: map[string]*file{}}
	r.goroot = goEnv("GOROOT", runtime.GOROOT())
	r.modcache = goEnv("GOMODCACHE", filepath.Join(goEnv("GOPATH", filepath.Join(os.Getenv("HOME"), "go")), "pkg", "mod"))
	if r.goroot != "" {
		r.roots = append(r.roots, filepath.Join(r.goroot, "src"))
	}
	return r
}

func goEnv(key, fallback string) string {
	if out, err := exec.Command("go", "env", key).Output(); err == nil {
		if v := strings.TrimSpace(string(out)); v != "" {
			return v
		}
	}
	return fallback
}

// Classify describes path without reading it.
func (r *Resolver) Classify(path string) Info {
	slash := filepath.ToSlash(path)
	if i := strings.Index(slash, "/pkg/mod/"); i >= 0 {
		rest := slash[i+len("/pkg/mod/"):]
		if at := strings.Index(rest, "@"); at >= 0 {
			end := strings.IndexByte(rest[at:], '/')
			if end < 0 {
				end = len(rest) - at
			}
			return Info{Scope: Dep, Module: unescapeModule(rest[:at+end])}
		}
		return Info{Scope: Dep}
	}
	if r.goroot != "" && strings.HasPrefix(slash, filepath.ToSlash(r.goroot)+"/") {
		return Info{Scope: Go}
	}
	// A GOROOT from another machine: .../go/src/<std package>/file.
	if i := strings.Index(slash, "/go/src/"); i >= 0 {
		rest := slash[i+len("/go/src/"):]
		if first, _, ok := strings.Cut(rest, "/"); ok && !strings.Contains(first, ".") {
			return Info{Scope: Go}
		}
	}
	if !strings.HasSuffix(slash, ".go") && !strings.HasSuffix(slash, ".s") {
		if strings.HasPrefix(slash, "/usr/") || strings.HasPrefix(slash, "/lib") {
			return Info{Scope: C}
		}
	}
	return Info{Scope: App}
}

// unescapeModule undoes the module cache's case encoding (!a -> A).
func unescapeModule(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '!' && i+1 < len(s) {
			i++
			b.WriteString(strings.ToUpper(s[i : i+1]))
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// Lookup describes the given line, reading the file if it can be found.
func (r *Resolver) Lookup(path string, line int) Info {
	info := r.Classify(path)
	f := r.load(path)
	if f == nil {
		return info
	}
	info.Found = true
	info.Resolved = f.path
	info.Package = f.pkg
	for _, fn := range f.funcs {
		if line >= fn.start && line <= fn.end {
			info.Func = fn.name
		}
	}
	return info
}

// Snippet returns lines [line-context, line+context] of the file (1-based
// first line number and text), or false if the file cannot be found.
func (r *Resolver) Snippet(path string, line, context int) (int, []string, bool) {
	f := r.load(path)
	if f == nil {
		return 0, nil, false
	}
	start := max(1, line-context)
	end := min(len(f.lines), line+context)
	if start > end {
		return start, nil, true
	}
	return start, f.lines[start-1 : end], true
}

func (r *Resolver) load(path string) *file {
	r.mu.Lock()
	defer r.mu.Unlock()
	if f, ok := r.files[path]; ok {
		return f
	}
	var f *file
	if p := r.find(path); p != "" {
		f = readFile(p)
	}
	r.files[path] = f
	return f
}

// find returns a local path for path, or "".
func (r *Resolver) find(path string) string {
	for _, m := range r.mappings {
		if rest, ok := strings.CutPrefix(path, m.From); ok {
			if p := filepath.Join(m.To, rest); isFile(p) {
				return p
			}
		}
	}
	if isFile(path) {
		return path
	}
	slash := filepath.ToSlash(path)
	// Module cache paths are unique: look only in this machine's cache.
	if i := strings.Index(slash, "/pkg/mod/"); i >= 0 {
		if p := filepath.Join(r.modcache, slash[i+len("/pkg/mod/"):]); isFile(p) {
			return p
		}
		return ""
	}
	// Otherwise try ever shorter suffixes of the path under each root, so
	// /build/svc/internal/x.go is found as internal/x.go in a checkout. Keep
	// at least two components to avoid matching any file of the same name.
	parts := strings.Split(strings.TrimPrefix(slash, "/"), "/")
	for i := 0; i <= len(parts)-2; i++ {
		suffix := filepath.Join(parts[i:]...)
		for _, root := range r.roots {
			if p := filepath.Join(root, suffix); isFile(p) {
				return p
			}
		}
	}
	return ""
}

func isFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.Mode().IsRegular()
}

func readFile(path string) *file {
	fh, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer fh.Close()
	f := &file{path: path}
	sc := bufio.NewScanner(fh)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		f.lines = append(f.lines, sc.Text())
	}
	if !strings.HasSuffix(path, ".go") {
		return f
	}
	fset := token.NewFileSet()
	af, err := parser.ParseFile(fset, path, strings.Join(f.lines, "\n"), parser.SkipObjectResolution)
	if err != nil {
		return f
	}
	f.pkg = af.Name.Name
	ast.Inspect(af, func(n ast.Node) bool {
		switch fn := n.(type) {
		case *ast.FuncDecl:
			f.funcs = append(f.funcs, funcRange{funcName(fn), fset.Position(fn.Pos()).Line, fset.Position(fn.End()).Line})
		case *ast.FuncLit:
			// Closures: keep the outer name with a suffix, as Go's symbols do.
			for i := len(f.funcs) - 1; i >= 0; i-- {
				outer := f.funcs[i]
				line := fset.Position(fn.Pos()).Line
				if line >= outer.start && line <= outer.end {
					f.funcs = append(f.funcs, funcRange{strings.SplitN(outer.name, ".func", 2)[0] + ".func", line, fset.Position(fn.End()).Line})
					break
				}
			}
		}
		return true
	})
	return f
}

func funcName(fn *ast.FuncDecl) string {
	if fn.Recv == nil || len(fn.Recv.List) == 0 {
		return fn.Name.Name
	}
	t := fn.Recv.List[0].Type
	ptr := false
	if s, ok := t.(*ast.StarExpr); ok {
		ptr, t = true, s.X
	}
	if ix, ok := t.(*ast.IndexExpr); ok {
		t = ix.X
	}
	if ix, ok := t.(*ast.IndexListExpr); ok {
		t = ix.X
	}
	name := "?"
	if id, ok := t.(*ast.Ident); ok {
		name = id.Name
	}
	if ptr {
		return "(*" + name + ")." + fn.Name.Name
	}
	return name + "." + fn.Name.Name
}
