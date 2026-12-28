-- Migration: revoke_grants_that_enable_nothing
--
-- Privileges that no caller needs. This only narrows access.

set lock_timeout = '5s';

-- Trigger functions. Postgres checks EXECUTE when a trigger is created, which
-- migrations do as the owner, and not when it fires; a trigger function cannot
-- be called any other way.
revoke execute on function
  internal.advance_workspace_linear_routing_version(),
  internal.bump_codex_credential_version(),
  internal.enforce_agent_job_refs(),
  internal.enforce_agent_run_message_refs(),
  internal.enforce_agent_run_refs(),
  internal.enforce_github_repository_refs(),
  internal.enforce_pipeline_stage_refs(),
  internal.enforce_session_artifact_feedback_refs(),
  internal.enforce_session_artifact_refs(),
  internal.enforce_session_phase_completion_refs(),
  internal.enforce_session_pull_request_refs(),
  internal.enforce_session_refs(),
  internal.enforce_workspace_onboarding_selected_repository_ref(),
  internal.enforce_workspace_repository_profile_refs(),
  internal.enforce_workspace_secret_refs(),
  internal.guard_accepted_git_delivery(),
  internal.guard_checkpoint_publication(),
  internal.guard_git_lineage(),
  internal.guard_git_producer_identity(),
  internal.guard_git_review_handoff(),
  internal.guard_source_artifact_publication(),
  internal.seed_factory_linear_stage_routing(),
  internal.seed_workspace_linear_routing(),
  internal.touch_updated_at()
from service_role;

-- Both functions report only what the signed-in caller (auth.uid()) may see. The
-- service key has no user, so for it they find nothing. The app calls them with
-- the caller's own session.
revoke execute on function
  public.get_session_prompt_attachments(text, integer),
  public.get_workspace_usage(uuid)
from service_role;

-- Both sequences belong to GENERATED ALWAYS AS IDENTITY columns. An insert draws
-- the value without a privilege check on the sequence, and none of these roles
-- can insert into the tables. SELECT and USAGE were revoked earlier.
revoke update on sequence
  public.factory_audit_events_id_seq,
  public.session_stage_approval_receipts_approval_number_seq
from anon, authenticated, service_role;
