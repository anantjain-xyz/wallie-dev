#!/usr/bin/env bash
# Run a network-bound CI command with a wall-clock limit per attempt and a
# bounded number of attempts, so a stalled or trickling mirror fails fast and
# retries instead of consuming the whole job budget.
#
# Usage: bounded-retry.sh [--sudo] <seconds-per-attempt> <command> [args...]
#
# --sudo runs `sudo timeout ... <command>` rather than `sudo` under `timeout`:
# an unprivileged timeout cannot reliably stop a root child, which would leave
# a stalled apt-get holding the dpkg lock while the next attempt starts.
set -euo pipefail

attempts=${BOUNDED_RETRY_ATTEMPTS:-3}
prefix=()
if [[ ${1-} == --sudo ]]; then
  prefix=(sudo)
  shift
fi

if [[ $# -lt 2 || ! $1 =~ ^[1-9][0-9]*$ ]]; then
  echo "usage: $0 [--sudo] <seconds-per-attempt> <command> [args...]" >&2
  exit 64
fi

limit=$1
shift

for ((attempt = 1; attempt <= attempts; attempt++)); do
  status=0
  "${prefix[@]}" timeout --kill-after=15 "$limit" "$@" || status=$?
  if ((status == 0)); then
    exit 0
  fi

  if ((status == 124 || status == 137)); then
    reason="timed out after ${limit}s"
  else
    reason="exited with status $status"
  fi
  echo "::warning::Attempt $attempt/$attempts of '$*' $reason" >&2
  if ((attempt < attempts)); then
    sleep $((attempt * 5))
  fi
done

echo "::error::'$*' did not succeed in $attempts attempts of ${limit}s each" >&2
exit 1
