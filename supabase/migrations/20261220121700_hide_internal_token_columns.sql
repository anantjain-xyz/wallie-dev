set local lock_timeout = '5s';

-- Hide internal fencing tokens from browser-reachable roles.
--
-- Three workspace-readable tables carried worker-only fencing tokens that
-- `authenticated` could read through table-wide SELECT, and through Realtime
-- payloads where the table is published:
--
--   session_pull_requests.github_observation_token
--   repository_onboarding_status.setup_pr_observation_token
--   session_pr_refresh_queue.claim_token
--
-- Each token is minted and checked only inside service-role-only definer RPCs
-- (begin/finish_github_pull_request_observation, claim/finish_github_pr_refresh),
-- so reading one grants no capability today. They are still bearer-style
-- fencing values with no member use, so they follow the column-grant convention
-- of the personal credential and review-thread write-back tables: no
-- table-level SELECT for `authenticated`, only column-level SELECT on every
-- other column. Realtime sends subscribers only the columns they can select.
--
-- Application reads of these tables through RLS clients name their columns,
-- and the only security-invoker view on them
-- (session_pr_verification_currentness) does not reference a hidden column.
--
-- Existing INSERT/UPDATE/DELETE privileges, RLS policies, and service_role
-- privileges are unchanged. Every statement is idempotent: revoking a
-- table-level privilege also clears column privileges of the same kind, and the
-- grants below then restore exactly the intended column set.

-- session_pull_requests ----------------------------------------------------
-- authenticated: SELECT only (writes go through service-role RPCs).

revoke all on table public.session_pull_requests from public, anon;
revoke select, insert, update, delete, truncate, references, trigger
  on table public.session_pull_requests from authenticated;
grant select (
  id, session_id, workspace_id, github_repository_id, branch_name,
  pull_request_number, pull_request_url, pull_request_state, is_draft,
  created_at, updated_at, github_updated_at
) on table public.session_pull_requests to authenticated;

-- repository_onboarding_status ---------------------------------------------
-- authenticated: the table-level INSERT/UPDATE/DELETE it holds today (scoped
-- to managers by repository_onboarding_status_manage) is left untouched.

revoke all on table public.repository_onboarding_status from public, anon;
revoke select, truncate, references, trigger
  on table public.repository_onboarding_status from authenticated;
grant select (
  id, workspace_id, github_repository_id, status, setup_branch_name,
  setup_pr_number, setup_pr_url, installed_skill_version, installed_skill_hash,
  conflict_report, last_error, created_at, updated_at, setup_pr_updated_at,
  setup_pr_state
) on table public.repository_onboarding_status to authenticated;

-- session_pr_refresh_queue -------------------------------------------------
-- authenticated: SELECT only (the queue is mutated through fenced RPCs).

revoke all on table public.session_pr_refresh_queue from public, anon;
revoke select, insert, update, delete, truncate, references, trigger
  on table public.session_pr_refresh_queue from authenticated;
grant select (
  session_id, workspace_id, requested_generation, status, claim_generation,
  lease_expires_at, context, last_observation_id, last_error_code,
  attempt_count, next_attempt_at, updated_at
) on table public.session_pr_refresh_queue to authenticated;
