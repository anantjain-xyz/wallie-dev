#!/usr/bin/env bash
# Install the system packages the browser evidence runtime test needs:
# Playwright's Chromium dependency set (what `playwright-core install
# --with-deps chromium` installs) and FFmpeg with FFprobe.
#
# Each network phase (index refresh, package download) is bounded and retried
# by bounded-retry.sh. dpkg runs only once every archive is local, so a timeout
# never interrupts package configuration, and archives fetched by a timed-out
# attempt stay in apt's cache for the next one.
set -euo pipefail

here=$(dirname "${BASH_SOURCE[0]}")
retry=(bash "$here/bounded-retry.sh" --sudo)
apt=(
  apt-get
  # A connection that sends nothing for 30s fails over to the next mirror;
  # the per-attempt wall clock above catches a mirror that trickles instead.
  -o Acquire::http::Timeout=30
  -o Acquire::https::Timeout=30
  -o Acquire::Retries=2
  -o DPkg::Lock::Timeout=60
  --yes
)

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
  sudo timeout 300 env DEBIAN_FRONTEND=noninteractive \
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
