-- Migration: run_routed_configuration
--
-- A routing decision in shadow mode does not say whether the run was routed. A
-- canary's baseline group keeps a shadow decision, yet it runs the routing that
-- was active before the canary. Run Inspector read only the decision, so it said
-- that routing was not applied.
--
-- get_run_routed_configuration returns the configuration an attempt was routed
-- to, from the reader that routes runs. It is a new function because released
-- web code refuses extra fields from get_run_routing_decision.

set lock_timeout = '5s';

create function internal.get_run_routed_configuration(
  target_workspace_id uuid, target_run_id uuid, target_attempt_count integer
) returns jsonb
    language sql stable security definer
    set search_path to ''
    as $$
  select internal.effective_factory_routing_execution(owner.workspace_id, owner.factory_id,
    manifest.routing_decision_session_id, manifest.stage_id)->'configuration'
  from public.session_attempt_manifests manifest
  join public.agent_runs run
    on (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.attempt_count, run.stage_id) =
       (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.job_id, manifest.attempt_count, manifest.stage_id)
  join public.sessions owner on (owner.workspace_id, owner.id) = (run.workspace_id, run.session_id)
  where (manifest.workspace_id, manifest.run_id, manifest.attempt_count) =
    (target_workspace_id, target_run_id, target_attempt_count)
    and manifest.routing_decision_session_id is not null
    and auth.uid() is not null and internal.can_access_session(owner.id)
$$;

comment on function internal.get_run_routed_configuration(uuid, uuid, integer) is
  'The configuration an attempt was routed to: a one-task override, the applied decision, or a canary baseline''s earlier routing. Null when routing was not applied, or the caller cannot access the session.';

create function public.get_run_routed_configuration(
  target_workspace_id uuid, target_run_id uuid, target_attempt_count integer
) returns jsonb
    language sql stable
    set search_path to ''
    as $$
  select internal.get_run_routed_configuration(target_workspace_id, target_run_id, target_attempt_count)
$$;

revoke all on function internal.get_run_routed_configuration(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.get_run_routed_configuration(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function internal.get_run_routed_configuration(uuid, uuid, integer) to authenticated;
grant execute on function public.get_run_routed_configuration(uuid, uuid, integer) to authenticated;
