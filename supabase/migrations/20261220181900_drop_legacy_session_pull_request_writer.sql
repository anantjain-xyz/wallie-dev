-- Migration: drop_legacy_session_pull_request_writer
--
-- Drop public.record_session_pull_request, the legacy worker writer for
-- session_pull_requests.
--
-- Its only caller was ensureSourcePullRequest, reached only from the legacy
-- per-attempt source delivery after claim_session_source_delivery returned a
-- claim. 20261220171700_retire_legacy_source_delivery.sql made that claim
-- always return NULL, and #1139 deleted ensureSourcePullRequest, so no released
-- worker can call it. No other function calls it. It has also refused every
-- session with canonical PR sync (session_pr_sync) since 20261105151156. Pull
-- request links are now written only by the canonical publisher
-- (internal.finish_session_pr_sync_before_release) and the GitHub webhook and
-- observation RPCs (apply_github_pull_request_event,
-- begin/finish_github_pull_request_observation). Table-level guards on
-- session_pull_requests (workspace refs, production-session and delegated-child
-- publisher triggers, the (workspace_id, branch_name) unique key) are unchanged.
--
-- agent_runs_session_created_id_idx is kept: the session timeline, run pages,
-- review capabilities and active-run lookups filter agent_runs by session_id
-- alone and order by created_at, id. agent_runs_workspace_session_created_id_idx
-- cannot serve those queries because it leads with workspace_id.

-- Fail fast instead of waiting behind another migration or long transaction.
set local lock_timeout = '5s';

drop function if exists public.record_session_pull_request(
  uuid, uuid, uuid, text, integer, text, text, boolean, timestamp with time zone
);
