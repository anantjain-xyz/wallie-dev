# Shared by the Amp and Codex Cloud setup scripts.
supabase_mode() {
  local mode=${WALLIE_SUPABASE_MODE:-auto} driver
  if [[ "$mode" == auto && "$1" != setup && -f .wallie/supabase-mode ]]; then
    mode=$(<.wallie/supabase-mode)
  fi
  case "$mode" in
    native|docker) echo "$mode" ;;
    auto)
      # Amp builds its snapshot before the orb starts any services.
      if [[ "$2" == amp ]]; then
        echo native
        return
      fi
      driver=$(docker info --format '{{.Driver}}' 2>/dev/null || true)
      # Codex install snapshots can be built before the Docker daemon starts.
      if [[ "$driver" == vfs || ( -z "$driver" && $(uname -sm) == "Linux x86_64" && $EUID != 0 ) ]]; then
        echo native
      else
        echo docker
      fi ;;
    *) echo "Expected WALLIE_SUPABASE_MODE=auto, native or docker" >&2; return 1 ;;
  esac
}

reuse_pnpm_store() {
  # Keep the store selected by an existing checkout even when cache paths change.
  local store
  if [[ -f node_modules/.modules.yaml ]]; then
    store=$(sed -n 's/^storeDir: \(.*\)\/v10$/\1/p' node_modules/.modules.yaml)
    if [[ -n "$store" ]]; then export npm_config_store_dir="$store"; fi
  fi
}

native_running() {
  local marker=.wallie/native/ready
  [[ -s "$marker" ]] && kill -0 "$(<"$marker")" 2>/dev/null &&
    curl -fsS --max-time 2 http://127.0.0.1:54521/auth/v1/health >/dev/null 2>&1
}
