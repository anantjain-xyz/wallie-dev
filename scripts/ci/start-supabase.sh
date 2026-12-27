#!/usr/bin/env bash
# Start the isolated local Supabase while the rest of a CI job is set up.
#
#   start-supabase.sh begin   start it in the background; needs only the checkout and the CLI
#   start-supabase.sh wait    wait for it; print its output and fail when it failed
set -euo pipefail

log="$RUNNER_TEMP/supabase-start.log"
status="$RUNNER_TEMP/supabase-start.status"

case "${1-}" in
  begin)
    rm -f "$status"
    # The status is renamed into place, so `wait` never reads half of it. Closed
    # output lets the runner finish this step while Supabase starts.
    (
      code=0
      supabase start --exclude studio,edge-runtime,logflare,vector,supavisor || code=$?
      echo "$code" > "$status.tmp"
      mv "$status.tmp" "$status"
    ) > "$log" 2>&1 < /dev/null &
    ;;
  wait)
    # The start takes about 75 seconds.
    deadline=$((SECONDS + 300))
    until [ -f "$status" ]; do
      if ((SECONDS >= deadline)); then
        echo "::error::supabase start did not finish; its output so far follows."
        cat "$log"
        exit 1
      fi
      sleep 0.1
    done
    if [ "$(cat "$status")" != 0 ]; then
      docker ps -a --filter name=supabase_ --format '{{.Names}} {{.Status}}' || true
      echo "::error::supabase start failed; its output follows."
      cat "$log"
      exit 1
    fi
    ;;
  *)
    echo "Usage: start-supabase.sh begin|wait" >&2
    exit 2
    ;;
esac
