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

   Coz appends results to `profile.coz`.

## Viewing profiles

```bash
go install github.com/urjitbhatia/cozgo/viewer/cmd/cozgo@latest
cozgo view profile.coz
```

The viewer is its own Go module (`github.com/urjitbhatia/cozgo/viewer`), so programs that
import `github.com/urjitbhatia/cozgo` download only the library, not the viewer.

This opens a local page (nothing leaves your machine) with:

- **A ranked list** of the lines Coz tested, by payoff (Coz's impact), with each line's speedup
  curve on a shared scale.
- **Go-aware locations**: the enclosing function, and filters for your code, dependencies
  (by module), the Go runtime and standard library, and C.
- **The curve for the selected line**, per progress point, with the measurements behind it
  and the source code around the line.
- **Live reload**: leave it open while `coz run` is still writing.
- **How it works**: a page that explains causal profiling as a whole (who decides what, what
  one experiment does, how to read and rank curves, how to get good data from a big program),
  using the open profile's own lines as examples.
- **Focus mode** (**Focus** button or `f`): hides the list so the selected line's curve and
  source get the whole window; `j`/`k` or the arrow keys move between lines, `Esc` leaves.
  **Compact** narrows the list to names and changes.
- **Help for newcomers**: terms with a dotted underline explain themselves on hover or
  keyboard focus; **Tour** walks through the page using your own profile; **Learning mode**
  adds a plain-language reading next to each curve (for example "not on the critical path",
  "gains level off", "too little data to judge"), and in a comparison explains what a
  line's change in time means.

Compare two runs, for example before and after an optimization:

```bash
cozgo view before.coz after.coz
```

A comparison leads with the answer: how long each unit of progress took before and after
(for example "each request got 2.5× faster: 30 µs → 12 µs") and which functions the time came
from. The list shows where the time went, per source line grouped by function, sorted by time
saved; lines with too few experiments are set aside rather than ranked. Times are estimated
from Coz's experiments: the total from those where nothing was sped up, each line's part from
its causal curve.

Coz's own curves are on a separate **Room left to improve** tab, for the newer run. Their
percentages are relative to each run's own speed, so after you optimize a line its curve
drops (there is less left to gain) even though the program got faster: they rank what to work
on next, not what changed.

If the profile was recorded on another machine or in a container, tell the viewer where
the sources are:

```bash
cozgo view -map /app=$HOME/src/myservice profile.coz
cozgo view -src ~/src/myservice profile.coz
```

To try the viewer without running Coz, open the synthetic profiles used by the tests:

```bash
cozgo view viewer/internal/profile/testdata/synthetic-before.coz viewer/internal/profile/testdata/synthetic-after.coz
```

The viewer has browser tests in `viewer/e2e/` that load it at several window sizes and fail if any
text or control is cut off. They need Node and Go:

```bash
pushd viewer/e2e && npm ci && npx playwright install chromium && npm test && popd
```

The viewer reads both the JSON-lines format of current Coz and the tab-separated format of
Coz 0.2.x. Its numbers follow Coz's own viewer (`coz plot`).
