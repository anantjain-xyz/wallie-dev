-- Stage-scoped routing decisions, storage only (expand).
--
-- Today a routing policy is evaluated once at admission and its single
-- decision/execution on session_factory_admission_inputs applies to every
-- stage of the session. A later, opt-in policy version is evaluated per stage
-- and stores one immutable decision per (session, stage). This migration only
-- adds the storage and the readers:
--
--  * session_factory_admission_inputs.routing_scope: 'session' (every existing
--    and every current admission) or 'stage';
--  * session_factory_stage_routing_decisions: one row per routed stage;
--  * session_factory_routing_overrides.stage_id: null is today's session-wide
--    override; a stage id scopes the override to that stage;
--  * session_attempt_manifests.routing_decision_stage_id: the stage decision an
--    attempt executed under;
--  * stage-aware readers. Scope 'session' keeps exactly today's results for
--    every stage argument. Scope 'stage' precedence for a stage is: its routing
--    decision, then the stage's own runtime override, then definition.agent.
--
-- Nothing writes routing_scope = 'stage' or inserts decision rows yet, so
-- behaviour is unchanged.

-- Admission scope ---------------------------------------------------------------

alter table public.session_factory_admission_inputs
  add column routing_scope text not null default 'session'
    constraint session_factory_admission_routing_scope_check check (routing_scope in ('session', 'stage'));

comment on column public.session_factory_admission_inputs.routing_scope is
  'session: routing_decision/routing_execution apply to every stage. stage: decisions live per stage in session_factory_stage_routing_decisions.';

-- Lets a stage decision reference the exact admission scope (workspace, factory
-- and activation), not only the session.
alter table public.session_factory_admission_inputs
  add constraint session_factory_admission_inputs_scope_key
    unique (session_id, workspace_id, factory_id, activation_number);

-- Stage decisions ------------------------------------------------------------------

create table public.session_factory_stage_routing_decisions (
  session_id uuid not null,
  stage_id uuid not null,
  workspace_id uuid not null,
  factory_id uuid not null,
  activation_number bigint not null,
  stage_position integer not null check (stage_position > 0),
  stage_slug text not null check (btrim(stage_slug) <> ''),
  decision jsonb not null,
  execution jsonb,
  canary_id uuid,
  canary_arm text,
  canary_eligible boolean,
  canary_bucket integer,
  canary_baseline_execution jsonb,
  created_at timestamptz not null default clock_timestamp(),
  primary key (session_id, stage_id),
  constraint session_stage_routing_admission_fk foreign key (session_id, workspace_id, factory_id, activation_number)
    references public.session_factory_admission_inputs(session_id, workspace_id, factory_id, activation_number)
    on delete cascade,
  constraint session_stage_routing_session_fk foreign key (session_id, workspace_id, factory_id)
    references public.sessions(id, workspace_id, factory_id) on delete cascade,
  constraint session_stage_routing_canary_scope_fk foreign key (workspace_id, factory_id, canary_id, activation_number)
    references public.factory_routing_canaries(workspace_id, factory_id, id, activation_number)
    deferrable initially deferred,
  -- Same receipt shape as session_admission_routing_decision_format.
  constraint session_stage_routing_decision_format check (
    jsonb_typeof(decision) is not distinct from 'object'
    and decision->'version' is not distinct from '1'::jsonb
    and (
      (decision->>'mode' is not distinct from 'shadow' and execution is null)
      or (decision->>'mode' is not distinct from 'active'
        and decision->>'disposition' is not distinct from 'selected'
        and jsonb_typeof(execution) is not distinct from 'object'
        and execution->'configuration' is not distinct from decision->'configuration'
        and execution->>'benchmarkCandidateKey' is not distinct from decision->>'benchmarkCandidateKey')
    )
  ),
  -- Same assignment rules as session_factory_admission_canary_assignment_check.
  constraint session_stage_routing_canary_assignment_check check ((
    (canary_id is null and canary_arm is null and canary_eligible is null and canary_bucket is null
      and canary_baseline_execution is null)
    or (canary_id is not null and canary_eligible is not null and canary_arm is not null
      and ((canary_eligible and canary_bucket is not null and canary_bucket between 0 and 9999)
        or (not canary_eligible and canary_bucket is null and canary_arm = 'baseline'))
      and ((canary_arm = 'candidate' and execution is not null and canary_baseline_execution is null)
        or (canary_arm = 'baseline' and execution is null
          and (canary_baseline_execution is null or jsonb_typeof(canary_baseline_execution) = 'object'))))
  ) is true)
);

comment on table public.session_factory_stage_routing_decisions is
  'Immutable per-stage routing decision of a stage-scoped admission. stage_position is the 1-based index of stage_id in selected_stage_ids; stage_slug is the pinned definition slug.';

-- At most one canary-eligible stage per session.
create unique index session_stage_routing_one_canary_stage_idx
  on public.session_factory_stage_routing_decisions(session_id) where canary_eligible;
create index session_stage_routing_canary_idx
  on public.session_factory_stage_routing_decisions(workspace_id, factory_id, canary_id, created_at, session_id)
  where canary_id is not null;
create index session_stage_routing_scope_idx
  on public.session_factory_stage_routing_decisions(session_id, workspace_id, factory_id, activation_number);
create index session_stage_routing_activation_idx
  on public.session_factory_stage_routing_decisions(workspace_id, factory_id, activation_number);

alter table public.session_factory_stage_routing_decisions enable row level security;
revoke all on public.session_factory_stage_routing_decisions from public, anon, authenticated, service_role;
grant select on public.session_factory_stage_routing_decisions to service_role;

create function internal.preserve_factory_stage_routing_decision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and (
    not exists (select 1 from public.sessions where id = old.session_id)
    or not exists (select 1 from public.workspaces where id = old.workspace_id)
  ) then return old; end if;
  raise exception 'Factory stage routing decisions are immutable.' using errcode = '23514';
end;
$$;

revoke all on function internal.preserve_factory_stage_routing_decision() from public, anon, authenticated, service_role;
create trigger preserve_factory_stage_routing_decision before update or delete
  on public.session_factory_stage_routing_decisions
  for each row execute function internal.preserve_factory_stage_routing_decision();

-- Stage-scoped overrides --------------------------------------------------------

alter table public.session_factory_routing_overrides add column stage_id uuid;

comment on column public.session_factory_routing_overrides.stage_id is
  'Null: the session-wide override of a session-scoped admission. Otherwise the routed stage the override applies to under stage scope.';

-- Attempt manifests ---------------------------------------------------------------

alter table public.session_attempt_manifests
  add column routing_decision_stage_id uuid,
  add constraint attempt_manifest_routing_decision_stage
    check (routing_decision_stage_id is null
      or (routing_decision_session_id is not null and routing_decision_stage_id = stage_id)),
  add constraint attempt_manifest_routing_stage_decision_fk
    foreign key (routing_decision_session_id, routing_decision_stage_id)
    references public.session_factory_stage_routing_decisions(session_id, stage_id);

create index session_attempt_manifests_routing_stage_decision_idx
  on public.session_attempt_manifests(routing_decision_session_id, routing_decision_stage_id)
  where routing_decision_stage_id is not null;

comment on column public.session_attempt_manifests.routing_decision_stage_id is
  'The stage routing decision this attempt executed under (stage-scoped admissions only).';

-- Readers ----------------------------------------------------------------------------

-- Every caller passes three positional arguments; the defaulted stage keeps them
-- resolving to this one function. No overload is left behind.
drop function internal.effective_factory_routing_execution(uuid, uuid, uuid);

create function internal.effective_factory_routing_execution(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_session_id uuid,
  p_stage_id uuid default null
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when admission.routing_scope = 'stage' then (
      select coalesce(
        case when override.stage_id = decision.stage_id then override.routing_execution end,
        decision.execution, decision.canary_baseline_execution)
      from public.session_factory_stage_routing_decisions decision
      where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number) =
          (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number)
        and decision.stage_id = coalesce(p_stage_id, (select owner.current_stage_id from public.sessions owner
          where (owner.id, owner.workspace_id) = (admission.session_id, admission.workspace_id))))
    else coalesce(override.routing_execution, admission.routing_execution, admission.routing_canary_baseline_execution)
  end
  from public.session_factory_admission_inputs admission
  left join public.session_factory_routing_overrides override
    on (override.workspace_id, override.factory_id, override.session_id, override.activation_number) =
       (admission.workspace_id, admission.factory_id, admission.session_id, admission.activation_number)
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_workspace_id, p_factory_id, p_session_id)
$$;

comment on function internal.effective_factory_routing_execution(uuid, uuid, uuid, uuid) is
  'Pinned routed execution. Session scope: override, admission execution, canary baseline (stage ignored). Stage scope, for the given or current stage: a matching stage override, the stage decision execution, its canary baseline; null when the stage has no decision.';

revoke all on function internal.effective_factory_routing_execution(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function internal.effective_factory_routing_execution(uuid, uuid, uuid, uuid) to service_role;

-- PostgREST cannot choose between overloads that differ by a defaulted
-- argument, so the RPC is replaced rather than overloaded. A three-argument
-- call from an older worker resolves to this function.
drop function public.get_session_factory_routing_execution(uuid, uuid, uuid);

create function public.get_session_factory_routing_execution(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_session_id uuid,
  p_stage_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform internal.assert_checkpoint_publication_service();
  return internal.effective_factory_routing_execution(p_workspace_id, p_factory_id, p_session_id, p_stage_id);
end;
$$;

revoke all on function public.get_session_factory_routing_execution(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_session_factory_routing_execution(uuid, uuid, uuid, uuid) to service_role;

-- The pinned definition a stage executes. Session scope ignores the stage and
-- returns exactly the previous one-argument result. Stage scope overlays that
-- stage's routed execution (when it has one) onto definition.agent and drops
-- the stage's own agent so factory_definition_stage_agent() returns the routed
-- runtime; an unrouted stage gets the pinned definition untouched. A stage-scope
-- result describes only the requested stage.
create function internal.pinned_session_execution_definition(p_session public.sessions, p_stage_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  definition jsonb;
  routing jsonb;
  routed_agent jsonb;
  scope text;
  stage_id uuid;
begin
  if not p_session.execute_pinned_definition then return null; end if;
  select r.definition_json::jsonb into definition
  from public.factory_definition_revisions r
  where (r.workspace_id, r.id) = (p_session.workspace_id, p_session.factory_definition_revision_id);
  if not found
     or coalesce(definition->'schemaVersion' not in ('1'::jsonb, '2'::jsonb), true)
     or definition->>'kind' is distinct from 'serial'
     or definition->>'pipelineId' is distinct from p_session.pipeline_id::text then
    raise exception 'Pinned factory definition is unavailable.' using errcode = '55000';
  end if;
  if p_session.execution_purpose <> 'production' or not (definition ? 'modelRouting') then
    return definition;
  end if;

  select admission.routing_scope into scope
  from public.session_factory_admission_inputs admission
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_session.workspace_id, p_session.factory_id, p_session.id);
  if scope is distinct from 'stage' then
    routing := internal.effective_factory_routing_execution(p_session.workspace_id, p_session.factory_id, p_session.id);
  else
    stage_id := coalesce(p_stage_id, p_session.current_stage_id);
    routing := internal.effective_factory_routing_execution(p_session.workspace_id, p_session.factory_id,
      p_session.id, stage_id);
  end if;
  if routing is null then return definition; end if;

  select revision.definition_json::jsonb->'implementationAgent' into routed_agent
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (p_session.workspace_id, p_session.factory_id, (routing#>>'{configuration,definitionRevisionId}')::uuid,
      routing->>'definitionDigest');
  if not found or (routed_agent - 'promptMd') is distinct from routing->'implementationAgent'
    or definition->>'credentialBindingId' is distinct from routing->>'credentialBindingId'
    or (definition ? 'executionGrant' and definition#>>'{implementationAgent,agentId}' is distinct from routed_agent->>'agentId')
    or (jsonb_array_length(definition#>'{mcpManifest,servers}') > 0 and (
      definition#>>'{mcpManifest,agentId}' is distinct from routed_agent->>'agentId'
      or definition#>>'{agent,provider}' is distinct from routing#>>'{configuration,harness}'
    )) then
    raise exception 'The pinned routing execution identity is unavailable.' using errcode = '42501';
  end if;

  if scope = 'stage' and jsonb_typeof(definition->'stages') = 'array' then
    -- Same id normalisation as internal.factory_definition_stage_agent().
    definition := jsonb_set(definition, '{stages}', (
      select coalesce(jsonb_agg(case
          when jsonb_typeof(stage.value) = 'object'
            and lower(translate(stage.value ->> 'id', '{}-', '')) = replace(stage_id::text, '-', '')
          then stage.value - 'agent' else stage.value end order by stage.ordinality), '[]'::jsonb)
      from jsonb_array_elements(definition->'stages') with ordinality stage(value, ordinality)));
  end if;

  -- Workflow, review, grants, tools, and operational limits still belong to the
  -- admitted policy revision. Only the qualified execution identities change.
  return definition || jsonb_build_object(
    'agent', definition->'agent' || jsonb_build_object('provider', routing#>>'{configuration,harness}',
      'model', routing->>'modelName', 'effort', routing->'effort'),
    'sandboxProvider', routing->>'sandboxProvider', 'implementationAgent', routed_agent
  );
end;
$$;

revoke all on function internal.pinned_session_execution_definition(public.sessions, uuid) from public, anon, authenticated;
grant execute on function internal.pinned_session_execution_definition(public.sessions, uuid) to service_role;

-- The one-argument form (also used by internal.pinned_job_recovery_settings)
-- is the session's current stage.
create or replace function internal.pinned_session_execution_definition(p_session public.sessions)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select internal.pinned_session_execution_definition(p_session, null::uuid)
$$;

-- {source, provider, model, effort[, workerRuntime]} a stage executes on:
-- source 'routing' (routed execution, with its worker runtime), 'stage' (the
-- stage's runtime override) or 'definition' (definition.agent). Null for a
-- session that does not execute a pinned definition.
create function internal.session_stage_runtime(p_session public.sessions, p_stage_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  stage_id uuid := coalesce(p_stage_id, p_session.current_stage_id);
  definition jsonb;
  routing jsonb;
  scope text;
  agent jsonb;
begin
  definition := internal.pinned_session_execution_definition(p_session, stage_id);
  if definition is null then return null; end if;
  if p_session.execution_purpose = 'production' and definition ? 'modelRouting' then
    select admission.routing_scope into scope
    from public.session_factory_admission_inputs admission
    where (admission.workspace_id, admission.factory_id, admission.session_id) =
      (p_session.workspace_id, p_session.factory_id, p_session.id);
    routing := case when scope = 'stage'
      then internal.effective_factory_routing_execution(p_session.workspace_id, p_session.factory_id, p_session.id, stage_id)
      else internal.effective_factory_routing_execution(p_session.workspace_id, p_session.factory_id, p_session.id) end;
  end if;
  if routing is not null then
    -- The routed overlay has already replaced definition.agent.
    return jsonb_build_object('source', 'routing',
      'provider', definition #> '{agent,provider}', 'model', definition #> '{agent,model}',
      'effort', coalesce(definition #> '{agent,effort}', 'null'::jsonb),
      'workerRuntime', routing #> '{configuration,workerRuntime}');
  end if;
  agent := internal.factory_definition_stage_agent(definition, stage_id);
  return jsonb_build_object('source', case when exists (
      select 1 from jsonb_array_elements(case when jsonb_typeof(definition -> 'stages') = 'array'
        then definition -> 'stages' else '[]'::jsonb end) stage(value)
      where jsonb_typeof(stage.value) = 'object'
        and lower(translate(stage.value ->> 'id', '{}-', '')) = replace(stage_id::text, '-', '')
        and jsonb_typeof(stage.value -> 'agent') = 'object')
    then 'stage' else 'definition' end) || agent;
end;
$$;

revoke all on function internal.session_stage_runtime(public.sessions, uuid) from public, anon, authenticated;
grant execute on function internal.session_stage_runtime(public.sessions, uuid) to service_role;
