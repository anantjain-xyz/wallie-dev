-- Migration: revoke_production_only_grants
--
-- Production holds four grants that a database built from the migrations does
-- not, left by older Supabase default privileges when the objects were
-- created. Revoke them so production matches the baseline; everywhere else
-- this is a no-op.
--
-- service_role writes dispatch rows only through the SECURITY DEFINER claim
-- functions (claim_next_worker_dispatch, claim_next_worker_auth_dispatch), and
-- 20261024143215_cloudflare_worker_dispatch granted it select, update and
-- delete only.
--
-- Clients draw sequence values through column defaults, which UPDATE allows;
-- they have no need to read a sequence's state (SELECT) or call currval
-- (USAGE).

set lock_timeout = '5s';

revoke insert on table public.worker_dispatches, public.worker_auth_dispatches from service_role;

revoke select, usage on sequence
  public.factory_audit_events_id_seq,
  public.session_stage_approval_receipts_approval_number_seq
from anon, authenticated, service_role;
