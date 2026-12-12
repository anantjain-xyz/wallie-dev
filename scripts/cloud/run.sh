#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/cloud/activate.sh

setup() {
  mkdir -p "$cloud_dir"/{bin,home}
  corepack enable --install-directory "$cloud_dir/bin" pnpm
  pnpm --version
  CI=true pnpm install --frozen-lockfile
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
  if [[ ! -x /usr/bin/chromium ]]; then
    pnpm exec playwright install chromium
  fi
}

doctor() {
  for tool in node pnpm supabase; do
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
  supabase status >/dev/null 2>&1 && echo 'Supabase running' || echo 'Supabase offline'
  [[ -f .env.local ]] && echo '.env.local present' || echo '.env.local absent'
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
  db) database ;;
  build) offline_web; exec pnpm build ;;
  ui)
    offline_web
    export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
    export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=fixture-only
    export NEXT_PUBLIC_APP_URL=http://localhost:3000 WALLIE_DEPLOY_ENV=development
    exec pnpm dev --webpack -p 3000 ;;
  dev)
    database
    offline_web
    exec node --env-file=.env.local scripts/cloud/start.mjs ;;
  safety)
    # The passthrough sandbox requires a clean machine with no managed Codex config.
    docker --host=unix:///var/run/docker.sock run --rm --network none \
      -v "$PWD:/app:ro" -v /usr/bin/git:/usr/bin/git:ro -w /app \
      node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 \
      node node_modules/vitest/vitest.mjs run --no-cache --configLoader runner src/lib/agent-runner/safety.test.ts ;;
  integration)
    database
    pnpm db:types:check
    pnpm check:db-tests
    pnpm check:continuity
    pnpm check:factory-runtime --workdir "$PWD" "${@:2}" ;;
  *) echo "Expected setup, doctor, db, build, ui, dev, safety or integration" >&2; exit 2 ;;
esac
