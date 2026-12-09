-- One-time cleanup of abandoned worker heartbeat rows.
--
-- A worker row is deleted on graceful shutdown (src/worker/heartbeat.ts
-- deregisterWorker). Rows survive only when a worker stops without that step:
-- retired self-hosted Node workers and Cloudflare workflows that crashed
-- before their finally block. Every reader (src/worker/stall-detector.ts and
-- src/lib/sandbox-connections/run-cleanup-ownership.ts) ignores rows whose
-- last_heartbeat_at is older than FRESH_WORKER_HEARTBEAT_MS (60 seconds), so
-- these rows have no effect other than being scanned.
--
-- A live worker rewrites its row every 10 seconds, so a one-day cutoff cannot
-- touch one. A worker that restarts with the same worker_id upserts its row
-- again in registerWorker. This migration changes no schema.

set local lock_timeout = '5s';

delete from public.worker_heartbeats
where last_heartbeat_at < now() - interval '1 day';
