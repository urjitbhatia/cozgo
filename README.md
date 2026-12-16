# cozgo

Go bindings for the [Coz](https://github.com/plasma-umass/coz) causal profiler.

A sampling profiler tells you where time goes. A causal profiler tells you which lines
would actually make your program faster if you optimized them. Coz finds this out by
"virtually" speeding up one line at a time and watching how your program's progress
points respond.

- Paper: [Coz: Finding Code that Counts with Causal Profiling (SOSP 2015)](https://arxiv.org/pdf/1608.03676v1.pdf)
- Blog: https://morsmachine.dk/causalprof

## Marking progress

```go
import "github.com/urjitbhatia/cozgo"
```

| Coz (C)               | cozgo                       | Meaning |
| --------------------- | --------------------------- | ------- |
| `COZ_PROGRESS_NAMED(n)` | `cozgo.NamedProgress("n")` | One unit of work done (throughput) |
| `COZ_PROGRESS`        | `cozgo.Progress()`          | Same, named after the calling file and line |
| `COZ_BEGIN(n)`        | `cozgo.Begin("n")`          | A transaction started (latency) |
| `COZ_END(n)`          | `cozgo.End("n")`            | A transaction finished |

When the program is not running under Coz, these calls return after one atomic load.
cozgo uses cgo, but building it does not need Coz's headers.

See [example/main.go](example/main.go).

## Profiling

1. Install Coz (`apt install coz-profiler` on Debian/Ubuntu). It runs on Linux. On macOS,
   use a Linux container or VM.
2. Build with full debug info, so Coz can map samples to lines:

   ```bash
   CGO_CFLAGS="-g -O2 -gdwarf-4" go build -ldflags=-compressdwarf=false -gcflags=all="-N -l" -o app .
   ```

   `-gdwarf-4` matters for Coz 0.2.x, which cannot read the DWARF 5 that modern gcc emits by
   default and aborts with `unknown compilation unit version 5`.
3. Run it under Coz with a realistic load for a while (minutes, not seconds):

   ```bash
   coz run --- ./app
   ```

   Coz appends results to `profile.coz`. View it with `coz plot`.
