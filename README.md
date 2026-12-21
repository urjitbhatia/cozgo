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

1. Get Coz. It runs on Linux only. Either install it (`apt install coz-profiler` on
   Debian/Ubuntu), or, on macOS or Linux with Docker Desktop or Colima, open a shell in a
   container that has Coz, Go and gcc:

   ```bash
   make coz-shell                                # builds the image if needed, opens bash
   make coz-shell RUN='coz run --- ./app'        # or run one command
   make coz-shell RUN=coz-sanity-check           # check that Coz can sample here; prints OK
   make coz-image                                # just build the image
   ```

   On macOS this starts Docker Desktop (or Colima) if it is not running; on Linux, start the
   Docker daemon yourself. `RUN=` goes through the shell, so quote it as you would on the command
   line, but make expands `$`; for commands with variables, call
   `scripts/coz-shell.sh -- <cmd>` directly. The repo is mounted at the same path inside the
   container, so `profile.coz` lands in your checkout and `cozgo view` on the host can find the
   source. Run the steps below in that shell.
2. Build with full debug info, so Coz can map samples to lines:

   ```bash
   GOEXPERIMENT=nodwarf5 CGO_CFLAGS="-g -O2 -gdwarf-4 -gno-variable-location-views" go build -ldflags=-compressdwarf=false -gcflags=all="-N -l" -o app .
   ```

   `-gdwarf-4` matters for Coz 0.2.x, which cannot read the DWARF 5 that modern gcc emits by
   default and aborts with `unknown compilation unit version 5`; `GOEXPERIMENT=nodwarf5` does the
   same for Go 1.25+, which emits DWARF 5 for Go code too. `-gno-variable-location-views`
   stops gcc 12+ from emitting location views, which break Coz's line table so it runs no
   experiments. In `make coz-shell` these flags are already set.
3. Run it under Coz with a realistic load for a while (minutes, not seconds):

   ```bash
   coz run --- ./app
   ```

   Coz appends results to `profile.coz`. View it with `coz plot`.
