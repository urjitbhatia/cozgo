package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/urjitbhatia/cozgo/viewer/internal/source"
)

func testServer(t *testing.T, loopbackOnly bool) http.Handler {
	t.Helper()
	s := &server{resolver: source.NewResolver([]string{"../../.."}, nil)}
	s.files = []*profileFile{{path: "../../internal/profile/testdata/synthetic-before.coz"}}
	if _, err := s.load(); err != nil {
		t.Fatal(err)
	}
	return s.handler(loopbackOnly)
}

func get(h http.Handler, host, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", path, nil)
	req.Host = host
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestServesPageAndData(t *testing.T) {
	h := testServer(t, true)
	if w := get(h, "127.0.0.1:1", "/"); w.Code != 200 || !strings.Contains(w.Body.String(), "app.js") {
		t.Errorf("index: %d", w.Code)
	}
	w := get(h, "localhost:1", "/api/data")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"func":"checksum"`) {
		t.Errorf("data: %d %.200s", w.Code, w.Body.String())
	}
}

func TestSourceOnlyForProfiledLines(t *testing.T) {
	h := testServer(t, true)
	if w := get(h, "127.0.0.1", "/api/source?loc=/home/dev/cozgo/example/main.go:28"); w.Code != 200 || !strings.Contains(w.Body.String(), "h ^= uint32(b)") {
		t.Errorf("profiled line: %d %s", w.Code, w.Body.String())
	}
	if w := get(h, "127.0.0.1", "/api/source?loc=/etc/passwd:1"); w.Code != 404 {
		t.Errorf("arbitrary file: %d, want 404", w.Code)
	}
}

func TestRejectsForeignHostOnLoopback(t *testing.T) {
	if w := get(testServer(t, true), "evil.example:80", "/api/data"); w.Code != 403 {
		t.Errorf("loopback server: %d, want 403", w.Code)
	}
	if w := get(testServer(t, false), "devbox.lan:80", "/api/data"); w.Code != 200 {
		t.Errorf("non-loopback server: %d, want 200", w.Code)
	}
}
