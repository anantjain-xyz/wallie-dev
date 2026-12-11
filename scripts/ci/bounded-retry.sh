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
#
# In GitHub Actions every call in a job also shares one provisioning deadline,
# started by the first call: BOUNDED_RETRY_BUDGET seconds (default 660). No
# attempt runs past it, so retries end in this script's own error before the
# job's timeout-minutes cancels the job.
set -euo pipefail

attempts=${BOUNDED_RETRY_ATTEMPTS:-3}
budget=${BOUNDED_RETRY_BUDGET:-660}
kill_after=15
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

# RUNNER_TEMP is fresh for each job; outside Actions each call has its own budget.
if [[ -n ${RUNNER_TEMP-} ]]; then
  deadline_file=$RUNNER_TEMP/bounded-retry-deadline
  [[ -s $deadline_file ]] || echo $(($(date +%s) + budget)) >"$deadline_file"
  deadline=$(<"$deadline_file")
else
  deadline=$(($(date +%s) + budget))
fi

for ((attempt = 1; attempt <= attempts; attempt++)); do
  remaining=$((deadline - $(date +%s) - kill_after))
  if ((remaining < 10)); then
    echo "::error::The ${budget}s provisioning budget is used up; not starting attempt $attempt/$attempts of '$*'" >&2
    exit 1
  fi
  attempt_limit=$((limit < remaining ? limit : remaining))

  status=0
  "${prefix[@]}" timeout --kill-after="$kill_after" "$attempt_limit" "$@" || status=$?
  if ((status == 0)); then
    exit 0
  fi

  if ((status == 124 || status == 137)); then
    reason="timed out after ${attempt_limit}s"
  else
    reason="exited with status $status"
  fi
  echo "::warning::Attempt $attempt/$attempts of '$*' $reason" >&2
  if ((attempt < attempts)); then
    sleep $((attempt * 5))
  fi
done

echo "::error::'$*' did not succeed in $attempts attempts" >&2
exit 1
