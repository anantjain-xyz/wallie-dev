-- Migration: drop_unused_functions
--
-- No deployed app, worker, trigger, policy, view or other function uses the
-- functions below. RESTRICT is Postgres's default; it is spelled out so a
-- dependency nobody expected stops the migration.

set lock_timeout = '5s';

-- Backfills that ran once, in the migrations that created them. Triggers seed
-- these rows for new workspaces and factories.
-- squawk-ignore ban-drop-function
drop function
  internal.backfill_workspace_agent_provider(),
  internal.backfill_workspace_opencode_model(),
  internal.backfill_factory_linear_stage_routing()
restrict;

-- Helpers with no caller. Credential checks go through
-- internal.inspect_factory_command_credential, and a trigger on sessions enforces
-- the repair limit.
-- squawk-ignore ban-drop-function
drop function
  internal.find_factory_workflow_budget_root(uuid),
  internal.inspect_factory_machine_token(uuid, uuid, uuid, text, public.factory_command_scope),
  internal.inspect_factory_oauth_access_token(uuid, uuid, uuid, text, public.factory_command_scope),
  internal.session_repair_budget_state(uuid)
restrict;

-- Wrappers around the internal function of the same name, which stays. Workers
-- record evidence through record_session_validation_evidence_with_visual_proofs,
-- and claim_bot_turn recovers expired turns itself.
-- squawk-ignore ban-drop-function
drop function
  public.record_session_validation_evidence(uuid, text, text, jsonb, jsonb),
  public.recover_expired_bot_turns(integer)
restrict;

-- The app never read the event list of a review thread through this function, and
-- it reads unread counts from list_my_bots.
-- squawk-ignore ban-drop-function
drop function
  public.list_artifact_review_events(uuid, uuid, integer, timestamptz, uuid),
  public.my_bot_unread(uuid)
restrict;

-- enforce_session_artifact_refs has the same body, and both tables have the
-- columns it reads.
create or replace trigger session_artifact_feedback_enforce_refs
  before insert or update on public.session_artifact_feedback
  for each row execute function internal.enforce_session_artifact_refs();

-- Its only trigger now uses enforce_session_artifact_refs.
-- squawk-ignore ban-drop-function
drop function internal.enforce_session_artifact_feedback_refs() restrict;
