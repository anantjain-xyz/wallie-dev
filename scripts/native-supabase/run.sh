#!/usr/bin/env bash
# Run in the foreground so the orb supervisor or Ctrl-C owns the entire stack.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
state="$PWD/.wallie/native"
runtime="$state/runtime"
scripts="$PWD/scripts/native-supabase"
mkdir -p "$state/files"
exec 9>"$state/lock"
flock -n 9 || { echo "Native Supabase already running or installing" >&2; exit 1; }
if [[ ${1:-} == setup ]]; then
  [[ $(uname -sm) == "Linux x86_64" && $EUID != 0 ]] || {
    echo "Native Supabase requires a non-root Linux x86_64 user" >&2; exit 1;
  }
  python3 "$scripts/install.py" "$state"
  if [[ ! -f "$state/private.env" && ! -d "$state/db" ]]; then
    node "$scripts/keys.mjs"
  fi
fi
source "$state/app.env"
source "$state/private.env"
host=127.0.0.1
export DATABASE_URL="postgres://postgres:$DB_PASSWORD@$host:54522/postgres"
pg="$runtime/pg/bin"
rt="$runtime/realtime/app"
storage="$runtime/storage-api"
pids=()
cleanup() {
  trap - EXIT INT TERM
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  if [[ -n ${db_pid:-} ]]; then kill -INT "$db_pid" 2>/dev/null || true; fi
  wait || true
}
trap cleanup EXIT
trap 'exit 0' INT TERM

start() {
  local name=$1
  shift
  "$@" >"$state/$name.log" 2>&1 &
  pids+=("$!")
}
ready() {
  local name=$1
  shift
  for _ in {1..120}; do
    if ! kill -0 "$!" 2>/dev/null; then break; fi
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 0.5
  done
  echo "$name failed to start. See $state/$name.log" >&2
  exit 1
}
# A second checkout must never send setup requests to an existing service.
for port in 54521 54522 54525 54526 54527 54528 54529; do
  if (echo >/dev/tcp/127.0.0.1/"$port") 2>/dev/null; then
    echo "Local port $port is already in use" >&2
    exit 1
  fi
done

if [[ ! -e "$state/db/PG_VERSION" ]]; then
  "$pg/initdb" -D "$state/db" -U postgres -A scram-sha-256 --pwfile=<(echo "$DB_PASSWORD") --locale=C -E UTF8
fi
"$pg/postgres" -D "$state/db" -h "$host" -p 54522 -k '' -c wal_level=logical >"$state/postgres.log" 2>&1 &
db_pid=$!
ready postgres bash -c 'grep -q "ready to accept connections" "$1"' _ "$state/postgres.log"
if [[ ! -e "$state/initialized" ]]; then
  node "$scripts/database.mjs" init
  touch "$state/initialized"
fi

start auth env GOTRUE_API_HOST=$host GOTRUE_API_PORT=54525 API_EXTERNAL_URL="$NEXT_PUBLIC_SUPABASE_URL" \
  GOTRUE_SITE_URL="$NEXT_PUBLIC_APP_URL" GOTRUE_DB_DRIVER=postgres GOTRUE_DB_NAMESPACE=auth \
  GOTRUE_DB_DATABASE_URL="$DATABASE_URL?sslmode=disable&search_path=auth" \
  GOTRUE_DB_MIGRATIONS_PATH="$runtime/gotrue/usr/local/etc/auth/migrations" \
  GOTRUE_JWT_AUD=authenticated GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated GOTRUE_JWT_ADMIN_ROLES=service_role \
  GOTRUE_EXTERNAL_EMAIL_ENABLED=true GOTRUE_MAILER_AUTOCONFIRM=true "$runtime/gotrue/usr/local/bin/auth"
ready auth curl -fsS "http://$host:54525/health"

export PGRST_JWT_SECRET="$GOTRUE_JWT_SECRET"
pushd "$storage/app" >/dev/null
start storage env SERVER_HOST=$host SERVER_PORT=54528 ANON_KEY="$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY" \
  SERVICE_KEY="$SUPABASE_SECRET_KEY" AUTH_JWT_SECRET="$GOTRUE_JWT_SECRET" POSTGREST_URL="http://$host:54526" \
  STORAGE_BACKEND=file FILE_STORAGE_BACKEND_PATH="$state/files" FILE_SIZE_LIMIT=52428800 TENANT_ID=stub \
  REGION=local GLOBAL_S3_BUCKET=stub ENABLE_IMAGE_TRANSFORMATION=false NODE_ENV=production \
  ../lib/ld-musl-x86_64.so.1 --library-path ../lib:../usr/lib ../usr/local/bin/node dist/start/server.js
popd >/dev/null
ready storage curl -fsS "http://$host:54528/status"
node "$scripts/database.mjs" migrate
start rest env PGRST_DB_URI="postgres://authenticator:$REST_PASSWORD@$host:54522/postgres" \
  PGRST_DB_ANON_ROLE=anon PGRST_SERVER_HOST=$host PGRST_SERVER_PORT=54526 "$runtime/postgrest/bin/postgrest"
ready rest curl -fsS "http://$host:54526/"

export DB_HOST=$host DB_PORT=54522 DB_USER=postgres DB_NAME=postgres DB_SSL=false DB_IP_VERSION=ipv4
export DB_AFTER_CONNECT_QUERY='SET search_path TO _realtime' API_JWT_SECRET="$GOTRUE_JWT_SECRET"
export METRICS_JWT_SECRET="$GOTRUE_JWT_SECRET" APP_NAME=wallie_native PORT=54527 REGION=us-east-1
export REALTIME_IP_VERSION=ipv4 SELF_HOST_TENANT_NAME=realtime-dev SEED_SELF_HOST=true
export GEN_RPC_SOCKET_IP=$host GEN_RPC_TCP_SERVER_PORT=54529 GEN_RPC_TCP_CLIENT_PORT=54529
export ERL_AFLAGS='+S 2:2 -kernel inet_dist_use_interface {127,0,0,1}' ERL_EPMD_ADDRESS=$host
"$rt/bin/migrate" >"$state/realtime-migrate.log" 2>&1
if [[ ! -e "$state/tenant" ]]; then
  "$rt/bin/realtime" eval 'Realtime.Release.seeds(Realtime.Repo)' >>"$state/realtime-migrate.log" 2>&1
  touch "$state/tenant"
fi
start realtime "$rt/bin/server"
ready realtime curl -fsS -H "Authorization: Bearer $SUPABASE_SECRET_KEY" "http://$host:54527/api/tenants/realtime-dev/health"
start gateway node "$scripts/gateway.mjs"
ready gateway curl -fsS "$NEXT_PUBLIC_SUPABASE_URL/auth/v1/health"
if [[ ${1:-} == setup ]]; then
  node "$scripts/smoke.mjs"
  echo "Verified native Supabase. Run .agents/resume and source .wallie/native/app.env in your app shell."
else
  echo "Native Supabase ready on $NEXT_PUBLIC_SUPABASE_URL"
  wait -n
  exit 1
fi
