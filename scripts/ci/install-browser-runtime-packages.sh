#!/usr/bin/env bash
# Install the system packages CI browser tests need: Playwright's Chromium
# dependency set (what `playwright-core install --with-deps chromium` installs)
# and, for the browser evidence runtime test, FFmpeg with FFprobe.
#
# Usage: install-browser-runtime-packages.sh [--without-ffmpeg]
#
# Playwright only reports the missing packages here. Its own `install-deps`
# switches to root itself, so a timeout around it leaves apt-get running.
#
# Each network phase (index refresh, package download) is bounded and retried
# by bounded-retry.sh; archives fetched by a timed-out attempt stay in apt's
# cache for the next one. The job's apt.conf.d settings make a mirror that
# sends nothing fail over; the wall clock here catches one that trickles.
#
# With BROWSER_DEB_CACHE set to a folder that actions/cache restored, the
# packages in it are installed first and, when they are enough, no mirror is
# contacted at all. The cache key names the runner image and the Playwright
# version, which together decide which packages are missing. A failed local
# install falls back to the mirror. Only a run that restored nothing fills the
# folder, because only that run downloads the complete set.
#
# dpkg runs only once every archive is local, so a slow mirror never stalls
# package configuration. dpkg itself gets one bounded attempt, inside the same
# provisioning deadline: if it is stopped, the step fails and the runner, which
# is discarded after the job, is not reused.
set -euo pipefail

ffmpeg=true
if [[ ${1-} == --without-ffmpeg ]]; then
  ffmpeg=false
  shift
fi
if (($# > 0)); then
  echo "usage: $0 [--without-ffmpeg]" >&2
  exit 64
fi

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

# Succeeds when the browser and the requested tools have all they need.
nothing_missing() {
  pnpm exec playwright-core install-deps --dry-run chromium || return 1
  if [[ $ffmpeg == true ]]; then
    command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null
  fi
}

cache=${BROWSER_DEB_CACHE-}
archives=${APT_ARCHIVES:-/var/cache/apt/archives}
if [[ -n $cache ]] && compgen -G "$cache/*.deb" >/dev/null; then
  echo "::group::Install cached packages"
  # Without package sources apt cannot reach a mirror. --no-download would do the
  # same, but apt rejects it for package files given by path.
  if BOUNDED_RETRY_ATTEMPTS=1 "${retry[@]}" 300 env DEBIAN_FRONTEND=noninteractive \
    "${apt[@]}" -o Dir::Etc::sourcelist=/dev/null -o Dir::Etc::sourceparts=/dev/null \
    install --no-install-recommends "$cache"/*.deb && nothing_missing; then
    echo "::endgroup::"
    exit 0
  fi
  echo "::endgroup::"
  echo "::warning::The cached packages were not enough; downloading them" >&2
fi

if [[ -n $cache ]]; then
  # Runner images ship with hundreds of megabytes of unrelated packages here.
  # Without this they would be cached too, and installed again on every hit.
  sudo find "$archives" -maxdepth 1 -name '*.deb' -delete
fi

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
if [[ $ffmpeg == true ]]; then
  fetch_and_install -- ffmpeg
fi

# Fail here, not in the test, if anything is still missing.
pnpm exec playwright-core install-deps --dry-run chromium
if [[ $ffmpeg == true ]]; then
  for tool in ffmpeg ffprobe; do
    command -v "$tool" >/dev/null || {
      echo "::error::$tool is not on PATH after installing FFmpeg" >&2
      exit 1
    }
  done
fi

if [[ -n $cache ]] && ! compgen -G "$cache/*.deb" >/dev/null; then
  mkdir -p "$cache"
  find "$archives" -maxdepth 1 -name '*.deb' -exec cp -t "$cache" {} +
fi
