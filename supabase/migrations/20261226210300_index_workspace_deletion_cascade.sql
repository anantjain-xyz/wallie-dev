-- Migration: index_workspace_deletion_cascade
--
-- `finish_workspace_deletion` deletes the workspace row and lets the foreign
-- keys delete the rest. Each deleted session, job, run, checkpoint, pull
-- request epoch, member and stage looks up its child rows by the foreign-key
-- column. The columns below had no index that lookup can use (at best a
-- partial one, such as `agent_runs_job_attempt_idx`, whose predicate the
-- lookup does not imply), so every deleted parent scanned the whole child
-- table, all workspaces included. The delete then ran past the 8 s statement
-- timeout, rolled back, and was retried by the worker without ever finishing.

set lock_timeout = '5s';

-- Deleted agent_jobs.
create index agent_runs_agent_job_idx
  on public.agent_runs (agent_job_id);
create index session_source_deliveries_job_idx
  on public.session_source_deliveries (job_id);
create index factory_run_credential_receipts_job_idx
  on public.factory_run_credential_receipts (job_id);

-- Deleted agent_runs and their session_git_checkpoints.
create index session_job_git_inputs_pinned_run_idx
  on public.session_job_git_inputs (pinned_run_id);
create index artifact_feedback_batches_run_idx
  on public.artifact_feedback_batches (run_id);
create index artifact_feedback_batches_checkpoint_run_idx
  on public.artifact_feedback_batches (checkpoint_run_id);

-- Deleted sessions and their session_pr_epochs.
create index session_source_deliveries_session_idx
  on public.session_source_deliveries (session_id);
create index factory_run_credential_receipts_session_only_idx
  on public.factory_run_credential_receipts (session_id);
create index session_pr_merge_requests_session_idx
  on public.session_pr_merge_requests (session_id);
create index session_pr_operations_epoch_idx
  on public.session_pr_operations (epoch_id);

-- Deleted session_artifacts.
create index session_review_hold_releases_artifact_idx
  on public.session_review_hold_releases (artifact_id);

-- Deleted workspace_members.
create index sessions_creator_member_idx
  on public.sessions (creator_member_id) where creator_member_id is not null;
create index agent_jobs_requested_by_member_idx
  on public.agent_jobs (requested_by_member_id) where requested_by_member_id is not null;
create index agent_runs_triggered_by_member_idx
  on public.agent_runs (triggered_by_member_id) where triggered_by_member_id is not null;

-- Deleted pipeline_stages.
create index sessions_auto_approve_plan_stage_idx
  on public.sessions (auto_approve_plan_stage_id) where auto_approve_plan_stage_id is not null;
create index agent_jobs_stage_idx
  on public.agent_jobs (stage_id) where stage_id is not null;
create index agent_runs_stage_idx
  on public.agent_runs (stage_id) where stage_id is not null;
