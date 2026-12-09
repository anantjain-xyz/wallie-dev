#!/usr/bin/env bash
# Model-check docs/architecture/tla/SessionLifecycle.tla with TLC.
#
# Usage:
#   scripts/tla/run-tlc.sh                    # both checks below (pnpm check:tla)
#   scripts/tla/run-tlc.sh <cfg>              # <cfg> must pass
#   scripts/tla/run-tlc.sh --expect-violation <Invariant> <cfg>
#
# <cfg> is a file name in docs/architecture/tla/.
#
# With no arguments the script first runs SessionLifecycleMustFail.cfg, which
# must violate NoReviewWhileGenerating, then the shipped SessionLifecycle.cfg,
# which must pass.
#
# A plain <cfg> passes only when TLC finds no error. With --expect-violation it
# passes only when TLC stops on a violation of exactly <Invariant> (TLC exit
# code 12); a clean pass, a different violation, a deadlock, or a parse or
# configuration error all fail. This proves the model is not vacuous.
#
# The pinned tla2tools.jar is downloaded once into .wallie/tla/ (git-ignored)
# and its SHA-256 is checked against TLA2TOOLS_SHA256 below before every run.
#
# Environment:
#   TLC_WORKERS   TLC worker threads (default: all available cores)
#   TLC_JAVA_OPTS extra JVM options, e.g. -Xmx4g
set -euo pipefail

# Latest stable TLA+ tools release. v1.8.0 is a rolling pre-release whose
# asset is replaced over time, so it cannot be pinned by hash.
readonly TLA2TOOLS_VERSION="v1.7.4"
readonly TLA2TOOLS_URL="https://github.com/tlaplus/tlaplus/releases/download/${TLA2TOOLS_VERSION}/tla2tools.jar"
readonly TLA2TOOLS_SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"

# tlc2.output.EC.ExitStatus
readonly TLC_EXIT_SUCCESS=0
readonly TLC_EXIT_VIOLATION_SAFETY=12

readonly SPEC="SessionLifecycle.tla"
readonly SHIPPED_CFG="SessionLifecycle.cfg"
readonly MUST_FAIL_CFG="SessionLifecycleMustFail.cfg"
readonly MUST_FAIL_INVARIANT="NoReviewWhileGenerating"

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
spec_dir="$repo_root/docs/architecture/tla"
cache_dir="$repo_root/.wallie/tla"
jar="$cache_dir/tla2tools-${TLA2TOOLS_VERSION}.jar"

usage() {
  echo "usage: $0 [[--expect-violation <Invariant>] <cfg>]" >&2
  exit 64
}

sha256_of() {
  if command -v sha256sum > /dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

ensure_jar() {
  mkdir -p "$cache_dir"
  if [[ -f "$jar" && $(sha256_of "$jar") == "$TLA2TOOLS_SHA256" ]]; then
    return
  fi
  rm -f "$jar"
  echo "Downloading tla2tools.jar ${TLA2TOOLS_VERSION}..."
  local partial="$jar.partial"
  curl --fail --silent --show-error --location --retry 3 --max-time 120 \
    --output "$partial" "$TLA2TOOLS_URL"
  local actual
  actual=$(sha256_of "$partial")
  if [[ "$actual" != "$TLA2TOOLS_SHA256" ]]; then
    rm -f "$partial"
    echo "error: tla2tools.jar SHA-256 mismatch: expected $TLA2TOOLS_SHA256, got $actual" >&2
    exit 1
  fi
  mv "$partial" "$jar"
}

# run_check <cfg> [<expected invariant>]
run_check() {
  local cfg=$1 expected_invariant=${2-}
  if [[ ! -f "$spec_dir/$cfg" ]]; then
    echo "error: $spec_dir/$cfg does not exist" >&2
    return 1
  fi

  local workdir status started elapsed
  workdir=$(mktemp -d "${TMPDIR:-/tmp}/wallie-tlc.XXXXXX")
  started=$SECONDS
  echo "== TLC: $cfg${expected_invariant:+ (must violate $expected_invariant)}"
  # TLC_JAVA_OPTS is intentionally word-split into separate JVM options.
  # shellcheck disable=SC2086
  set +e
  (
    cd "$spec_dir"
    java -XX:+UseParallelGC ${TLC_JAVA_OPTS-} -cp "$jar" tlc2.TLC \
      -workers "${TLC_WORKERS:-auto}" -metadir "$workdir/states" -config "$cfg" "$SPEC"
  ) 2>&1 | tee "$workdir/tlc.log"
  status=${PIPESTATUS[0]}
  set -e
  elapsed=$((SECONDS - started))

  local result=1
  if [[ -z $expected_invariant ]]; then
    if [[ $status -eq $TLC_EXIT_SUCCESS ]]; then
      echo "TLC found no error in $cfg (${elapsed}s)."
      result=0
    else
      echo "error: TLC reported an error for $cfg (exit $status, ${elapsed}s)." >&2
    fi
  elif [[ $status -eq $TLC_EXIT_VIOLATION_SAFETY ]] &&
    grep -q "^Error: Invariant $expected_invariant is violated" "$workdir/tlc.log"; then
    echo "TLC found the expected $expected_invariant violation in $cfg (${elapsed}s); the model is not vacuous."
    result=0
  elif [[ $status -eq $TLC_EXIT_SUCCESS ]]; then
    echo "error: $cfg must violate $expected_invariant, but TLC found no error. The model has become vacuous." >&2
  else
    echo "error: $cfg must violate $expected_invariant (TLC exit $TLC_EXIT_VIOLATION_SAFETY), but TLC exited $status without that violation." >&2
  fi
  rm -rf "$workdir"
  return $result
}

expected_invariant=""
if [[ ${1-} == --expect-violation ]]; then
  [[ $# -ge 3 && -n $2 ]] || usage
  expected_invariant=$2
  shift 2
fi
[[ $# -le 1 ]] || usage

ensure_jar
echo "tla2tools.jar ${TLA2TOOLS_VERSION} sha256:${TLA2TOOLS_SHA256} verified."

if [[ $# -eq 0 ]]; then
  run_check "$MUST_FAIL_CFG" "$MUST_FAIL_INVARIANT"
  run_check "$SHIPPED_CFG"
else
  run_check "$(basename "$1")" "$expected_invariant"
fi
