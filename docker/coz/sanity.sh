#!/bin/sh
# Run coz-sanity under Coz and check that profile.coz has experiment records.
# Usage: coz-sanity-check [seconds]   (in the cozgo-coz image; default 15)
set -eu
secs=${1:-15}
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cd "$dir"
if ! coz run --- /usr/local/bin/coz-sanity "$secs" >coz.log 2>&1; then
	echo "FAIL: coz run failed (perf events blocked?)" >&2
	tail -n 20 coz.log >&2
	exit 1
fi
[ -s profile.coz ] || { echo "FAIL: profile.coz missing or empty" >&2; exit 1; }
exps=$(grep -c '^experiment' profile.coz || true)
prog=$(grep -c '^throughput-point' profile.coz || true)
echo "profile.coz: $(wc -l < profile.coz) lines, $exps experiments, $prog throughput-point records"
grep '^experiment' profile.coz | sed 's/.*selected=\([^	]*\).*/\1/' | sort | uniq -c | sort -rn | head -5
[ "$exps" -gt 0 ] || { echo "FAIL: no experiment records" >&2; exit 1; }
[ "$prog" -gt 0 ] || { echo "FAIL: no progress-point records" >&2; exit 1; }
echo "OK"
