// Command cozgo views Coz causal profiles.
//
//	cozgo view profile.coz              # open one profile
//	cozgo view before.coz after.coz     # compare two runs
//
// The viewer is a local web page served by this binary; it works offline.
// It reloads the profile when the file changes, so it can be left open
// while `coz run` is still writing.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/urjitbhatia/cozgo/viewer/internal/profile"
	"github.com/urjitbhatia/cozgo/viewer/internal/source"
)

//go:embed web
var webFS embed.FS

const usage = `Usage:
  cozgo view [flags] profile.coz [compare.coz]

Opens a causal-profile viewer in the browser. With two files, the second is
compared against the first.

Flags:
`

type listFlag []string

func (l *listFlag) String() string     { return strings.Join(*l, ",") }
func (l *listFlag) Set(s string) error { *l = append(*l, s); return nil }

func main() {
	log.SetFlags(0)
	if len(os.Args) < 2 || os.Args[1] != "view" {
		fmt.Fprint(os.Stderr, usage)
		newFlags().PrintDefaults()
		os.Exit(2)
	}
	fl := newFlags()
	addr := fl.String("addr", "127.0.0.1:0", "address to serve on (port 0 picks a free port)")
	noOpen := fl.Bool("no-open", false, "do not open a browser")
	var roots, maps listFlag
	fl.Var(&roots, "src", "directory to search for source files (repeatable; default: current directory)")
	fl.Var(&maps, "map", "rewrite a path prefix, as `from=to`, for profiles recorded elsewhere (repeatable)")
	fl.Parse(os.Args[2:])
	if fl.NArg() < 1 || fl.NArg() > 2 {
		fmt.Fprint(os.Stderr, usage)
		fl.PrintDefaults()
		os.Exit(2)
	}

	if len(roots) == 0 {
		if wd, err := os.Getwd(); err == nil {
			roots = append(roots, wd)
		}
	}
	var mappings []source.Mapping
	for _, m := range maps {
		from, to, ok := strings.Cut(m, "=")
		if !ok {
			log.Fatalf("cozgo: -map %q: want from=to", m)
		}
		mappings = append(mappings, source.Mapping{From: from, To: to})
	}

	s := &server{resolver: source.NewResolver(roots, mappings)}
	for _, path := range fl.Args() {
		s.files = append(s.files, &profileFile{path: path})
	}
	if _, err := s.load(); err != nil {
		log.Fatalf("cozgo: %v", err)
	}

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("cozgo: %v", err)
	}
	url := "http://" + ln.Addr().String() + "/"
	fmt.Printf("cozgo: viewing %s at %s\n", strings.Join(fl.Args(), " vs "), url)
	if !*noOpen {
		openBrowser(url)
	}
	host, _, _ := net.SplitHostPort(ln.Addr().String())
	ip := net.ParseIP(host)
	log.Fatal(http.Serve(ln, s.handler(ip != nil && ip.IsLoopback())))
}

func newFlags() *flag.FlagSet {
	return flag.NewFlagSet("view", flag.ExitOnError)
}

type profileFile struct {
	path    string
	modTime time.Time
	size    int64
	parsed  *profile.Profile
}

type server struct {
	resolver *source.Resolver
	mu       sync.Mutex
	files    []*profileFile
	version  int
	data     []byte // cached /api/data response
}

// load re-parses any profile whose file changed and returns the version.
func (s *server) load() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for _, f := range s.files {
		st, err := os.Stat(f.path)
		if err != nil {
			return s.version, err
		}
		if f.parsed != nil && st.ModTime().Equal(f.modTime) && st.Size() == f.size {
			continue
		}
		fh, err := os.Open(f.path)
		if err != nil {
			return s.version, err
		}
		p, err := profile.Parse(filepath.Base(f.path), fh)
		fh.Close()
		if err != nil {
			if f.parsed != nil { // Mid-write; keep the last good parse.
				continue
			}
			return s.version, err
		}
		f.parsed, f.modTime, f.size = p, st.ModTime(), st.Size()
		changed = true
	}
	if changed || s.data == nil {
		s.version++
		s.data = s.encode()
	}
	return s.version, nil
}

// response is the payload of /api/data.
type response struct {
	Version  int                    `json:"version"`
	Profiles []*profile.Profile     `json:"profiles"`
	Sources  map[string]source.Info `json:"sources"` // by location
}

func (s *server) encode() []byte {
	r := response{Version: s.version, Sources: map[string]source.Info{}}
	for _, f := range s.files {
		r.Profiles = append(r.Profiles, f.parsed)
		for _, l := range f.parsed.Lines {
			if _, ok := r.Sources[l.Location]; !ok {
				r.Sources[l.Location] = s.resolver.Lookup(l.File, l.Line)
			}
		}
	}
	b, err := json.Marshal(r)
	if err != nil {
		panic(err)
	}
	return b
}

// known reports whether loc appears in a loaded profile. Only those files are
// served, so the viewer cannot be used to read arbitrary files.
func (s *server) known(loc string) (string, int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, f := range s.files {
		for _, l := range f.parsed.Lines {
			if l.Location == loc {
				return l.File, l.Line, true
			}
		}
	}
	return "", 0, false
}

func (s *server) handler(loopbackOnly bool) http.Handler {
	mux := http.NewServeMux()
	static, _ := fs.Sub(webFS, "web")
	mux.Handle("GET /", http.FileServerFS(static))
	mux.HandleFunc("GET /api/version", func(w http.ResponseWriter, r *http.Request) {
		v, err := s.load()
		writeJSON(w, map[string]any{"version": v, "error": errString(err)})
	})
	mux.HandleFunc("GET /api/data", func(w http.ResponseWriter, r *http.Request) {
		if _, err := s.load(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		s.mu.Lock()
		data := s.data
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)
	})
	mux.HandleFunc("GET /api/source", func(w http.ResponseWriter, r *http.Request) {
		file, line, ok := s.known(r.URL.Query().Get("loc"))
		if !ok {
			http.Error(w, "unknown location", http.StatusNotFound)
			return
		}
		ctx, _ := strconv.Atoi(r.URL.Query().Get("context"))
		if ctx <= 0 || ctx > 50 {
			ctx = 8
		}
		start, lines, found := s.resolver.Snippet(file, line, ctx)
		info := s.resolver.Lookup(file, line)
		writeJSON(w, map[string]any{"found": found, "start": start, "lines": lines, "line": line, "path": info.Resolved})
	})
	return securityHeaders(mux, loopbackOnly)
}

// securityHeaders sets a strict CSP. When serving on loopback, it also
// rejects requests whose Host is not a loopback name, so another web page
// cannot read profile data or source code through DNS rebinding.
func securityHeaders(h http.Handler, loopbackOnly bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if loopbackOnly {
			host, _, err := net.SplitHostPort(r.Host)
			if err != nil {
				host = r.Host
			}
			if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
				http.Error(w, "forbidden host", http.StatusForbidden)
				return
			}
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self'; img-src 'self' data:")
		h.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", url)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil && !errors.Is(err, exec.ErrNotFound) {
		log.Printf("cozgo: could not open a browser: %v", err)
	}
}
