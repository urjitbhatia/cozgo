// Package cozgo exposes Coz causal-profiler progress points to Go programs.
//
// Coz (https://github.com/plasma-umass/coz) measures how much a program would
// speed up if a given line were made faster. It needs to know what "progress"
// means for your program; the functions in this package mark it.
//
// When the program is not running under `coz run`, every call returns after a
// single atomic load and nothing is sent to C.
package cozgo

/*
#cgo linux LDFLAGS: -ldl

// This is a minimal, self-contained version of the lookup logic in coz.h, so
// that building cozgo does not require Coz's headers to be installed.

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <dlfcn.h>
#include <stddef.h>
#include <stdlib.h>

typedef struct {
	size_t count;
	size_t backoff;
} cozgo_counter_t;

typedef cozgo_counter_t* (*cozgo_get_counter_fn)(int, const char*);
typedef void (*cozgo_add_delays_fn)(void);

static cozgo_get_counter_fn cozgo_get_counter_ptr;
static cozgo_add_delays_fn cozgo_add_delays_ptr;

// Returns 1 if the Coz runtime (libcoz) is loaded into this process.
static int cozgo_init(void) {
	cozgo_get_counter_ptr = (cozgo_get_counter_fn)dlsym(RTLD_DEFAULT, "_coz_get_counter");
	cozgo_add_delays_ptr = (cozgo_add_delays_fn)dlsym(RTLD_DEFAULT, "_coz_add_delays");
	return cozgo_get_counter_ptr != NULL;
}

static cozgo_counter_t* cozgo_get_counter(int type, const char* name) {
	return cozgo_get_counter_ptr ? cozgo_get_counter_ptr(type, name) : NULL;
}

static void cozgo_add_delays(void) {
	if (cozgo_add_delays_ptr) cozgo_add_delays_ptr();
}
*/
import "C"

import (
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"unsafe"
)

// Counter types, as defined by coz.h.
const (
	typeThroughput = 1
	typeBegin      = 2
	typeEnd        = 3
)

var (
	initOnce sync.Once
	enabled  atomic.Bool

	// One cache per counter type: Coz hands out separate counters for the
	// begin and end halves of a latency point with the same name.
	throughputCounters sync.Map // string -> *C.cozgo_counter_t
	beginCounters      sync.Map
	endCounters        sync.Map
	pcCounters         sync.Map // uintptr (caller PC) -> *C.cozgo_counter_t

	// macOS has no per-thread timers, so Coz needs threads to apply their
	// pending delays at progress points. On Linux the signal handler does it.
	checkDelays = runtime.GOOS == "darwin"
)

func isEnabled() bool {
	initOnce.Do(func() { enabled.Store(C.cozgo_init() != 0) })
	return enabled.Load()
}

// counter returns the Coz counter for (typ, name), creating it on first use.
// It returns nil if Coz declined to create one.
func counter(cache *sync.Map, typ int, name string) *C.cozgo_counter_t {
	if c, ok := cache.Load(name); ok {
		return c.(*C.cozgo_counter_t)
	}
	cname := C.CString(name)
	defer C.free(unsafe.Pointer(cname)) // Coz copies the name.
	c := C.cozgo_get_counter(C.int(typ), cname)
	actual, _ := cache.LoadOrStore(name, c)
	return actual.(*C.cozgo_counter_t)
}

func increment(c *C.cozgo_counter_t) {
	if c == nil {
		return
	}
	// size_t and uintptr have the same size on every platform Coz supports.
	atomic.AddUintptr((*uintptr)(unsafe.Pointer(&c.count)), 1)
	if checkDelays {
		C.cozgo_add_delays()
	}
}

// Begin marks the start of a transaction for the latency point name.
// Pair it with End using the same name.
func Begin(name string) {
	if isEnabled() {
		increment(counter(&beginCounters, typeBegin, name))
	}
}

// End marks the end of a transaction for the latency point name.
func End(name string) {
	if isEnabled() {
		increment(counter(&endCounters, typeEnd, name))
	}
}

// NamedProgress marks one unit of progress for the throughput point name.
func NamedProgress(name string) {
	if isEnabled() {
		increment(counter(&throughputCounters, typeThroughput, name))
	}
}

// Progress marks one unit of progress for a throughput point named after the
// caller's file and line, like COZ_PROGRESS in C.
func Progress() {
	if !isEnabled() {
		return
	}
	var pcs [1]uintptr
	if runtime.Callers(2, pcs[:]) == 0 {
		return
	}
	pc := pcs[0]
	if c, ok := pcCounters.Load(pc); ok {
		increment(c.(*C.cozgo_counter_t))
		return
	}
	frame, _ := runtime.CallersFrames(pcs[:]).Next()
	c := counter(&throughputCounters, typeThroughput, frame.File+":"+strconv.Itoa(frame.Line))
	pcCounters.Store(pc, c)
	increment(c)
}

// loadCount reports the current value of a cached counter. Used by tests.
func loadCount(cache *sync.Map, key any) (uint64, bool) {
	c, ok := cache.Load(key)
	if !ok || c.(*C.cozgo_counter_t) == nil {
		return 0, false
	}
	return uint64(atomic.LoadUintptr((*uintptr)(unsafe.Pointer(&c.(*C.cozgo_counter_t).count)))), true
}
