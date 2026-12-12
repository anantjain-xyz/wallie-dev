# Source from Bash to keep the project toolchain active in this shell.
cloud_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.wallie/cloud"
export COREPACK_HOME="$cloud_dir/corepack"
export XDG_CACHE_HOME="$cloud_dir/cache" XDG_DATA_HOME="$cloud_dir/data"
export XDG_CONFIG_HOME="$cloud_dir/config" npm_config_cache="$cloud_dir/npm"
export PATH="$cloud_dir/bin:$PATH"
export NODE_USE_ENV_PROXY=1 NEXT_TELEMETRY_DISABLED=1 SUPABASE_TELEMETRY_DISABLED=1
if [[ ${NODE_OPTIONS:-} != *--max-old-space-size* ]]; then
  export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=4608"
fi
