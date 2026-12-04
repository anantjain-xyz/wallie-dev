#!/usr/bin/env bash
# Install the system packages the browser evidence runtime test needs:
# Playwright's Chromium dependency set (what `playwright-core install
# --with-deps chromium` installs) and FFmpeg with FFprobe.
#
# Each network phase (index refresh, package download) is bounded and retried
# by bounded-retry.sh; archives fetched by a timed-out attempt stay in apt's
# cache for the next one. The job's apt.conf.d settings make a mirror that
# sends nothing fail over; the wall clock here catches one that trickles.
#
# dpkg runs only once every archive is local, so a slow mirror never stalls
# package configuration. dpkg itself gets one bounded attempt, inside the same
# provisioning deadline: if it is stopped, the step fails and the runner, which
# is discarded after the job, is not reused.
set -euo pipefail

here=$(dirname "${BASH_SOURCE[0]}")
retry=(bash "$here/bounded-retry.sh" --sudo)
apt=(apt-get -o DPkg::Lock::Timeout=60 --yes)

# Download with bounded retries, then install from the local cache only.
# Usage: fetch_and_install <apt install flags...> -- <packages...>
fetch_and_install() {
  local flags=()
  while [[ $1 != -- ]]; do
    flags+=("$1")
    shift
  done
  shift

  echo "::group::Download $*"
  "${retry[@]}" 120 "${apt[@]}" install --download-only "${flags[@]}" "$@"
  echo "::endgroup::"
  echo "::group::Install $*"
  BOUNDED_RETRY_ATTEMPTS=1 "${retry[@]}" 300 env DEBIAN_FRONTEND=noninteractive \
    "${apt[@]}" install --no-download "${flags[@]}" "$@"
  echo "::endgroup::"
}

echo "::group::Refresh package indexes"
"${retry[@]}" 90 "${apt[@]}" update
echo "::endgroup::"

# The dry run simulates against the refreshed local indexes; it does not touch
# the network. It exits non-zero and lists packages when any are missing.
report_status=0
report=$(pnpm exec playwright-core install-deps --dry-run chromium) || report_status=$?
echo "$report"
missing=()
if ((report_status != 0)); then
  if [[ $report != *"Missing system dependencies"* ]]; then
    echo "::error::Could not determine which Chromium system dependencies are missing" >&2
    exit 1
  fi
  mapfile -t missing < <(sed -n 's/^  \([^[:space:]]\{1,\}\)$/\1/p' <<<"$report")
  if ((${#missing[@]} == 0)); then
    echo "::error::Playwright reported missing dependencies but none could be read" >&2
    exit 1
  fi
fi

# Playwright installs its dependency set without recommends; FFmpeg keeps the
# distribution defaults it was installed with before.
if ((${#missing[@]} > 0)); then
  fetch_and_install --no-install-recommends -- "${missing[@]}"
fi
fetch_and_install -- ffmpeg

# Fail here, not in the test, if anything is still missing.
pnpm exec playwright-core install-deps --dry-run chromium
for tool in ffmpeg ffprobe; do
  command -v "$tool" >/dev/null || {
    echo "::error::$tool is not on PATH after installing FFmpeg" >&2
    exit 1
  }
done
