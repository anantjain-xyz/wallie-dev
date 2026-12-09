-- Drop the legacy publication RPC kept for workers deployed before
-- 20261220182400_drop_source_delivery_title_body.
--
-- That migration replaced public.prepare_session_source_and_checkpoint_publication
-- with a wrapper that ignored p_title and p_body and called
-- public.prepare_run_source_and_checkpoint_publication, so a worker deployed
-- before it kept working. Every worker now calls the new RPC directly: the
-- Cloudflare worker deployed with that change, and no self-hosted Node worker
-- has sent a heartbeat since 2026-09-07. The only remaining caller was the
-- worker's own PGRST202 retry, removed in the same change as this migration.
--
-- Production effect: the wrapper function is dropped. No table, row, grant on
-- another function, or the new RPC changes.
--
-- Deploy order: the new RPC already exists in production, so a worker built
-- before this change only reaches the wrapper if the new RPC is missing from
-- PostgREST's schema cache. Either order is safe.

set local lock_timeout = '5s';

-- Safe to drop: every deployed worker calls the new RPC, the worker's retry to
-- this wrapper is removed in the same change, and nothing else calls it.
-- squawk-ignore ban-drop-function
drop function if exists public.prepare_session_source_and_checkpoint_publication(
  uuid, uuid, text, text, text, text, text, text, text, text, integer, text,
  timestamp with time zone, bigint, bigint
);
