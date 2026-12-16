// Command example is a small workload to try cozgo with.
//
// Each request runs two stages. parse is cheap and checksum is expensive, so
// Coz should report that speeding up checksum speeds up the whole program,
// and that speeding up parse barely matters.
//
//	go build -ldflags=-compressdwarf=false -gcflags=all="-N -l" -o example ./example
//	coz run --- ./example
package main

import (
	"flag"
	"time"

	"github.com/urjitbhatia/cozgo"
)

func parse(buf []byte, seed int) {
	for i := range buf {
		buf[i] = byte(seed + i)
	}
}

func checksum(buf []byte) uint32 {
	var h uint32 = 2166136261
	for round := 0; round < 8; round++ {
		for _, b := range buf {
			h ^= uint32(b)
			h *= 16777619
		}
	}
	return h
}

func main() {
	duration := flag.Duration("d", 30*time.Second, "how long to run")
	flag.Parse()

	buf := make([]byte, 4096)
	var sink uint32
	deadline := time.Now().Add(*duration)
	for i := 0; time.Now().Before(deadline); i++ {
		cozgo.Begin("request")
		parse(buf, i)
		sink += checksum(buf)
		cozgo.End("request")
		cozgo.NamedProgress("requests")
	}
	_ = sink
}
