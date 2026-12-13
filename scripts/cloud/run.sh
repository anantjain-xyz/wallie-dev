#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/cloud/activate.sh
source scripts/native-supabase/mode.sh
backend=$(supabase_mode "${1:-}" cloud)

setup() {
  mkdir -p "$cloud_dir"/{bin,home}
  corepack enable --install-directory "$cloud_dir/bin" pnpm
  pnpm --version
  (reuse_pnpm_store; CI=true pnpm install --frozen-lockfile)
  if [[ ! -x /usr/bin/chromium ]]; then
    pnpm exec playwright install chromium
  fi
  if [[ "$backend" == native ]]; then
    bash scripts/native-supabase/run.sh setup
    echo native > .wallie/supabase-mode
    echo "Run bash scripts/cloud/run.sh dev to start Wallie."
    return
  fi
  # Only the CLI needs a private writable HOME. Leave Git and Docker settings alone.
  cat > "$cloud_dir/bin/supabase" <<'SH'
#!/usr/bin/env bash
dir="$(dirname "$0")/.."
HOME="$dir/home" exec "$dir/tools/node_modules/.bin/supabase" "$@"
SH
  chmod 755 "$cloud_dir/bin/supabase"
  if [[ "$(supabase --version 2>/dev/null || true)" != 2.113.0 ]]; then
    npm install --prefix "$cloud_dir/tools" --no-audit --no-fund supabase@2.113.0
  fi
  supabase --version
  echo docker > .wallie/supabase-mode
}

doctor() {
  local tools=(node pnpm)
  if [[ "$backend" == docker ]]; then tools+=(supabase); fi
  for tool in "${tools[@]}"; do
    printf '%s ' "$tool"
    "$tool" --version || echo 'unavailable, run bash scripts/cloud/run.sh setup'
  done
  printf 'Playwright '
  pnpm exec playwright --version || echo 'unavailable'
  /usr/bin/chromium --version 2>/dev/null || echo 'Using Playwright browser cache'
  printf 'Commits ahead / behind cached origin/main: '
  git rev-list --left-right --count HEAD...origin/main || echo 'origin/main unavailable'
  df -h .
  docker info --format 'Docker {{.ServerVersion}} ({{.Driver}})' || echo 'Docker unavailable'
  echo "Supabase mode: $backend"
  if [[ "$backend" == native ]]; then
    native_running && echo 'Native Supabase running' || echo 'Native Supabase offline'
  else
    supabase status >/dev/null 2>&1 && echo 'Supabase running' || echo 'Supabase offline'
  fi
  [[ -f .env.local ]] && echo '.env.local present' || echo '.env.local absent'
}

stop_native_dev() {
  if [[ -n ${app_pid:-} ]]; then
    kill -TERM "$app_pid" 2>/dev/null || true
    wait "$app_pid" 2>/dev/null || true
  fi
  kill -TERM "$db_pid" 2>/dev/null || true
  wait "$db_pid" 2>/dev/null || true
}

native_dev() {
  # Only stop services that this command started. The app must never inherit
  # the private database and signing credentials from the backend process.
  if native_running; then
    exec node scripts/cloud/start.mjs --native
  fi
  setsid bash scripts/native-supabase/run.sh &
  db_pid=$!
  trap stop_native_dev EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  until native_running; do
    if ! kill -0 "$db_pid" 2>/dev/null; then
      echo "Native Supabase failed to start. Check .wallie/native/*.log" >&2
      exit 1
    fi
    sleep 0.5
  done
  node scripts/cloud/start.mjs --native &
  app_pid=$!
  wait -n "$db_pid" "$app_pid"
}

database() {
  if ! supabase status >/dev/null 2>&1; then
    # vfs copies each parent layer. A cold start exhausted the 8 GiB cloud disk.
    if [[ "$(docker info --format '{{.Driver}}')" == vfs &&
          "$(df -Pk . | awk 'END {print $4}')" -lt 8388608 &&
          -z "$(docker images -q '*/supabase/postgres')" ]]; then
      echo 'Insufficient space for a cold Supabase pull on Docker vfs. Increase disk or use pnpm dev:ui.' >&2
      return 1
    fi
    supabase start --exclude studio,edge-runtime,logflare,vector,supavisor >/dev/null
  fi
  supabase status -o json | node scripts/cloud/local-env.mjs
}

offline_web() {
  export NEXT_FONT_GOOGLE_MOCKED_RESPONSES="$PWD/scripts/cloud/fonts.cjs"
}

case "${1:-}" in
  setup) setup ;;
  doctor) doctor ;;
  db)
    if [[ "$backend" == native ]]; then
      if native_running; then echo "Native Supabase already running"; exit 0; fi
      exec bash scripts/native-supabase/run.sh
    fi
    database ;;
  login)
    if [[ "$backend" != native ]] || ! native_running; then
      echo "Start native Supabase with bash scripts/cloud/run.sh dev first." >&2
      exit 1
    fi
    exec node --env-file=.wallie/native/app.env scripts/native-supabase/login.mjs ;;
  build) offline_web; exec pnpm build ;;
  ui)
    offline_web
    export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
    export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=fixture-only
    export NEXT_PUBLIC_APP_URL=http://localhost:3000 WALLIE_DEPLOY_ENV=development
    exec pnpm dev --webpack -p 3000 ;;
  dev)
    offline_web
    if [[ "$backend" == native ]]; then native_dev; exit; fi
    database
    exec node --env-file=.env.local scripts/cloud/start.mjs ;;
  safety)
    # The passthrough sandbox requires a clean machine with no managed Codex config.
    docker --host=unix:///var/run/docker.sock run --rm --network none \
      -v "$PWD:/app:ro" -v /usr/bin/git:/usr/bin/git:ro -w /app \
      node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 \
      node node_modules/vitest/vitest.mjs run --no-cache --configLoader runner src/lib/agent-runner/safety.test.ts ;;
  integration)
    if [[ "$backend" != docker ]]; then
      echo "Integration checks require Docker. Run setup and integration with WALLIE_SUPABASE_MODE=docker." >&2
      exit 1
    fi
    database
    pnpm db:types:check
    pnpm check:db-tests
    pnpm check:continuity
    pnpm check:factory-runtime --workdir "$PWD" "${@:2}" ;;
  *) echo "Expected setup, doctor, db, login, build, ui, dev, safety or integration" >&2; exit 2 ;;
esac
