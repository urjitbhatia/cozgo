#!/bin/sh
# Entrypoint for cozgo-coz: check that perf events work, then run the command.
# Set COZ_SKIP_CHECK=1 to skip the check.
if [ "${COZ_SKIP_CHECK:-0}" != 1 ]; then
	paranoid=$(cat /proc/sys/kernel/perf_event_paranoid 2>/dev/null || echo unknown)
	if ! err=$(/usr/local/libexec/perf-probe 2>&1); then
		cat >&2 <<MSG
cozgo-coz: perf events are blocked, so 'coz run' will not collect samples.
  probe:                ${err}
  perf_event_paranoid:  ${paranoid}
Fix: run it through \`make coz-shell\` (or scripts/coz-shell.sh), which adds
--cap-add=PERFMON. By hand, use the flags in docker/coz/run-flags:
  docker run --rm -it \$(cat docker/coz/run-flags) -v "\$REPO:\$REPO" -w "\$PWD" cozgo-coz:latest
If it still fails, perf_event_paranoid is too strict for CAP_PERFMON alone
(values above 2 are a distro patch that blocks unprivileged use). Lower it:
  Docker Desktop / Colima (lasts until the VM restarts):
    docker run --rm --privileged alpine sysctl -w kernel.perf_event_paranoid=1
  plain Linux host:  sudo sysctl -w kernel.perf_event_paranoid=1
MSG
		[ "${COZ_STRICT_CHECK:-0}" = 1 ] && exit 1
	fi
fi
[ $# -eq 0 ] && set -- bash
exec "$@"
