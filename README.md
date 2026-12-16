# cozgo

Go bindings and a profile viewer for the [Coz](https://github.com/plasma-umass/coz) causal profiler.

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

   Coz appends results to `profile.coz`.

## Viewing profiles

```bash
go install github.com/urjitbhatia/cozgo/cmd/cozgo@latest
cozgo view profile.coz
```

This opens a local page (nothing leaves your machine) with:

- **A ranked list** of lines by impact, with each line's speedup curve, on a shared scale.
- **Go-aware locations**: the enclosing function, and filters for your code, dependencies
  (by module), the Go runtime and standard library, and C.
- **The curve for the selected line**, per progress point, with the measurements behind it
  and the source code around the line.
- **Live reload**: leave it open while `coz run` is still writing.
- **Help for newcomers**: terms with a dotted underline explain themselves on hover or
  keyboard focus; **Tour** walks through the page using your own profile; **Learning mode**
  adds a plain-language reading next to each curve (for example "not on the critical path",
  "gains level off", "too little data to judge"), and in a comparison explains why a line's
  impact moved.

Compare two runs, for example before and after an optimization:

```bash
cozgo view before.coz after.coz
```

Coz's percentages are relative to each run's own speed. After you optimize a line, its curve
usually drops, because there is less left to gain from it, even though the program got
faster. So comparisons default to a **Time** view: the estimated time per unit of progress
(from Coz's zero-speedup experiments) as each line is made faster, with both runs on one
scale, and what each line costs per unit. **Speedup %** switches back to Coz's view.

If the profile was recorded on another machine or in a container, tell the viewer where
the sources are:

```bash
cozgo view -map /app=$HOME/src/myservice profile.coz
cozgo view -src ~/src/myservice profile.coz
```

To try the viewer without running Coz, open the synthetic profiles used by the tests:

```bash
cozgo view internal/profile/testdata/synthetic-before.coz internal/profile/testdata/synthetic-after.coz
```

The viewer reads both the JSON-lines format of current Coz and the tab-separated format of
Coz 0.2.x. Its numbers follow Coz's own viewer (`coz plot`).
