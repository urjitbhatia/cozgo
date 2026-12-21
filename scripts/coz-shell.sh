#!/usr/bin/env bash
# Open a shell (or run a command) in a Linux container that has Coz, Go and gcc.
#
#   scripts/coz-shell.sh                         # interactive bash
#   scripts/coz-shell.sh coz run --- ./app       # run one command
#   scripts/coz-shell.sh -- bash -c 'go test ./...'
#
# The repo is mounted at the same absolute path it has on the host, so paths in
# profile.coz match your checkout and `cozgo view` can show the source.
#
# Environment:
#   COZ_PLATFORM   docker --platform for build and run (default: native)
#   COZ_IMAGE      image tag (default: cozgo-coz:latest)
#   COZ_NO_BUILD   set to 1 to skip `docker build` and use the existing image
#   COZ_NO_RUN     set to 1 to build the image and stop (make coz-image)
#   COZ_DOCKER_WAIT  seconds to wait for Docker to start (default: 90)
set -euo pipefail

DOCKER=${DOCKER:-docker}
IMAGE=${COZ_IMAGE:-cozgo-coz:latest}
PLATFORM=${COZ_PLATFORM:-}
WAIT=${COZ_DOCKER_WAIT:-90}
CACHE_VOLUME=cozgo-coz-cache

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO=$(cd "$SCRIPT_DIR/.." && pwd -P)
COZ_DIR="$REPO/docker/coz"

say() { printf 'coz-shell: %s\n' "$*" >&2; }
die() { say "$*"; exit 1; }

docker_up() { "$DOCKER" info >/dev/null 2>&1; }

# Start Docker if it is not running, and wait for it.
ensure_docker() {
	docker_up && return 0
	command -v "$DOCKER" >/dev/null 2>&1 ||
		die "docker not found. Install Docker Desktop (https://www.docker.com/products/docker-desktop/) or Colima."

	case "$(uname -s)" in
	Darwin)
		if [ -d /Applications/Docker.app ] || [ -d "$HOME/Applications/Docker.app" ]; then
			say "Docker is not running; starting Docker Desktop..."
			open -a Docker || die "could not start Docker Desktop. Start it yourself and retry."
		elif command -v colima >/dev/null 2>&1; then
			say "Docker is not running; starting Colima..."
			colima start || die "colima start failed. Start Docker yourself and retry."
		else
			die "Docker is not running and neither Docker Desktop nor Colima is installed."
		fi
		;;
	*)
		die "Docker is not running. Start the docker daemon (e.g. 'sudo systemctl start docker') and retry."
		;;
	esac

	local waited=0
	while ! docker_up; do
		if [ "$waited" -ge "$WAIT" ]; then
			die "Docker did not come up within ${WAIT}s. Check Docker Desktop (or 'colima status') and retry."
		fi
		if [ $((waited % 10)) -eq 0 ]; then
			say "waiting for Docker... (${waited}s/${WAIT}s)"
		fi
		sleep 2
		waited=$((waited + 2))
	done
	say "Docker is up."
}

build_image() {
	[ -f "$COZ_DIR/Dockerfile" ] || die "missing $COZ_DIR/Dockerfile"
	local args=(build -t "$IMAGE" -f "$COZ_DIR/Dockerfile")
	[ -n "$PLATFORM" ] && args+=(--platform "$PLATFORM")
	say "building $IMAGE..."
	if [ -t 2 ]; then
		"$DOCKER" "${args[@]}" "$COZ_DIR" >&2
	else
		# Not a terminal: keep scripted output clean; errors still go to stderr.
		"$DOCKER" "${args[@]}" -q "$COZ_DIR" >/dev/null
	fi
}

# Print the extra run flags from docker/coz/run-flags, one per line. Blank lines
# and # comments are skipped; a repo-relative path after the last '=' (for
# example seccomp=docker/coz/seccomp.json) is made absolute.
run_flags() {
	local file="$COZ_DIR/run-flags" line word val
	[ -f "$file" ] || return 0
	while IFS= read -r line || [ -n "$line" ]; do
		line=${line%%#*}
		for word in $line; do
			val=${word##*=}
			if [ "$val" != "$word" ] && [ "${val#/}" = "$val" ] && [ -e "$REPO/$val" ]; then
				word="${word%"$val"}$REPO/$val"
			fi
			printf '%s\n' "$word"
		done
	done <"$file"
}

# On Linux the container runs as root (perf events need its capabilities), so
# files it writes into the repo are root-owned. Give them back to the host user.
fix_ownership() {
	local stamp=$1 uid gid
	[ "$(uname -s)" = Linux ] || return 0
	uid=$(id -u) gid=$(id -g)
	[ "$uid" = 0 ] && return 0
	local files=()
	while IFS= read -r f; do files+=("$f"); done < <(find "$REPO" -user 0 -newer "$stamp" 2>/dev/null)
	[ "${#files[@]}" -eq 0 ] && return 0
	"$DOCKER" run --rm -v "$REPO:$REPO" --entrypoint chown "$IMAGE" "$uid:$gid" "${files[@]}" >/dev/null 2>&1 ||
		say "warning: some files in $REPO are owned by root"
}

main() {
	[ "${1:-}" = "--" ] && shift

	ensure_docker
	[ "${COZ_NO_BUILD:-}" = 1 ] || build_image
	[ "${COZ_NO_RUN:-}" = 1 ] && return 0

	local workdir="$REPO" here
	here=$(pwd -P)
	case "$here/" in "$REPO"/*) workdir=$here ;; esac

	local args=(run --rm -i)
	[ -t 0 ] && [ -t 1 ] && args+=(-t)
	[ -n "$PLATFORM" ] && args+=(--platform "$PLATFORM")
	args+=(
		-v "$REPO:$REPO" -w "$workdir"
		-v "$CACHE_VOLUME:/cache"
		-e GOCACHE=/cache/go-build -e GOMODCACHE=/cache/mod
		-e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)"
	)
	local flag
	while IFS= read -r flag; do args+=("$flag"); done < <(run_flags)
	args+=("$IMAGE")

	local stamp status=0
	stamp=$(mktemp "${TMPDIR:-/tmp}/coz-shell.XXXXXX")
	"$DOCKER" "${args[@]}" "$@" || status=$?
	fix_ownership "$stamp"
	rm -f "$stamp"
	return "$status"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
	main "$@"
fi
