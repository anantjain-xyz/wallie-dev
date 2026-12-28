-- Migration: drop_redundant_session_and_run_indexes_and_checks
--
-- The same cleanup for `sessions` and `agent_runs`, which take the most writes.
-- Sessions come first because session transitions lock the session before its run.

set lock_timeout = '5s';

-- A left prefix of sessions_workspace_stage_updated_at_id_desc_idx.
drop index public.sessions_workspace_current_stage_idx;

-- The same columns as sessions_workspace_number_unique. Readers that order by
-- number fix one workspace, so they can scan the unique index backwards.
drop index public.sessions_workspace_number_desc_idx;

-- Built for a usage total over successful runs. get_workspace_usage now counts
-- every started run, and all other reads of successful runs start from a run,
-- job, session or trial.
drop index public.agent_runs_workspace_success_usage_idx;

-- No query filters active runs by Vercel team and project. The sandbox cleanup
-- filters those columns for runs in every status, so it cannot use this partial
-- index; agent_runs_sandbox_id_active_idx and
-- agent_runs_active_sandbox_connection_idx serve the active lookups.
drop index public.agent_runs_active_vercel_sandbox_idx;

alter table public.agent_runs
  -- agent_runs_cost_provenance allows only the same three values: the column is
  -- not null, and any other value makes both of its branches false.
  -- squawk-ignore ban-drop-constraint
  drop constraint agent_runs_cost_provenance_check,
  -- agent_runs_token_usage_provenance does the same for token_provenance.
  -- squawk-ignore ban-drop-constraint
  drop constraint agent_runs_token_provenance_check;
