# cozgo-coz: a Linux image for running Coz on Go programs, e.g. from macOS.
#
# Build (from the repo root):
#   docker build -t cozgo-coz:latest docker/coz
# Run (mount the repo at the same absolute path so profile.coz paths match the host):
#   docker run --rm -it $(cat docker/coz/run-flags) -v "$REPO:$REPO" -w "$PWD" cozgo-coz:latest
#
# Run flags (docker/coz/run-flags), checked on Docker Desktop 29.2.1 / linuxkit 6.12, arm64:
#   --cap-add PERFMON  perf_event_open fails with EPERM without it
#                      (perf_event_paranoid is 2 in the Docker Desktop VM). Docker's
#                      default seccomp profile allows perf_event_open once the
#                      container holds CAP_PERFMON, so no custom seccomp profile,
#                      SYS_ADMIN or SYS_PTRACE is needed.
#
# coz-profiler 0.2.2 is packaged by Debian bookworm for both arm64 and amd64, so it
# is installed from apt. (Were arm64 missing, Coz would have to be built from source:
# github.com/plasma-umass/coz, needs libelfin.)
FROM debian:bookworm-slim

ARG TARGETARCH
ARG GO_VERSION=1.27.5
ARG GO_SHA256_arm64=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
ARG GO_SHA256_amd64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      coz-profiler gcc libc6-dev ca-certificates curl git \
 && rm -rf /var/lib/apt/lists/*

# Debian's golang-go is 1.19; go.mod needs 1.22+, so use the official tarball.
RUN arch="${TARGETARCH:-$(dpkg --print-architecture)}" \
 && case "$arch" in \
      arm64) sum="$GO_SHA256_arm64" ;; \
      amd64) sum="$GO_SHA256_amd64" ;; \
      *) echo "unsupported arch $arch" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/go.tgz "https://go.dev/dl/go${GO_VERSION}.linux-${arch}.tar.gz" \
 && echo "$sum  /tmp/go.tgz" | sha256sum -c - \
 && tar -C /usr/local -xzf /tmp/go.tgz \
 && rm /tmp/go.tgz

# Build flags Coz needs, applied to every `go build` by default:
#  -gdwarf-4: Coz 0.2.x cannot read gcc's default DWARF 5 (cgo objects).
#  -gno-variable-location-views: gcc 12 otherwise emits DW_AT_GNU_locviews, which
#      makes Coz's libelfin drop the line table ("Ignoring DWARF format error ...
#      DW_AT 0x2137"), leaving no lines to test: profile.coz gets no experiments.
#  -compressdwarf=false: Coz cannot read compressed DWARF sections.
#  GOEXPERIMENT=nodwarf5: Go 1.25+ emits DWARF 5 for Go code too, and coz aborts with
#      "unknown compilation unit version 5". Drop this if Go removes the switch;
#      then pin GO_VERSION to 1.24.x instead.
#  -N -l: no optimisation or inlining, so samples map to the right lines. This also
#      makes `go test` and benchmarks in the shell unoptimised; set GOFLAGS= to undo.
# A -ldflags or -gcflags given on the command line replaces the GOFLAGS one, so
# add -ldflags=-compressdwarf=false (and -gcflags=all="-N -l") yourself then.
ENV PATH=/usr/local/go/bin:/root/go/bin:$PATH \
    CGO_ENABLED=1 \
    GOEXPERIMENT=nodwarf5 \
    CGO_CFLAGS="-g -O2 -gdwarf-4 -gno-variable-location-views" \
    GOFLAGS="-ldflags=-compressdwarf=false '-gcflags=all=-N -l'"

COPY perf-probe.c sanity.c /usr/local/src/cozgo-coz/
RUN mkdir -p /usr/local/libexec \
 && gcc -O2 -o /usr/local/libexec/perf-probe /usr/local/src/cozgo-coz/perf-probe.c \
 && gcc -g -gdwarf-4 -gno-variable-location-views -O1 -o /usr/local/bin/coz-sanity /usr/local/src/cozgo-coz/sanity.c
COPY entrypoint.sh /usr/local/bin/cozgo-entrypoint
COPY sanity.sh /usr/local/bin/coz-sanity-check

ENTRYPOINT ["/usr/local/bin/cozgo-entrypoint"]
CMD ["bash"]
