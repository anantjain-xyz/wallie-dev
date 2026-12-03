-- Per-stage runtime overrides, database layer.
--
-- A compiled serial definition may give a stage its own `agent`
-- `{provider, model, effort}`. When present it replaces the definition-level
-- provider, model and effort for that stage; otherwise the stage uses
-- `definition.agent`. Retries, timeouts, concurrency and maxTurns stay
-- definition-level. Every path that stamps or compares a non-routed pinned
-- run against the definition agent now uses the stage's effective agent, and
-- publish/activation/admission authority covers every distinct runtime the
-- definition declares. Definitions without a stage override behave exactly as
-- before: their only runtime is `definition.agent`.
--
-- First-cut restrictions, also enforced by the TypeScript compiler:
--  * service credential bindings, execution grants and remote MCP tools keep
--    one harness (and one OpenCode provider id for a credential binding);
--  * model routing cannot be combined with a stage override;
--  * a definition with a stage override is not a benchmark comparison
--    candidate, because a trial replays one stage on the definition agent.

create or replace function internal.factory_definition_stage_agent(p_definition jsonb, p_stage_id uuid)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('provider', stage.value #> '{agent,provider}',
        'model', stage.value #> '{agent,model}',
        'effort', coalesce(stage.value #> '{agent,effort}', 'null'::jsonb))
      from jsonb_array_elements(case when jsonb_typeof(p_definition -> 'stages') = 'array'
        then p_definition -> 'stages' else '[]'::jsonb end) stage(value)
      -- Compared without case, braces, or hyphens: every spelling the uuid
      -- type accepts matches, and a malformed id never raises a cast error.
      where jsonb_typeof(stage.value) = 'object'
        and lower(translate(stage.value ->> 'id', '{}-', '')) = replace(p_stage_id::text, '-', '')
        and jsonb_typeof(stage.value -> 'agent') = 'object'
      limit 1),
    jsonb_build_object('provider', p_definition #> '{agent,provider}',
      'model', p_definition #> '{agent,model}',
      'effort', coalesce(p_definition #> '{agent,effort}', 'null'::jsonb))
  );
$$;

comment on function internal.factory_definition_stage_agent(jsonb, uuid) is
  'Effective {provider, model, effort} of a compiled definition stage: its override, else definition.agent.';

-- Distinct (provider, model) pairs a definition can execute: the definition
-- agent (still used by factory-default child, validation and review work)
-- plus every stage override. Ordered for a stable lock order.
create or replace function internal.factory_definition_runtimes(p_definition jsonb)
returns table(provider text, model text)
language sql
immutable
set search_path = ''
as $$
  select distinct runtime.provider, runtime.model
  from (
    select p_definition #>> '{agent,provider}', p_definition #>> '{agent,model}'
    union all
    select stage.value #>> '{agent,provider}', stage.value #>> '{agent,model}'
    from jsonb_array_elements(case when jsonb_typeof(p_definition -> 'stages') = 'array'
      then p_definition -> 'stages' else '[]'::jsonb end) stage(value)
    where jsonb_typeof(stage.value) = 'object' and jsonb_typeof(stage.value -> 'agent') = 'object'
  ) runtime(provider, model)
  order by runtime.provider, runtime.model;
$$;

create or replace function internal.factory_definition_has_stage_agent_override(p_definition jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1 from jsonb_array_elements(case when jsonb_typeof(p_definition -> 'stages') = 'array'
      then p_definition -> 'stages' else '[]'::jsonb end) stage(value)
    where jsonb_typeof(stage.value) = 'object' and stage.value ? 'agent'
  );
$$;

create or replace function internal.assert_factory_definition_stage_agents(p_definition jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  stage jsonb;
  override jsonb;
  single_harness boolean;
begin
  if jsonb_typeof(p_definition -> 'stages') is distinct from 'array' then return; end if;
  single_harness := p_definition ? 'credentialBindingId' or p_definition ? 'executionGrant'
    or jsonb_array_length(case when jsonb_typeof(p_definition #> '{mcpManifest,servers}') = 'array'
      then p_definition #> '{mcpManifest,servers}' else '[]'::jsonb end) > 0;
  for stage in select value from jsonb_array_elements(p_definition -> 'stages') loop
    if jsonb_typeof(stage) is distinct from 'object' or not (stage ? 'agent') then continue; end if;
    override := stage -> 'agent';
    if jsonb_typeof(override) is distinct from 'object'
      or override - array['provider', 'model', 'effort'] <> '{}'::jsonb
      or jsonb_typeof(override -> 'provider') is distinct from 'string'
      or nullif(btrim(override ->> 'provider'), '') is null
      or override ->> 'provider' <> btrim(override ->> 'provider')
      or jsonb_typeof(override -> 'model') is distinct from 'string'
      or nullif(btrim(override ->> 'model'), '') is null
      or override ->> 'model' <> btrim(override ->> 'model')
      or coalesce(jsonb_typeof(override -> 'effort'), 'null') not in ('string', 'null') then
      raise exception 'A stage runtime override is invalid.' using errcode = 'PT422';
    end if;
    if p_definition ? 'modelRouting' then
      raise exception 'Model routing cannot be combined with a stage runtime override.' using errcode = 'PT422';
    end if;
    if single_harness and override ->> 'provider' is distinct from p_definition #>> '{agent,provider}' then
      raise exception 'A stage runtime override must keep the factory harness when the definition uses a service credential, an execution grant, or remote tools.'
        using errcode = 'PT422';
    end if;
    if p_definition ? 'credentialBindingId' and override ->> 'provider' = 'opencode'
      and internal.open_code_model_provider(override ->> 'model')
        is distinct from internal.open_code_model_provider(p_definition #>> '{agent,model}') then
      raise exception 'A stage runtime override must keep the OpenCode provider of the service credential.'
        using errcode = 'PT422';
    end if;
  end loop;
end;
$$;

revoke all on function internal.factory_definition_stage_agent(jsonb, uuid) from public, anon, authenticated;
revoke all on function internal.factory_definition_runtimes(jsonb) from public, anon, authenticated;
revoke all on function internal.factory_definition_has_stage_agent_override(jsonb) from public, anon, authenticated;
revoke all on function internal.assert_factory_definition_stage_agents(jsonb) from public, anon, authenticated;
-- Invoker-rights queue producers call these as service_role.
grant execute on function internal.factory_definition_stage_agent(jsonb, uuid) to service_role;
grant execute on function internal.factory_definition_runtimes(jsonb) to service_role;
grant execute on function internal.factory_definition_has_stage_agent_override(jsonb) to service_role;
grant execute on function internal.assert_factory_definition_stage_agents(jsonb) to service_role;

CREATE OR REPLACE FUNCTION internal.assert_factory_authority(p_workspace_id uuid, p_actor_user_id uuid, p_definition jsonb, p_definition_digest text, p_enabled_sandbox_providers text[], p_required_probes text[], p_settings_metadata jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_pipeline_id uuid := (p_definition ->> 'pipelineId')::uuid;
  v_repository_id uuid := (p_definition ->> 'repositoryId')::uuid;
  v_execution_revision_id uuid := (p_definition ->> 'executionPolicyRevisionId')::uuid;
  v_delivery_revision_id uuid := (p_definition ->> 'deliveryPolicyRevisionId')::uuid;
  v_agent_provider text := p_definition #>> '{agent,provider}';
  v_agent_model text := p_definition #>> '{agent,model}';
  v_sandbox_provider text := p_definition ->> 'sandboxProvider';
  v_pipeline_available boolean;
  v_factory_id uuid;
  v_named_approvers uuid[];
  v_eligible_approvers integer;
  v_installation_id uuid;
  v_connection_revision uuid;
  v_capability public.sandbox_capability_checks;
  v_runtime record;
begin
  -- Pipeline rewrites and member removal lock pipelines before membership.
  select p.factory_id into v_factory_id from public.pipelines p
    where p.id = v_pipeline_id and p.workspace_id = p_workspace_id for share;
  v_pipeline_available := found;
  perform 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.user_id = p_actor_user_id
      and m.kind = 'human' and m.is_active and m.role in ('owner', 'admin')
    for share;
  if not found then
    raise exception 'Active workspace manager required.' using errcode = '42501';
  end if;
  if not v_pipeline_available then
    raise exception 'The definition pipeline is unavailable.' using errcode = 'PT422';
  end if;

  select array_agg(distinct member_id.value::uuid) into v_named_approvers
    from jsonb_array_elements(p_definition -> 'stages') stage
    cross join lateral jsonb_array_elements_text(stage.value -> 'approverMemberIds') member_id;
  perform m.id from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.id = any(v_named_approvers)
      and m.kind = 'human' and m.is_active
    order by m.id for share;
  get diagnostics v_eligible_approvers = row_count;
  if v_eligible_approvers <> coalesce(cardinality(v_named_approvers), 0) then
    raise exception 'A definition approver is no longer eligible.' using errcode = 'PT422';
  end if;

  if v_execution_revision_id is not null and not exists (
    select 1 from public.execution_policy_revisions r
      where r.id = v_execution_revision_id and r.workspace_id = p_workspace_id
  ) and not (
    (p_settings_metadata #>> '{executionPolicy,id}')::uuid is not distinct from v_execution_revision_id
    and internal.valid_execution_requirements(p_settings_metadata #> '{executionPolicy,requirements}') is true
    and not exists (select 1 from public.execution_policy_revisions r where r.id = v_execution_revision_id)
  ) then
    raise exception 'The execution policy revision is unavailable.' using errcode = 'PT422';
  end if;
  if v_delivery_revision_id is not null and not exists (
    select 1 from public.delivery_policy_revisions r
      where r.id = v_delivery_revision_id and r.workspace_id = p_workspace_id
        and r.pipeline_id = v_pipeline_id
  ) and not (
    (p_settings_metadata #>> '{deliveryPolicy,id}')::uuid is not distinct from v_delivery_revision_id
    and internal.valid_delivery_requirements(p_settings_metadata #> '{deliveryPolicy,requirements}') is true
    and not exists (select 1 from public.delivery_policy_revisions r where r.id = v_delivery_revision_id)
  ) then
    raise exception 'The delivery policy revision is unavailable for this pipeline.' using errcode = 'PT422';
  end if;

  -- A GitHub disconnect can cascade to sessions locked by workers waiting for
  -- the workspace fence. Retry if that write already owns either GitHub row.
  begin
    select i.id into v_installation_id from public.github_installations i
      where i.workspace_id = p_workspace_id and not i.suspended for share nowait;
    perform 1 from public.github_repositories r
      where r.id = v_repository_id and r.workspace_id = p_workspace_id
        and r.github_installation_id = v_installation_id and not r.is_archived
      for share nowait;
    if not found then
      raise exception 'The definition repository is unavailable.' using errcode = 'PT422';
    end if;
  exception when lock_not_available then
    raise exception 'Repository access is changing. Reload the factory before retrying.' using errcode = 'PT409';
  end;

  if v_sandbox_provider not in ('vercel', 'e2b', 'daytona')
    or (v_sandbox_provider = any(p_enabled_sandbox_providers)) is distinct from true then
    raise exception 'The sandbox provider is disabled for this deployment.' using errcode = 'PT422';
  end if;
  if exists (
    select 1 from public.workspace_sandbox_connection_mutations m
      where m.workspace_id = p_workspace_id and m.provider = v_sandbox_provider
        and m.expires_at > clock_timestamp()
  ) then
    raise exception 'The sandbox connection is being updated.' using errcode = 'PT422';
  end if;

  -- Connection updates already take the workspace lock. A separate connection
  -- row lock here would reverse their row/workspace lock order.
  v_connection_revision := internal.factory_connected_sandbox_revision(p_workspace_id, v_sandbox_provider);
  if v_connection_revision is null then
    raise exception 'The sandbox credential is unavailable.' using errcode = 'PT422';
  end if;

  perform internal.assert_factory_definition_stage_agents(p_definition);
  -- Every distinct runtime the definition declares needs its own current
  -- probe. A probe for another declared runtime never shadows this one; any
  -- other newer probe of this candidate still does, exactly as before.
  for v_runtime in select runtime.provider, runtime.model
      from internal.factory_definition_runtimes(p_definition) runtime loop
    -- Prefer this immutable candidate's probe. Live receipts remain useful
    -- when their selected runtime already matches and no candidate was checked.
    select c.* into v_capability from public.sandbox_capability_checks c
      where c.workspace_id = p_workspace_id and c.github_repository_id = v_repository_id
        and c.factory_definition_digest = p_definition_digest
        and not exists (
          select 1 from internal.factory_definition_runtimes(p_definition) other
          where (other.provider, other.model) is not distinct from (c.agent_provider, c.agent_model)
            and (other.provider, other.model) is distinct from (v_runtime.provider, v_runtime.model)
        )
      order by c.checked_at desc, c.id desc limit 1 for share;
    if not found then
      select c.* into v_capability from public.sandbox_capability_checks c
        where c.workspace_id = p_workspace_id and c.github_repository_id = v_repository_id
          and c.factory_definition_digest is null
        order by c.checked_at desc, c.id desc limit 1 for share;
    end if;
    if not found or v_capability.status is distinct from 'success'
      or v_capability.sandbox_provider is distinct from v_sandbox_provider
      or v_capability.sandbox_connection_revision is distinct from v_connection_revision
      or v_capability.agent_provider is distinct from v_runtime.provider
      or v_capability.agent_model is distinct from v_runtime.model
      or coalesce(cardinality(p_required_probes), 0) = 0
      -- A plain entry (`git`) is required on every declared runtime's receipt.
      -- A scoped entry (`codex:codexExternalSandbox`) is required only on the
      -- receipts of runtimes with that agent provider. A malformed scoped entry
      -- (empty provider or probe, or more than one colon) fails closed.
      or exists (
        select 1 from unnest(p_required_probes) required(probe)
          where case
            when required.probe is null or strpos(required.probe, ':') = 0 then
              v_capability.capabilities #> array[required.probe, 'ok'] is distinct from 'true'::jsonb
            when required.probe !~ '^[^:]+:[^:]+$' then true
            when split_part(required.probe, ':', 1) is distinct from v_runtime.provider then false
            else v_capability.capabilities #> array[split_part(required.probe, ':', 2), 'ok']
              is distinct from 'true'::jsonb
          end
      ) then
      raise exception 'A current capability check is required for this repository, sandbox, and agent.' using errcode = 'PT422';
    end if;
  end loop;

  if p_definition ? 'executionGrant' then
    begin
      perform internal.resolve_definition_execution_grant(p_workspace_id, v_factory_id, p_definition,
        v_repository_id, v_execution_revision_id);
    exception when insufficient_privilege then
      raise exception 'The selected factory execution grant is unavailable.' using errcode = 'PT422';
    end;
  else
    for v_runtime in select runtime.provider, runtime.model
        from internal.factory_definition_runtimes(p_definition) runtime loop
      perform internal.assert_current_factory_agent_credential(p_actor_user_id, v_runtime.provider, v_runtime.model);
    end loop;
  end if;
  if p_settings_metadata ? 'newStageIds' then
    perform internal.assert_factory_smoke_stage_reservations(
      p_workspace_id, v_pipeline_id, p_definition, p_settings_metadata->'newStageIds');
  else
    perform internal.read_factory_definition_stage_ids(p_workspace_id, v_pipeline_id, p_definition);
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.start_factory_definition_capability_check(target_workspace_id uuid, target_github_repository_id uuid, target_actor_user_id uuid, target_sandbox_provider text, target_agent_provider text, target_agent_model text, target_definition_digest text)
 RETURNS sandbox_capability_checks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result public.sandbox_capability_checks;
  connection_revision uuid;
  repository_factory_id uuid;
  definition jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text, 0));
  perform internal.assert_workspace_accepts_work(target_workspace_id);
  perform 1 from public.workspace_members m where m.workspace_id = target_workspace_id
    and m.user_id = target_actor_user_id and m.kind = 'human' and m.is_active and m.role in ('owner', 'admin') for share;
  if not found then
    raise exception 'Active workspace manager required.' using errcode = '42501';
  end if;
  select r.factory_id into repository_factory_id
  from public.github_repositories r join public.github_installations i
    on (i.id, i.workspace_id) = (r.github_installation_id, r.workspace_id)
  where (r.id, r.workspace_id) = (target_github_repository_id, target_workspace_id)
    and not r.is_archived and not i.suspended;
  if not found then
    raise exception 'The definition repository is unavailable.' using errcode = 'PT422';
  end if;
  select saved.definition into definition from (
    select d.factory_id, d.definition_json::jsonb as definition from public.factory_definition_drafts d
    where (d.workspace_id, d.canonical_digest) = (target_workspace_id, target_definition_digest)
    union all
    select r.factory_id, r.definition_json::jsonb from public.factory_definition_revisions r
    where (r.workspace_id, r.canonical_digest) = (target_workspace_id, target_definition_digest)
  ) saved join public.factories f on (f.workspace_id, f.id) = (target_workspace_id, saved.factory_id)
  where f.id = repository_factory_id and f.status = 'active'
    and saved.definition->>'sandboxProvider' = target_sandbox_provider
    and exists (select 1 from internal.factory_definition_runtimes(saved.definition) runtime
      where (runtime.provider, runtime.model) = (target_agent_provider, target_agent_model))
    and internal.factory_allows_writable_repository(saved.definition, target_github_repository_id)
  limit 1 for share of f;
  if not found then
    raise exception 'The selected factory definition is unavailable for this check.' using errcode = 'P0002';
  end if;
  if definition ? 'executionGrant' then
    begin
      perform internal.resolve_definition_execution_grant(target_workspace_id, repository_factory_id, definition,
        target_github_repository_id, (definition->>'executionPolicyRevisionId')::uuid);
    exception when insufficient_privilege then
      raise exception 'The selected factory execution grant is unavailable.' using errcode = 'PT422';
    end;
  end if;
  if exists (
    select 1 from public.workspace_sandbox_connection_mutations m
      where m.workspace_id = target_workspace_id and m.provider = target_sandbox_provider
        and m.expires_at > clock_timestamp()
  ) then
    raise exception 'The sandbox connection is being updated.' using errcode = 'PT409';
  end if;
  connection_revision := internal.factory_connected_sandbox_revision(target_workspace_id, target_sandbox_provider);
  if connection_revision is null then
    raise exception 'The sandbox credential is unavailable.' using errcode = 'PT422';
  end if;
  insert into public.sandbox_capability_checks(
    workspace_id, github_repository_id, status, sandbox_provider, agent_provider, agent_model,
    sandbox_connection_revision, factory_definition_digest
  ) values (target_workspace_id, target_github_repository_id, 'running', target_sandbox_provider,
    target_agent_provider, target_agent_model, connection_revision, target_definition_digest)
  returning * into result;
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.create_attributed_session_from_profile(target_workspace_id uuid, creator_member_id uuid, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_linear_issue_id text, session_linear_issue_url text, session_github_repository_id uuid, selected_pipeline_id uuid, selected_stage_ids uuid[], p_actor internal.session_mutation_actor, p_expected_agent_id uuid, p_expected_definition_digest text, p_frozen_definition_revision_id uuid)
 RETURNS TABLE(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  allocated_number integer;
  created_job_id uuid;
  created_run_id uuid;
  created_session_id uuid;
  first_stage_slug text;
  first_stage_name text;
  pinned_pipeline_id uuid;
  resolved_stage_ids uuid[];
  admitted_factory_id uuid;
  admitted_activation_number bigint;
  admitted_revision_id uuid;
  admitted_definition_digest text;
  admitted_definition jsonb;
  repository_id uuid;
  model_provider text;
  model_name text;
  creator_user_id uuid;
  admitted_execution_policy_revision_id uuid;
  admitted_delivery_policy_revision_id uuid;
  effective_execution_policy_revision_id uuid;
  approved public.factory_execution_grants;
  machine boolean := p_actor.service_principal_id is not null;
begin
  if nullif(btrim(session_title), '') is null then
    raise exception 'Session title must not be blank' using errcode = '23514';
  end if;

  if nullif(btrim(session_prompt_md), '') is null then
    raise exception 'Session prompt must not be blank' using errcode = '23514';
  end if;

  -- Take the workspace admission fence before the pipeline lock. Publication
  -- takes the same workspace row for no-key-update, so a racing create uses
  -- exactly one complete activation and never waits in pipeline/workspace order.
  perform internal.assert_workspace_accepts_work(target_workspace_id);
  if p_actor.factory_id is not null then
    if p_actor.workspace_id is distinct from target_workspace_id then
      raise exception 'Session creation authority is unavailable.' using errcode = '42501';
    end if;
    perform internal.assert_factory_accepts_work(target_workspace_id, p_actor.factory_id);
  end if;
  if machine then
    if creator_member_id is not null then
      raise exception 'Session creation authority is unavailable.' using errcode = '42501';
    end if;
    if p_frozen_definition_revision_id is null then
      -- Ordinary machine creation must still hold its transaction-scoped permit.
      perform internal.assert_session_mutation_actor(p_actor, 'create');
    end if;
  end if;
  if p_frozen_definition_revision_id is not null and (
    not machine or p_actor.factory_id is null or p_actor.admission_id is not null or p_expected_definition_digest is null
  ) then
    raise exception 'Frozen profile admission authority is unavailable.' using errcode = '42501';
  end if;
  select a.factory_id, a.activation_number, a.revision_id, r.canonical_digest, r.definition_json::jsonb
  into admitted_factory_id, admitted_activation_number, admitted_revision_id, admitted_definition_digest, admitted_definition
  from public.factories f
  join public.factory_definition_activations a on (a.workspace_id, a.factory_id) = (f.workspace_id, f.id)
  join public.factory_definition_revisions r on (r.workspace_id, r.factory_id, r.id) = (a.workspace_id, a.factory_id, a.revision_id)
  where f.workspace_id = target_workspace_id
    and case when p_actor.factory_id is null then f.is_default else f.id = p_actor.factory_id end
    and (p_frozen_definition_revision_id is null or a.revision_id = p_frozen_definition_revision_id)
  -- A revision can be activated again by rollback. Its first activation is a
  -- stable provenance for frozen admission; ordinary creation uses the latest.
  order by case when p_frozen_definition_revision_id is null then a.activation_number end desc, a.activation_number
  limit 1;

  if p_expected_definition_digest is not null and admitted_definition_digest is distinct from p_expected_definition_digest then
    raise exception 'The active factory definition changed.' using errcode = 'P0003';
  end if;
  if machine or p_expected_agent_id is not null then
    if admitted_revision_id is null or p_expected_agent_id is null
      or admitted_definition#>>'{implementationAgent,agentId}' is distinct from p_expected_agent_id::text
      or not (admitted_definition ? 'executionGrant' and admitted_definition ? 'credentialBindingId')
      or (admitted_definition->>'repositoryId')::uuid is distinct from session_github_repository_id
      or p_actor.writer_repository_id is distinct from session_github_repository_id then
      raise exception 'The requested writer and named agent must match an active service-backed factory definition.' using errcode = 'PT422';
    end if;
    approved := internal.resolve_definition_execution_grant(target_workspace_id, admitted_factory_id,
      admitted_definition, session_github_repository_id, (admitted_definition->>'executionPolicyRevisionId')::uuid);
    if (approved.id, approved.version) is distinct from (p_actor.grant_id, p_actor.grant_version)
      or (machine and approved.service_principal_id is distinct from p_actor.service_principal_id) then
      raise exception 'The requested factory execution grant is unavailable.' using errcode = '42501';
    end if;
    perform internal.lock_definition_credential_binding(target_workspace_id, admitted_factory_id, admitted_definition,
      approved.id, approved.service_principal_id);
  end if;

  if admitted_revision_id is null then
    if nullif(btrim(agent_model_provider), '') is null
       or nullif(btrim(agent_model_name), '') is null then
      raise exception 'Agent provider and model must not be blank' using errcode = '23514';
    end if;

    if session_github_repository_id is not null
       and not exists (
         select 1
         from public.github_repositories repository
         where repository.id = session_github_repository_id
           and repository.workspace_id = target_workspace_id
           and repository.is_archived = false
       ) then
      raise exception 'Repository is not available for workspace %', target_workspace_id
        using errcode = '42501';
    end if;

    -- Legacy admission still selects from the live Settings pipeline.
    if selected_pipeline_id is null then
      select pipeline.id
      into pinned_pipeline_id
      from public.pipelines pipeline
      where pipeline.workspace_id = target_workspace_id
        and pipeline.is_default = true
      for update;
    else
      select pipeline.id
      into pinned_pipeline_id
      from public.pipelines pipeline
      where pipeline.id = selected_pipeline_id
        and pipeline.workspace_id = target_workspace_id
      for update;
    end if;

    if pinned_pipeline_id is null then
      raise exception 'Workspace has no selected or default pipeline configured'
        using errcode = 'P0002';
    end if;

    if selected_stage_ids is null then
      select array_agg(stage.id order by stage.position)
      into resolved_stage_ids
      from public.pipeline_stages stage
      where stage.pipeline_id = pinned_pipeline_id
        and stage.workspace_id = target_workspace_id
        and stage.archived_at is null;
    else
      if cardinality(selected_stage_ids) = 0 then
        raise exception 'Select at least one pipeline stage'
          using errcode = '22023';
      end if;

      if array_position(selected_stage_ids, null) is not null
         or cardinality(selected_stage_ids) <> (
           select count(distinct stage_id)
           from unnest(selected_stage_ids) as selected(stage_id)
         ) then
        raise exception 'Selected pipeline stages must be unique and non-null'
          using errcode = '22023';
      end if;

      select array_agg(stage.id order by stage.position)
      into resolved_stage_ids
      from public.pipeline_stages stage
      where stage.pipeline_id = pinned_pipeline_id
        and stage.workspace_id = target_workspace_id
        and stage.archived_at is null
        and stage.id = any(selected_stage_ids);

      if coalesce(cardinality(resolved_stage_ids), 0) <> cardinality(selected_stage_ids) then
        raise exception 'Selected pipeline stages changed or do not belong to this pipeline'
          using errcode = 'P0003';
      end if;
    end if;

    if coalesce(cardinality(resolved_stage_ids), 0) = 0 then
      raise exception 'Selected pipeline has no stages configured'
        using errcode = 'P0002';
    end if;
    select stage.slug, stage.name into first_stage_slug, first_stage_name
    from public.pipeline_stages stage where stage.id = resolved_stage_ids[1];
    repository_id := session_github_repository_id;
    model_provider := btrim(agent_model_provider);
    model_name := btrim(agent_model_name);
  else
    begin
      if p_frozen_definition_revision_id is null then
        select pipeline.id into pinned_pipeline_id from public.pipelines pipeline
        where pipeline.id = (admitted_definition->>'pipelineId')::uuid
          and pipeline.workspace_id = target_workspace_id for share;
      else
        select pipeline.id into pinned_pipeline_id from public.pipelines pipeline
        where (pipeline.id, pipeline.workspace_id, pipeline.factory_id) =
          ((admitted_definition->>'pipelineId')::uuid, target_workspace_id, admitted_factory_id) for share nowait;
      end if;
      if not found then
        raise exception 'The factory definition pipeline is unavailable.' using errcode = 'P0002';
      end if;
    exception when lock_not_available then
      raise exception 'The delegated factory pipeline is changing. Retry admission.' using errcode = 'PT409';
    end;
    resolved_stage_ids := internal.read_factory_definition_stage_ids(
      target_workspace_id, pinned_pipeline_id, admitted_definition
    );
    first_stage_slug := admitted_definition #>> '{stages,0,slug}';
    first_stage_name := admitted_definition #>> '{stages,0,name}';
    repository_id := coalesce(session_github_repository_id, (admitted_definition ->> 'repositoryId')::uuid);
    perform internal.assert_factory_definition_stage_agents(admitted_definition);
    model_provider := internal.factory_definition_stage_agent(admitted_definition, resolved_stage_ids[1]) ->> 'provider';
    model_name := internal.factory_definition_stage_agent(admitted_definition, resolved_stage_ids[1]) ->> 'model';
    admitted_execution_policy_revision_id := (admitted_definition ->> 'executionPolicyRevisionId')::uuid;
    admitted_delivery_policy_revision_id := (admitted_definition ->> 'deliveryPolicyRevisionId')::uuid;

    -- A create request can confirm the options it displayed. Validate that
    -- ordered selection against the revision that won the admission fence.
    if not internal.factory_allows_writable_repository(admitted_definition, repository_id)
      or (selected_pipeline_id is not null and selected_pipeline_id is distinct from pinned_pipeline_id)
      or (selected_stage_ids is not null and selected_stage_ids is distinct from resolved_stage_ids) then
      raise exception 'The active factory no longer matches the requested session options.' using errcode = 'P0003';
    end if;

    -- GitHub disconnect can hold these rows while waiting on session locks.
    -- Admission retries the request rather than reversing that lock order.
    begin
      perform installation.id from public.github_installations installation
      where installation.workspace_id = target_workspace_id and not installation.suspended
      for share nowait;
      perform 1 from public.github_repositories repository
      join public.github_installations installation
        on (installation.id, installation.workspace_id) = (repository.github_installation_id, repository.workspace_id)
      where repository.id = repository_id and repository.workspace_id = target_workspace_id
        and repository.factory_id = admitted_factory_id and not repository.is_archived and not installation.suspended
      for share of repository nowait;
      if not found then
        raise exception 'The factory definition repository is unavailable.' using errcode = 'P0002';
      end if;
    exception when lock_not_available then
      raise exception 'Repository access is changing. Retry session creation.' using errcode = 'P0002';
    end;
  end if;

  -- Membership removal takes the pipeline lock before changing the member.
  if not machine then
    select member.user_id into creator_user_id from public.workspace_members member
    where member.id = creator_member_id and member.workspace_id = target_workspace_id
      and member.kind = 'human' and member.is_active for share;
    if not found or (p_actor.member_id is not null and p_actor.member_id is distinct from creator_member_id) then
      raise exception 'Creator is not an active human member of workspace %', target_workspace_id
        using errcode = '42501';
    end if;

    -- Reviewed routing authorizes its selected personal credential in the
    -- admission trigger. Shadow and unreviewed admissions retain the base check.
    if admitted_revision_id is not null and not (admitted_definition ? 'executionGrant') and not exists (
      select 1 from public.factory_routing_activations review
      where (review.workspace_id, review.factory_id, review.activation_number, review.revision_id, review.draft_digest) =
        (target_workspace_id, admitted_factory_id, admitted_activation_number, admitted_revision_id, admitted_definition_digest)
    ) then
      perform internal.assert_current_factory_agent_credential(creator_user_id, runtime.provider, runtime.model)
      from internal.factory_definition_runtimes(admitted_definition) runtime;
    end if;
  end if;

  insert into internal.workspace_issue_counters as counters (
    workspace_id,
    last_issue_number
  )
  values (target_workspace_id, 1)
  on conflict (workspace_id)
  do update
    set last_issue_number = counters.last_issue_number + 1,
        updated_at = now()
  returning last_issue_number into allocated_number;

  insert into public.sessions (
    workspace_id,
    factory_id,
    number,
    title,
    prompt_md,
    creator_member_id,
    creator_service_principal_id,
    linear_issue_id,
    linear_issue_url,
    pipeline_id,
    current_stage_id,
    phase_status,
    github_repository_id,
    factory_definition_provenance,
    factory_definition_revision_id,
    execute_pinned_definition,
    pinned_delivery_policy_revision_id,
    execution_policy_revision_id
  )
  values (
    target_workspace_id,
    admitted_factory_id,
    allocated_number,
    btrim(session_title),
    btrim(session_prompt_md),
    creator_member_id,
    p_actor.service_principal_id,
    session_linear_issue_id,
    session_linear_issue_url,
    pinned_pipeline_id,
    resolved_stage_ids[1],
    'in_progress',
    repository_id,
    case when admitted_revision_id is null then 'legacy' else 'pinned' end,
    admitted_revision_id,
    admitted_revision_id is not null,
    admitted_delivery_policy_revision_id,
    admitted_execution_policy_revision_id
  )
  returning id, sessions.execution_policy_revision_id into created_session_id, effective_execution_policy_revision_id;

  if admitted_revision_id is not null then
    insert into public.session_factory_admission_inputs (
      session_id, workspace_id, factory_id, activation_number, definition_revision_id,
      definition_digest, pipeline_id, github_repository_id, selected_stage_ids,
      execution_policy_revision_id, model_provider, model_name, title_sha256, prompt_sha256, original_title, original_prompt_md
    ) values (
      created_session_id, target_workspace_id, admitted_factory_id, admitted_activation_number,
      admitted_revision_id, admitted_definition_digest, pinned_pipeline_id, repository_id,
      resolved_stage_ids, effective_execution_policy_revision_id, model_provider, model_name,
      encode(sha256(convert_to(btrim(session_title), 'UTF8')), 'hex'),
      encode(sha256(convert_to(btrim(session_prompt_md), 'UTF8')), 'hex'),
      btrim(session_title), btrim(session_prompt_md)
    );
  end if;

  insert into public.session_selected_stages (session_id, workspace_id, stage_id)
  select created_session_id, target_workspace_id, stage.id
  from public.pipeline_stages stage
  where stage.id = any(resolved_stage_ids);

  insert into public.agent_jobs (
    workspace_id,
    session_id,
    requested_by_member_id,
    stage_id,
    stage_slug,
    stage_name,
    trigger_type,
    status,
    dedupe_key
  )
  values (
    target_workspace_id,
    created_session_id,
    creator_member_id,
    resolved_stage_ids[1],
    first_stage_slug,
    first_stage_name,
    'assignment',
    'queued',
    'session:' || created_session_id::text || ':active'
  )
  returning id into created_job_id;

  insert into public.agent_runs (
    workspace_id,
    session_id,
    agent_job_id,
    triggered_by_member_id,
    stage_id,
    stage_slug,
    stage_name,
    run_type,
    model_provider,
    model_name,
    status
  )
  values (
    target_workspace_id,
    created_session_id,
    created_job_id,
    creator_member_id,
    resolved_stage_ids[1],
    first_stage_slug,
    first_stage_name,
    case when repository_id is null then 'project' else 'code' end,
    model_provider,
    model_name,
    'queued'
  )
  returning id into created_run_id;

  return query
  select
    created_session_id,
    allocated_number,
    workspace.slug,
    created_job_id,
    created_run_id
  from public.workspaces workspace
  where workspace.id = target_workspace_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_factory_run_credential(p_workspace_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS TABLE(encrypted_value text, binding_id uuid, binding_version bigint, material_revision bigint, service_principal_id uuid, agent_provider text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  control internal.git_continuity_release_control;
  owner public.sessions;
  job public.agent_jobs;
  run public.agent_runs;
  admission public.session_factory_admission_inputs;
  binding public.factory_secret_bindings;
  source public.workspace_secrets;
  receipt public.factory_run_credential_receipts;
  definition jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_attempt_count is null or p_attempt_count <= 0 then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;
  select * into strict control from internal.git_continuity_release_control where singleton for share;
  perform 1 from public.workspaces workspace
    where workspace.id = p_workspace_id and workspace.deletion_requested_at is null for share;
  if not found then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;
  select session.* into owner from public.sessions session
  join public.agent_jobs queued on (queued.workspace_id, queued.session_id) = (session.workspace_id, session.id)
  where queued.id = p_job_id and session.workspace_id = p_workspace_id
  for no key update of session;
  if not found or owner.archived_at is not null or owner.phase_status is distinct from 'in_progress'
    or not owner.execute_pinned_definition then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;

  -- Keep the attempt-start lock order (release, workspace, session, grant, job, run).
  perform internal.recheck_session_execution_grant(owner);
  select * into job from public.agent_jobs queued where queued.id = p_job_id for update;
  if not found or (job.workspace_id, job.session_id) is distinct from (owner.workspace_id, owner.id)
    or job.status not in ('started', 'running') or job.attempt_count is distinct from p_attempt_count
    or job.stage_id is null or job.stage_id is distinct from owner.current_stage_id then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;
  if owner.pipeline_id is not null and (not control.enabled
    or job.git_continuity_release_revision is distinct from control.revision
    or not exists (select 1 from public.session_git_continuity_enrollments enrollment
      where (enrollment.session_id, enrollment.workspace_id) = (owner.id, owner.workspace_id))) then
    raise exception 'Git continuity admission is paused or requires a fresh session.' using errcode = 'P499P';
  end if;
  select * into run from public.agent_runs active where active.id = p_run_id for update;
  if not found or run.status is distinct from 'running'
    or (run.workspace_id, run.session_id, run.agent_job_id, run.attempt_count, run.stage_id)
      is distinct from (owner.workspace_id, owner.id, job.id, p_attempt_count, job.stage_id)
    or not exists (select 1 from public.session_attempt_manifests manifest
      where (manifest.workspace_id, manifest.session_id, manifest.job_id, manifest.run_id, manifest.attempt_count) =
        (owner.workspace_id, owner.id, job.id, run.id, p_attempt_count)
        and manifest.credential_owner_member_id is null) then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;

  select * into admission from public.session_factory_admission_inputs input
  where (input.workspace_id, input.factory_id, input.session_id, input.definition_revision_id) =
    (owner.workspace_id, owner.factory_id, owner.id, owner.factory_definition_revision_id);
  if not found or admission.execution_grant_id is null or admission.credential_owner_service_principal_id is null then
    raise exception 'The service credential authority is unavailable.' using errcode = '42501';
  end if;
  definition := internal.pinned_session_execution_definition(owner);
  binding := internal.lock_definition_credential_binding(
    owner.workspace_id, owner.factory_id, definition, admission.execution_grant_id,
    admission.credential_owner_service_principal_id);
  if (binding.factory_agent_id, binding.agent_provider, binding.agent_provider,
      internal.factory_definition_stage_agent(definition, run.stage_id)->>'model')
    is distinct from (run.agent_id, run.model_provider,
      internal.factory_definition_stage_agent(definition, run.stage_id)->>'provider', run.model_name) then
    raise exception 'The service credential authority is unavailable.' using errcode = '42501';
  end if;
  select * into strict source from public.workspace_secrets material
  where (material.workspace_id, material.id) = (binding.workspace_id, binding.workspace_secret_id);

  select * into receipt from public.factory_run_credential_receipts evidence where evidence.run_id = run.id;
  if found then
    if (receipt.workspace_id, receipt.factory_id, receipt.session_id, receipt.job_id, receipt.attempt_count,
        receipt.binding_id, receipt.binding_version, receipt.material_revision, receipt.service_principal_id, receipt.agent_provider)
      is distinct from
        (owner.workspace_id, owner.factory_id, owner.id, job.id, p_attempt_count, binding.id, binding.version,
          source.material_revision, binding.service_principal_id, binding.agent_provider) then
      raise exception 'The resolved credential changed within this attempt. Start a new attempt.' using errcode = 'PT409';
    end if;
  else
    insert into public.factory_run_credential_receipts(
      run_id, workspace_id, factory_id, session_id, job_id, attempt_count,
      binding_id, binding_version, material_revision, service_principal_id, agent_provider
    ) values (
      run.id, owner.workspace_id, owner.factory_id, owner.id, job.id, p_attempt_count,
      binding.id, binding.version, source.material_revision, binding.service_principal_id, binding.agent_provider
    );
  end if;
  return query select source.encrypted_value, binding.id, binding.version, source.material_revision,
    binding.service_principal_id, binding.agent_provider;
end;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_factory_run_mcp_credentials(p_workspace_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS TABLE(tool_revision_id uuid, binding_id uuid, material_revision bigint, encrypted_value text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  control internal.git_continuity_release_control;
  owner public.sessions;
  job public.agent_jobs;
  run public.agent_runs;
  admission public.session_factory_admission_inputs;
  attempt public.session_attempt_manifests;
  definition jsonb;
  mcp_manifest jsonb;
  server_entry jsonb;
  revision_id uuid;
  secret_binding_id uuid;
  material public.workspace_secrets;
  prior internal.factory_run_mcp_material_pins;
  unavailable constant text := 'The worker does not own a current scoped MCP attempt.';
begin
  perform internal.assert_checkpoint_publication_service();
  if p_attempt_count is null or p_attempt_count <= 0 then
    raise exception '%', unavailable using errcode = '42501';
  end if;

  -- Match attempt-start and provider credential release lock order.
  select * into strict control from internal.git_continuity_release_control where singleton for share;
  perform 1 from public.workspaces workspace
    where workspace.id = p_workspace_id and workspace.deletion_requested_at is null for share;
  if not found then raise exception '%', unavailable using errcode = '42501'; end if;

  select session.* into owner from public.sessions session
  join public.agent_jobs queued on (queued.workspace_id, queued.session_id) = (session.workspace_id, session.id)
  where queued.id = p_job_id and session.workspace_id = p_workspace_id
  for no key update of session;
  if not found or owner.archived_at is not null or owner.phase_status is distinct from 'in_progress'
    or not owner.execute_pinned_definition then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  -- Rechecks the grant, factory, invoker, tool revisions and scoped secret
  -- bindings. The factory and exact source row locks survive to RPC commit.
  perform internal.recheck_session_execution_grant(owner);

  select * into job from public.agent_jobs queued where queued.id = p_job_id for update;
  if not found or (job.workspace_id, job.session_id) is distinct from (owner.workspace_id, owner.id)
    or job.status not in ('started', 'running') or job.attempt_count is distinct from p_attempt_count
    or job.stage_id is null or job.stage_id is distinct from owner.current_stage_id then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  if owner.pipeline_id is not null and (not control.enabled
    or job.git_continuity_release_revision is distinct from control.revision
    or not exists (select 1 from public.session_git_continuity_enrollments enrollment
      where (enrollment.session_id, enrollment.workspace_id) = (owner.id, owner.workspace_id))) then
    raise exception 'Git continuity admission is paused or requires a fresh session.' using errcode = 'P499P';
  end if;
  select * into run from public.agent_runs active where active.id = p_run_id for update;
  if not found or run.status is distinct from 'running'
    or run.model_provider not in ('codex', 'claude-code', 'opencode')
    or (run.workspace_id, run.session_id, run.agent_job_id, run.attempt_count, run.stage_id)
      is distinct from (owner.workspace_id, owner.id, job.id, p_attempt_count, job.stage_id) then
    raise exception '%', unavailable using errcode = '42501';
  end if;

  select * into admission from public.session_factory_admission_inputs input
  where (input.workspace_id, input.factory_id, input.session_id, input.definition_revision_id) =
    (owner.workspace_id, owner.factory_id, owner.id, owner.factory_definition_revision_id);
  if not found or admission.execution_grant_id is null or admission.credential_owner_service_principal_id is null then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  select * into attempt from public.session_attempt_manifests evidence where evidence.run_id = run.id;
  if not found or attempt.definition_provenance is distinct from 'pinned'
    or attempt.credential_owner_member_id is not null
    or (attempt.workspace_id, attempt.session_id, attempt.job_id, attempt.stage_id, attempt.attempt_count,
        attempt.definition_revision_id, attempt.definition_digest, attempt.model_provider, attempt.model_name)
      is distinct from (owner.workspace_id, owner.id, job.id, job.stage_id, p_attempt_count,
        admission.definition_revision_id, admission.definition_digest, run.model_provider, run.model_name) then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  select revision.definition_json::jsonb into definition from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (owner.workspace_id, owner.factory_id, attempt.definition_revision_id, attempt.definition_digest);
  mcp_manifest := definition->'mcpManifest';
  if mcp_manifest is null or to_jsonb(attempt.definition_tool_ids) is distinct from definition->'toolIds'
    or (mcp_manifest->>'agentId', internal.factory_definition_stage_agent(definition, run.stage_id)->>'provider',
        internal.factory_definition_stage_agent(definition, run.stage_id)->>'model')
      is distinct from (run.agent_id::text, run.model_provider, run.model_name) then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  -- The CLI credential is read first. Recheck its current binding before the
  -- last credential RPC authorizes launch, including for public MCP servers.
  perform internal.lock_definition_credential_binding(owner.workspace_id, owner.factory_id, definition,
    admission.execution_grant_id, admission.credential_owner_service_principal_id);

  for server_entry in select value from jsonb_array_elements(mcp_manifest->'servers') with ordinality as server(value, position)
      where value#>>'{auth,kind}' = 'bearer' order by position loop
    revision_id := (server_entry->>'toolRevisionId')::uuid;
    secret_binding_id := (server_entry#>>'{auth,secretBindingId}')::uuid;
    select source.* into material from public.factory_mcp_secret_bindings binding
    join public.workspace_secrets source on (source.workspace_id, source.id) = (binding.workspace_id, binding.workspace_secret_id)
    where (binding.workspace_id, binding.factory_id, binding.id, binding.execution_grant_id,
        binding.service_principal_id, binding.factory_agent_id, binding.tool_revision_id) =
      (owner.workspace_id, owner.factory_id, secret_binding_id, admission.execution_grant_id,
        admission.credential_owner_service_principal_id, run.agent_id, revision_id)
      and binding.revoked_at is null;
    if not found then raise exception '%', unavailable using errcode = '42501'; end if;

    select pin.* into prior from internal.factory_run_mcp_material_pins pin
      where pin.run_id = run.id and pin.tool_revision_id = revision_id;
    if found then
      if (prior.workspace_id, prior.session_id, prior.binding_id, prior.material_revision) is distinct from
        (owner.workspace_id, owner.id, secret_binding_id, material.material_revision) then
        raise exception 'The resolved MCP credential changed within this attempt. Start a new attempt.' using errcode = 'PT409';
      end if;
    else
      insert into internal.factory_run_mcp_material_pins(
        run_id, workspace_id, session_id, tool_revision_id, binding_id, material_revision
      ) values (run.id, owner.workspace_id, owner.id, revision_id, secret_binding_id, material.material_revision);
    end if;
    tool_revision_id := revision_id;
    binding_id := secret_binding_id;
    material_revision := material.material_revision;
    encrypted_value := material.encrypted_value;
    return next;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.approve_session_stage_before_execution_budget(target_session_id uuid, expected_workspace_id uuid, expected_stage_id uuid, expected_artifact_id uuid, expected_version integer, approver_member_id uuid, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_expected_review_revision bigint DEFAULT NULL::bigint)
 RETURNS TABLE(id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text, phase_status pipeline_phase_status, workspace_id uuid, linear_issue_url text, archived_at timestamp with time zone, current_artifact_version integer, rejection_count integer, job_id uuid, run_id uuid, job_created boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  reviewed_session public.sessions%rowtype;
  reviewed_stage public.pipeline_stages%rowtype;
  reviewer public.workspace_members%rowtype;
  next_stage public.pipeline_stages%rowtype;
  active_job public.agent_jobs%rowtype;
  published_run public.agent_runs%rowtype;
  queued_job_id uuid;
  queued_run_id uuid;
  queued_job_created boolean := false;
  approved_at_now timestamptz := now();
  reviewed_checkpoint uuid;
  agent jsonb;
begin
  -- This lock serializes review, publication, rejection, and canonical enqueue.
  -- NO KEY UPDATE also permits a legacy producer's session FK KEY SHARE lock.
  select s.* into reviewed_session from public.sessions s
  where s.id = target_session_id and s.workspace_id = expected_workspace_id
  for no key update;
  if not found or reviewed_session.archived_at is not null
     or reviewed_session.phase_status <> 'awaiting_review'
     or reviewed_session.current_stage_id is distinct from expected_stage_id
     or reviewed_session.current_artifact_version is distinct from expected_version then
    return;
  end if;

  if reviewed_session.current_artifact_id is null then
    raise exception 'Review artifact identity is unavailable. Run this stage again before reviewing.' using errcode = '55000';
  end if;
  if reviewed_session.current_artifact_id is distinct from expected_artifact_id then return; end if;

  select stage.* into reviewed_stage from internal.session_execution_stages(reviewed_session) stage
  where stage.id = expected_stage_id;
  if not found or not exists (
    select 1 from public.session_selected_stages selection
    where selection.session_id = reviewed_session.id
      and selection.workspace_id = reviewed_session.workspace_id
      and selection.stage_id = reviewed_stage.id
  ) then return; end if;
  -- Stage/version values can recur after an external reroute. The immutable
  -- artifact identity binds the decision to the markdown the reviewer saw.
  -- Slugs are editable labels; stored artifact slugs remain publication history.
  if not exists (
    select 1 from public.session_artifacts artifact
    where artifact.id = expected_artifact_id
      and artifact.session_id = reviewed_session.id
      and artifact.workspace_id = reviewed_session.workspace_id
      and artifact.stage_id = reviewed_stage.id
      and artifact.version = expected_version
  ) then return; end if;

  select member.* into reviewer from public.workspace_members member
  where member.id = approver_member_id and member.workspace_id = expected_workspace_id
    and member.is_active and member.kind = 'human';
  if not found then return; end if;
  if coalesce(reviewed_stage.anyone_can_approve, false) then
    null;
  elsif coalesce(array_length(reviewed_stage.approver_member_ids, 1), 0) > 0 then
    if not (reviewer.id = any(reviewed_stage.approver_member_ids)) then return; end if;
  elsif reviewer.role not in ('owner', 'admin') then
    return;
  end if;

  -- Every review writer takes the same session lock. Never obtain a fresh
  -- token here on behalf of a stale client; the caller must inspect the review.
  if p_expected_review_revision is null or p_expected_review_revision < 0
     or reviewed_session.artifact_review_revision is distinct from p_expected_review_revision then
    raise exception 'Review changed. Refresh the review before approving.' using errcode='PT412';
  end if;
  -- Include original requests carried across revisions, and legacy requests
  -- on earlier stages. Producing output never changes their human disposition.
  if exists (select 1 from public.artifact_review_threads thread
    where thread.session_id=reviewed_session.id and thread.workspace_id=expected_workspace_id
      and thread.kind='blocking' and thread.status='open') then
    raise exception 'Resolve or supersede open blocking requests before approving.' using errcode='PT409';
  end if;

  reviewed_checkpoint:=internal.assert_reviewed_git_checkpoint(reviewed_session.id,expected_workspace_id,expected_artifact_id);

  -- A publishing worker may still own the session's active queue key during
  -- PR delivery. Only its exact successful attempt is safe to complete here;
  -- queued/unpublished work is a competing intent, never silently canceled.
  select job.* into active_job from public.agent_jobs job
  where job.session_id = reviewed_session.id and job.workspace_id = expected_workspace_id
    and job.status in ('queued', 'started', 'running')
  for update;
  if found then
    select run.* into published_run from public.agent_runs run
    where run.agent_job_id = active_job.id
      and run.attempt_count = active_job.attempt_count
      and run.session_id = reviewed_session.id and run.workspace_id = expected_workspace_id
      and run.stage_id = reviewed_stage.id and run.status = 'success'
    for update;
    if not found or active_job.stage_id is distinct from reviewed_stage.id
       or not public.complete_session_job_attempt(active_job.id, active_job.attempt_count, published_run.id) then
      raise exception 'Session has active work that has not published the reviewed artifact.' using errcode = '55000';
    end if;
  end if;

  -- The session lock above also serializes this existence check with approval
  -- and Linear invalidation. Retain the first valid fact for the stable stage,
  -- including its original label, without discarding legacy decision history.
  insert into public.session_phase_completions (
    session_id, workspace_id, stage_id, stage_slug, completed_at, completed_by_member_id
  )
  select reviewed_session.id, expected_workspace_id, reviewed_stage.id, reviewed_stage.slug,
    approved_at_now, reviewer.id
  where not exists (
    select 1 from public.session_phase_completions completion
    where completion.session_id = reviewed_session.id and completion.stage_id = reviewed_stage.id
  );

  select stage.* into next_stage from internal.session_execution_stages(reviewed_session) stage
  join public.session_selected_stages selection
    on selection.stage_id = stage.id and selection.session_id = reviewed_session.id
      and selection.workspace_id = expected_workspace_id
  where stage.position > reviewed_stage.position
  order by stage.position asc limit 1;

  if next_stage.id is null then
    -- Final delivery approval validates the current artifact and, when the
    -- policy requires artifact approval for delivery, independently verified
    -- current PR readiness. The session lock above already serializes this
    -- gate with every refresh enqueue/finish and review writer, so a racing
    -- new head/base, policy or review revision cannot slip a stale Ready.
    perform internal.assert_delivery_readiness_gate(reviewed_session.id, expected_workspace_id);
    update public.sessions s set phase_status = 'approved',
      archived_at = case when s.linear_issue_id is null or not exists (
        select 1 from public.workspace_linear_routing routing
        where routing.workspace_id = expected_workspace_id and routing.land_stage_slug is null
      ) then approved_at_now else s.archived_at end
    where s.id = reviewed_session.id;
  else
    update public.sessions s set current_stage_id = next_stage.id, current_artifact_id = null, phase_status = 'in_progress',
      current_artifact_version = coalesce((
        select max(artifact.version) from public.session_artifacts artifact
        where artifact.session_id = reviewed_session.id and artifact.stage_id = next_stage.id
      ), 0), rejection_count = 0
    where s.id = reviewed_session.id;

    if reviewed_session.execute_pinned_definition then
      agent := internal.factory_definition_stage_agent(internal.pinned_session_execution_definition(reviewed_session), next_stage.id);
      p_agent_model_provider := agent->>'provider';
      p_agent_model_name := agent->>'model';
    end if;

    select queued.job_id, queued.run_id, queued.created
    into queued_job_id, queued_run_id, queued_job_created
    from public.enqueue_session_job_with_run(
      reviewed_session.id, expected_workspace_id, next_stage.id, reviewer.id, 'assignment',
      p_agent_model_provider, p_agent_model_name, p_run_type
    ) queued;
    if reviewed_checkpoint is not null then
      perform internal.prepare_session_job_git_input(queued_job_id,reviewed_checkpoint);
    end if;
    if queued_run_id is null then
      -- A concurrent legacy producer can win the queue-key INSERT without a
      -- run. The canonical helper holds its job lock; only queued work can be
      -- given a placeholder safely, before any worker claim/bootstrap.
      select job.* into active_job from public.agent_jobs job
      where job.id = queued_job_id and job.session_id = reviewed_session.id
        and job.workspace_id = expected_workspace_id for update;
      if not found or active_job.status <> 'queued' then
        raise exception 'Next stage job has no queued execution.' using errcode = '55000';
      end if;
      insert into public.agent_runs(
        workspace_id, session_id, agent_job_id, triggered_by_member_id,
        stage_id, stage_slug, stage_name, run_type, model_provider, model_name, status
      ) values (
        expected_workspace_id, reviewed_session.id, queued_job_id, reviewer.id,
        next_stage.id, next_stage.slug, next_stage.name, p_run_type,
        btrim(p_agent_model_provider), btrim(p_agent_model_name), 'queued'
      ) returning agent_runs.id into queued_run_id;
    end if;
  end if;

  return query select s.id, s.pipeline_id, s.current_stage_id, stage.slug, s.phase_status,
    s.workspace_id, s.linear_issue_url, s.archived_at, s.current_artifact_version, s.rejection_count,
    queued_job_id, queued_run_id, queued_job_created
  from public.sessions s join lateral internal.session_execution_stages(s) stage on stage.id = s.current_stage_id
  where s.id = reviewed_session.id;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.reject_session_stage(p_session_id uuid, p_workspace_id uuid, p_artifact_version integer, p_feedback_text text, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_requested_by_member_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(session_id uuid, workspace_id uuid, current_stage_id uuid, current_artifact_version integer, phase_status pipeline_phase_status, rejection_count integer, archived_at timestamp with time zone, job_id uuid, run_id uuid, job_created boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  locked_session public.sessions%rowtype;
  reviewed_stage public.pipeline_stages%rowtype;
  active_dedupe_key text;
  created_job_id uuid;
  created_run_id uuid;
  adopted_run_status public.agent_run_status;
  adopted_existing_job boolean := false;
  agent jsonb;
begin
  if nullif(btrim(p_feedback_text), '') is null then
    raise exception 'Feedback is required' using errcode = '23514';
  end if;


  if p_run_type is null or p_run_type not in ('project', 'code') then
    raise exception 'Run type must be project or code' using errcode = '22023';
  end if;

  -- Hold the session row for the rest of the transaction. Approval's guarded
  -- update and any second rejection block here and re-check the phase after
  -- this transaction commits.
  select s.*
  into locked_session
  from public.sessions s
  where s.id = p_session_id
    and s.workspace_id = p_workspace_id
  for no key update;

  if not found then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  if locked_session.execute_pinned_definition then
    agent := internal.factory_definition_stage_agent(internal.pinned_session_execution_definition(locked_session), locked_session.current_stage_id);
    p_agent_model_provider := agent->>'provider';
    p_agent_model_name := agent->>'model';
  end if;
  if nullif(btrim(p_agent_model_provider), '') is null
     or nullif(btrim(p_agent_model_name), '') is null then
    raise exception 'Agent provider and model must not be blank' using errcode = '23514';
  end if;

  if locked_session.archived_at is not null then
    raise exception 'Session is archived.' using errcode = '55000';
  end if;

  if locked_session.phase_status <> 'awaiting_review' then
    raise exception 'Session is not awaiting review.' using errcode = '55000';
  end if;

  if locked_session.current_artifact_version <> p_artifact_version then
    raise exception 'Version mismatch: a newer version exists.' using errcode = '55000';
  end if;

  if p_requested_by_member_id is not null
     and not exists (
       select 1
       from public.workspace_members wm
       where wm.id = p_requested_by_member_id
         and wm.workspace_id = p_workspace_id
         and wm.is_active = true
     ) then
    raise exception 'Reviewer is not an active member of workspace %', p_workspace_id
      using errcode = '42501';
  end if;

  select ps.*
  into reviewed_stage
  from internal.session_execution_stages(locked_session) ps
  where ps.id = locked_session.current_stage_id;

  if not found then
    raise exception 'Session references a missing stage.' using errcode = 'P0002';
  end if;

  -- Feedback is keyed on the immutable stage id plus the reviewed version so a
  -- stage rename between generation and review cannot orphan it. Now that the
  -- rejection is atomic, an existing row can only come from a pre-RPC partial
  -- rejection (feedback landed, enqueue failed); the feedback that actually
  -- triggers the rerun replaces it so the prompt's {{attempt.feedback}} and
  -- the review history agree.
  insert into public.session_artifact_feedback (
    workspace_id,
    session_id,
    stage_id,
    stage_slug,
    target_version,
    feedback_text
  )
  values (
    p_workspace_id,
    p_session_id,
    reviewed_stage.id,
    reviewed_stage.slug,
    p_artifact_version,
    p_feedback_text
  )
  on conflict on constraint session_artifact_feedback_unique_target
  do update set feedback_text = excluded.feedback_text;

  active_dedupe_key := 'session:' || p_session_id::text || ':active';

  begin
    insert into public.agent_jobs as queued_job (
      workspace_id,
      session_id,
      requested_by_member_id,
      stage_id,
      stage_slug,
      stage_name,
      trigger_type,
      status,
      dedupe_key
    )
    values (
      p_workspace_id,
      p_session_id,
      p_requested_by_member_id,
      reviewed_stage.id,
      reviewed_stage.slug,
      reviewed_stage.name,
      'comment_retry',
      'queued',
      active_dedupe_key
    )
    returning queued_job.id into created_job_id;
  exception
    when unique_violation then
      -- The per-session active-job index already holds an active job for this
      -- session (for example a manual retry that raced the review). Adopt it:
      -- the feedback recorded above is what its rerun will read. Losing the
      -- adopted job between the violation and this lookup re-raises so the
      -- caller sees the conflict instead of a phantom job id.
      select existing_job.id
      into created_job_id
      from public.agent_jobs existing_job
      where existing_job.workspace_id = p_workspace_id
        and existing_job.session_id = p_session_id
        and existing_job.status in ('queued', 'started', 'running')
      order by existing_job.created_at desc
      limit 1;

      if created_job_id is null then
        raise;
      end if;

      adopted_existing_job := true;
  end;

  if adopted_existing_job then
    select existing_run.id, existing_run.status
    into created_run_id, adopted_run_status
    from public.agent_runs existing_run
    where existing_run.agent_job_id = created_job_id
      and existing_run.status in ('queued', 'started', 'running')
    order by existing_run.created_at desc
    limit 1;

    -- Adopt only a queued rerun (manual retry that raced review). A started
    -- or running run is the generation that just published — adopting it
    -- lets that worker mark the run/job successful while the session stays
    -- `rejected` with no work to apply the feedback. A missing live run is
    -- the success-run / still-running-job crash cut.
    if created_run_id is null or adopted_run_status is distinct from 'queued' then
      if created_run_id is not null then
        update public.agent_runs existing_run
        set status = 'canceled',
            finished_at = coalesce(existing_run.finished_at, now())
        where existing_run.id = created_run_id
          and existing_run.status in ('queued', 'started', 'running');
      end if;

      if created_run_id is not null
         or exists (
           select 1
           from public.agent_runs existing_run
           where existing_run.agent_job_id = created_job_id
             and existing_run.status = 'success'
         )
      then
        update public.agent_jobs existing_job
        set status = 'success',
            finished_at = coalesce(existing_job.finished_at, now())
        where existing_job.id = created_job_id
          and existing_job.status in ('queued', 'started', 'running');
      else
        update public.agent_jobs existing_job
        set status = 'error',
            finished_at = coalesce(existing_job.finished_at, now()),
            last_error = coalesce(
              existing_job.last_error,
              'Rejected while the active job had no live run.'
            )
        where existing_job.id = created_job_id
          and existing_job.status in ('queued', 'started', 'running');
      end if;

      adopted_existing_job := false;
      created_run_id := null;

      insert into public.agent_jobs as replacement_job (
        workspace_id,
        session_id,
        requested_by_member_id,
        stage_id,
        stage_slug,
        stage_name,
        trigger_type,
        status,
        dedupe_key
      )
      values (
        p_workspace_id,
        p_session_id,
        p_requested_by_member_id,
        reviewed_stage.id,
        reviewed_stage.slug,
        reviewed_stage.name,
        'comment_retry',
        'queued',
        active_dedupe_key
      )
      returning replacement_job.id into created_job_id;
    end if;
  end if;

  if not adopted_existing_job then
    insert into public.agent_runs as queued_run (
      workspace_id,
      session_id,
      agent_job_id,
      triggered_by_member_id,
      stage_id,
      stage_slug,
      stage_name,
      run_type,
      model_provider,
      model_name,
      status
    )
    values (
      p_workspace_id,
      p_session_id,
      created_job_id,
      p_requested_by_member_id,
      reviewed_stage.id,
      reviewed_stage.slug,
      reviewed_stage.name,
      p_run_type,
      btrim(p_agent_model_provider),
      btrim(p_agent_model_name),
      'queued'
    )
    returning queued_run.id into created_run_id;
  end if;

  update public.sessions s
  set phase_status = 'rejected',
      rejection_count = s.rejection_count + 1
  where s.id = p_session_id;

  return query
  select
    s.id,
    s.workspace_id,
    s.current_stage_id,
    s.current_artifact_version,
    s.phase_status,
    s.rejection_count,
    s.archived_at,
    created_job_id,
    created_run_id,
    not adopted_existing_job
  from public.sessions s
  where s.id = p_session_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_session_job_with_run(p_session_id uuid, p_workspace_id uuid, p_expected_stage_id uuid, p_requested_by_member_id uuid DEFAULT NULL::uuid, p_trigger_type agent_trigger_type DEFAULT 'assignment'::agent_trigger_type, p_agent_model_provider text DEFAULT NULL::text, p_agent_model_name text DEFAULT NULL::text, p_run_type text DEFAULT 'project'::text)
 RETURNS TABLE(job_id uuid, run_id uuid, created boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  current_session public.sessions%rowtype;
  current_stage public.pipeline_stages%rowtype;
  active_job public.agent_jobs%rowtype;
  existing_run public.agent_runs%rowtype;
  queued_job_id uuid;
  queued_run_id uuid;
  agent jsonb;
begin
  if p_run_type is null or p_run_type not in ('project', 'code') then
    raise exception 'Run type must be project or code' using errcode = '22023';
  end if;
  select * into current_session from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if not found then raise exception 'Session not found.' using errcode = 'P0002'; end if;
  if current_session.execute_pinned_definition then
    agent := internal.factory_definition_stage_agent(internal.pinned_session_execution_definition(current_session), p_expected_stage_id);
    p_agent_model_provider := agent->>'provider';
    p_agent_model_name := agent->>'model';
  end if;
  if nullif(btrim(p_agent_model_provider), '') is null
     or nullif(btrim(p_agent_model_name), '') is null then
    raise exception 'Agent provider and model must not be blank' using errcode = '23514';
  end if;
  if current_session.archived_at is not null then raise exception 'Session is archived.' using errcode = '55000'; end if;
  if current_session.current_stage_id is distinct from p_expected_stage_id then
    raise exception 'Session stage changed.' using errcode = '55000'; end if;
  if current_session.phase_status = 'approved' then raise exception 'Session is already complete.' using errcode = '55000'; end if;
  if p_requested_by_member_id is not null and not exists (
    select 1 from public.workspace_members member
    where member.id = p_requested_by_member_id and member.workspace_id = p_workspace_id
      and member.is_active and member.kind = 'human') then
    raise exception 'Requester is not an active workspace member.' using errcode = '42501';
  end if;
  select stage.* into current_stage from internal.session_execution_stages(current_session) stage
  where stage.id = current_session.current_stage_id;
  if not found then raise exception 'Session references a missing stage.' using errcode = 'P0002'; end if;
  select * into active_job from public.agent_jobs
  where session_id = p_session_id and workspace_id = p_workspace_id and status in ('queued', 'started', 'running') for update;
  if not found then
    begin
      insert into public.agent_jobs(
        workspace_id, session_id, requested_by_member_id, stage_id, stage_slug, stage_name,
        trigger_type, status, dedupe_key
      ) values (
        p_workspace_id, p_session_id, p_requested_by_member_id,
        current_stage.id, current_stage.slug, current_stage.name, p_trigger_type, 'queued',
        'session:' || p_session_id::text || ':active'
      ) returning id into queued_job_id;
    exception when unique_violation then
      select * into active_job from public.agent_jobs
      where session_id = p_session_id and workspace_id = p_workspace_id
        and status in ('queued', 'started', 'running') for update;
      if not found then raise; end if;
    end;
  end if;
  if active_job.id is null and queued_job_id is null then
    return query select null::uuid,null::uuid,false;
    return;
  end if;
  if active_job.id is not null then
    if active_job.stage_id is not null and active_job.stage_id <> current_stage.id then
      raise exception 'Session has an active job for a different stage.' using errcode = '55000'; end if;
    select * into existing_run from public.agent_runs where agent_job_id = active_job.id
      order by created_at desc, id desc limit 1;
    if existing_run.stage_id is not null and existing_run.stage_id <> current_stage.id then
      raise exception 'Session has an active job for a different stage.' using errcode = '55000'; end if;
    select * into existing_run from public.agent_runs
    where agent_job_id = active_job.id and status in ('queued', 'started', 'running')
    order by created_at desc, id desc limit 1;
    if existing_run.stage_id is not null and existing_run.stage_id <> current_stage.id then
      raise exception 'Session has an active job for a different stage.' using errcode = '55000'; end if;
    if active_job.status='queued' then perform internal.prepare_session_job_git_input(active_job.id); end if;
    return query select active_job.id, existing_run.id, false;
    return;
  end if;
  insert into public.agent_runs(
    workspace_id, session_id, agent_job_id, triggered_by_member_id,
    stage_id, stage_slug, stage_name, run_type, model_provider, model_name, status
  ) values (
    p_workspace_id, p_session_id, queued_job_id, p_requested_by_member_id,
    current_stage.id, current_stage.slug, current_stage.name, p_run_type,
    btrim(p_agent_model_provider), btrim(p_agent_model_name), 'queued'
  ) returning id into queued_run_id;
  perform internal.prepare_session_job_git_input(queued_job_id);
  return query select queued_job_id, queued_run_id, true;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.guard_service_grant_activation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare definition jsonb; execution_grant public.factory_execution_grants;
begin
  select revision.definition_json::jsonb into definition
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) =
    (new.workspace_id, new.factory_id, new.revision_id);
  perform internal.assert_factory_definition_stage_agents(definition);
  if definition ? 'executionGrant' then
    execution_grant := internal.resolve_definition_execution_grant(new.workspace_id, new.factory_id, definition,
      (definition->>'repositoryId')::uuid, (definition->>'executionPolicyRevisionId')::uuid);
  else
    perform internal.assert_factory_mcp_manifest(new.workspace_id, new.factory_id, definition, null, null);
  end if;
  if definition ? 'credentialBindingId' then
    perform internal.lock_definition_credential_binding(new.workspace_id, new.factory_id, definition,
      execution_grant.id, execution_grant.service_principal_id);
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.factory_benchmark_node_axis_profiles(p_workspace_id uuid, p_factory_id uuid, p_suite_revision_id uuid, p_definition_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(id uuid, definition_id uuid, definition_digest text, model_key text, harness text, harness_model text, worker_runtime text, sandbox_provider text, sandbox_connection_revision uuid, toolchain text, toolchain_digest text, unavailable_reason text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with suite_repositories as (
    select distinct inputs.repository_id
    from public.factory_benchmark_suite_members member
    join public.factory_benchmark_task_revisions task on (task.workspace_id, task.factory_id, task.task_id, task.id) =
      (member.workspace_id, member.factory_id, member.task_id, member.task_revision_id)
    join public.factory_benchmark_task_inputs inputs on (inputs.workspace_id, inputs.factory_id, inputs.task_id) =
      (member.workspace_id, member.factory_id, member.task_id)
    where (member.workspace_id, member.factory_id, member.suite_revision_id) =
      (p_workspace_id, p_factory_id, p_suite_revision_id)
      and task.replay_eligibility = 'eligible' and inputs.repository_id is not null
  ), revisions as (
    select revision.id, revision.canonical_digest, revision.schema_version, revision.definition_json::jsonb as definition
    from public.factory_definition_revisions revision
    where (revision.workspace_id, revision.factory_id) = (p_workspace_id, p_factory_id)
      and (p_definition_ids is null or revision.id = any(p_definition_ids))
  ), latest as (
    select distinct on (revision.id, probe.agent_provider, probe.agent_model)
      probe.id, revision.id as definition_id, revision.canonical_digest, revision.schema_version,
      revision.definition, repository.id as repository_id, probe.agent_provider, probe.agent_model, probe.capabilities, probe.status,
      probe.sandbox_connection_revision
    from revisions revision
    join public.github_repositories repository
      on (repository.workspace_id, repository.factory_id, repository.id::text) =
        (p_workspace_id, p_factory_id, revision.definition->>'repositoryId')
      and not repository.is_archived
    join public.sandbox_capability_checks probe
      on (probe.workspace_id, probe.github_repository_id, probe.sandbox_provider) =
        (p_workspace_id, repository.id, 'vercel')
      and (probe.factory_definition_digest is null or probe.factory_definition_digest = revision.canonical_digest)
    join public.workspace_vercel_sandbox_connections connection
      on (connection.workspace_id, connection.connection_revision, connection.status) =
        (p_workspace_id, probe.sandbox_connection_revision, 'connected')
    where revision.definition->>'sandboxProvider' = 'vercel'
      and probe.agent_provider in ('codex', 'opencode')
      and ((probe.agent_provider = 'codex' and probe.agent_model ~ '^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$')
        or (probe.agent_provider = 'opencode' and probe.agent_model ~ '^openai/gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
    order by revision.id, probe.agent_provider, probe.agent_model,
      (probe.factory_definition_digest is not null) desc, probe.checked_at desc, probe.id desc
  ), toolchains as (
    select latest.*, substring(btrim(split_part(capabilities#>>'{agentCli,detail}', E'\n', -1)) from
      '^(?:codex(?:-cli)?[[:space:]]+|opencode[[:space:]]+)?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?)$') as cli_version
    from latest
  )
  select latest.id, latest.definition_id, canonical_digest,
    case when agent_provider = 'codex' then 'openai/' || agent_model else agent_model end,
    agent_provider, agent_model, 'node'::text, 'vercel'::text, latest.sandbox_connection_revision,
    concat_ws(' ', case when agent_provider = 'codex' then 'Codex' else 'OpenCode' end, cli_version),
    encode(sha256(convert_to(capabilities::text, 'UTF8')), 'hex'),
    case
      when internal.factory_definition_has_stage_agent_override(definition)
        then 'This definition overrides the runtime for a stage. Comparisons need one runtime.'
      when status <> 'success' or exists (
        select 1 from unnest(array['agentCli','git','node','packageManager','playwrightPackage','chromium','screenshotSmoke']
          || case when agent_provider = 'codex' then array['codexExternalSandbox'] else '{}'::text[] end) required(key)
        where capabilities->required.key->'ok' is distinct from 'true'::jsonb
      ) then 'Run a successful capability check for this model, harness, and connection.'
      when cli_version is null
        then 'The capability check did not record the CLI version.'
      when exists (select 1 from suite_repositories where suite_repositories.repository_id <> latest.repository_id)
        then 'An eligible task was captured from a different repository than this factory revision.'
      when latest.schema_version not in (1, 2)
        or definition->>'schemaVersion' is distinct from latest.schema_version::text
        or definition->>'kind' is distinct from 'serial'
        then 'This comparison requires an exact compiled factory definition.'
      when not exists (
        select 1 from public.pipelines pipeline
        where (pipeline.workspace_id, pipeline.factory_id, pipeline.id::text) =
          (p_workspace_id, p_factory_id, definition->>'pipelineId')
      ) then 'The pipeline in this definition is unavailable.'
      when case
        when not definition ? 'skillIds' then false
        when jsonb_typeof(definition->'skillIds') is distinct from 'array' then true
        else jsonb_array_length(definition->'skillIds') > 20
          or jsonb_array_length(definition->'skillIds') <> (
            select count(*) from public.factory_skill_revisions skill
            where (skill.workspace_id, skill.factory_id) = (p_workspace_id, p_factory_id) and skill.revoked_at is null
              and skill.id::text in (select jsonb_array_elements_text(definition->'skillIds'))
          )
      end then 'A selected skill revision is missing, revoked, or unavailable in this factory.'
      when jsonb_array_length(coalesce(definition#>'{mcpManifest,servers}', '[]'::jsonb)) > 0
        then 'This definition declares remote tools. This comparison profile supports local tools.'
      when jsonb_typeof(definition->'stages') is distinct from 'array' or definition->'stages' = '[]'::jsonb
        then 'This definition does not have any stages.'
      when exists (
        select 1 from jsonb_array_elements(definition->'stages') stage
        where not exists (
          select 1 from public.pipeline_stages active
          where active.workspace_id = p_workspace_id and active.pipeline_id::text = definition->>'pipelineId'
            and active.id::text = stage->>'id' and active.archived_at is null
        )
      ) then 'A stage in this definition is unavailable.'
    end
  from toolchains latest
$function$;

CREATE OR REPLACE FUNCTION internal.freeze_factory_benchmark_experiment(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_id uuid, p_suite_revision_id uuid, p_policy_revision_id uuid, p_candidates jsonb, p_repetitions integer, p_seed integer, p_timeout_ms integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  experiment public.factory_benchmark_experiments;
  policy_digest text;
  candidates jsonb;
  candidate_count integer;
  distinct_definitions integer;
  task_count integer;
  eligible_tasks integer;
  expected_count bigint;
  materialized_count integer;
  request_digest text;
  candidate_fields text[] := array['definitionRevisionId','definitionDigest','harness','model','sandboxProvider','workerRuntime'];
begin
  perform internal.assert_checkpoint_publication_service();
  -- Serializes this factory's new freezes and replay policy revocations.
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.validate_benchmark_experiment_parameters(p_experiment_id, p_suite_revision_id,
    p_policy_revision_id, p_repetitions, p_seed, p_timeout_ms);
  if jsonb_typeof(p_candidates) is distinct from 'array' then
    raise exception 'Provide a candidate configuration array.' using errcode = '22023';
  end if;
  candidate_count := jsonb_array_length(p_candidates);
  if candidate_count not between 1 and 10000 or exists (
    select 1 from jsonb_array_elements(p_candidates) candidate(config)
    where case when jsonb_typeof(candidate.config) <> 'object' then true else
      candidate.config - candidate_fields <> '{}'::jsonb or not (candidate.config ?& candidate_fields)
      or exists (select 1 from jsonb_each(candidate.config) field(key, value) where jsonb_typeof(field.value) <> 'string')
      or candidate.config->>'definitionRevisionId' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or candidate.config->>'definitionDigest' !~ '^[a-f0-9]{64}$'
      or candidate.config->>'harness' not in ('codex', 'claude-code', 'cursor', 'opencode')
      or length(btrim(candidate.config->>'model')) not between 1 and 200
      or candidate.config->>'model' <> btrim(candidate.config->>'model')
      or candidate.config->>'sandboxProvider' not in ('vercel', 'e2b', 'daytona')
      or candidate.config->>'workerRuntime' not in ('node', 'workerd') end
  ) then raise exception 'Provide bounded, exact candidate configurations.' using errcode = '22023'; end if;

  select jsonb_agg(candidate.config || jsonb_build_object('definitionRevisionId', definition_id.id)
      order by definition_id.id), count(distinct definition_id.id)
  into candidates, distinct_definitions from jsonb_array_elements(p_candidates) candidate(config)
  cross join lateral (select (candidate.config->>'definitionRevisionId')::uuid as id) definition_id;
  if distinct_definitions <> candidate_count then
    raise exception 'Candidate revisions must be distinct.' using errcode = '22023';
  end if;
  request_digest := encode(sha256(convert_to(jsonb_build_array(
    'wallie-benchmark-experiment/v1', p_suite_revision_id, p_policy_revision_id, p_repetitions, p_seed, p_timeout_ms, candidates
  )::text, 'UTF8')), 'hex');
  select * into experiment from public.factory_benchmark_experiments frozen
  where (frozen.workspace_id, frozen.factory_id, frozen.id) = (p_workspace_id, p_factory_id, p_experiment_id);
  if found then
    if (experiment.created_by, experiment.request_digest) is distinct from (p_actor_user_id, request_digest) then
      raise exception 'The experiment identity already refers to different inputs.' using errcode = 'PT409';
    end if;
    return internal.benchmark_experiment_receipt(experiment);
  end if;

  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);
  perform 1 from public.factory_benchmark_suite_revisions suite
  where (suite.workspace_id, suite.factory_id, suite.id) = (p_workspace_id, p_factory_id, p_suite_revision_id);
  if not found then raise exception 'The suite revision is unavailable in this factory.' using errcode = 'PT422'; end if;
  select revision.policy_digest into policy_digest from public.factory_benchmark_replay_policy_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) = (p_workspace_id, p_factory_id, p_policy_revision_id)
    and not exists (select 1 from internal.factory_benchmark_replay_revocations revoked
      where revoked.policy_revision_id = revision.id);
  if not found then raise exception 'The replay policy revision is unavailable in this factory.' using errcode = 'PT422'; end if;

  select count(*), count(*) filter (where task.replay_eligibility = 'eligible')
  into task_count, eligible_tasks from public.factory_benchmark_suite_members member
  join public.factory_benchmark_task_revisions task on (task.workspace_id, task.factory_id, task.task_id, task.id) =
    (member.workspace_id, member.factory_id, member.task_id, member.task_revision_id)
  where (member.workspace_id, member.factory_id, member.suite_revision_id) =
    (p_workspace_id, p_factory_id, p_suite_revision_id);
  expected_count := task_count::bigint * candidate_count * p_repetitions;
  if expected_count not between 1 and 10000 then
    raise exception 'The frozen experiment requires between 1 and 10000 planned trials.' using errcode = 'PT422';
  end if;

  if exists (
    select 1 from jsonb_array_elements(candidates) candidate(config)
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
        (p_workspace_id, p_factory_id, (candidate.config->>'definitionRevisionId')::uuid, candidate.config->>'definitionDigest')
    where internal.factory_definition_has_stage_agent_override(revision.definition_json::jsonb)
  ) then
    raise exception 'This definition overrides the runtime for a stage. Comparisons need one runtime.' using errcode = 'PT422';
  end if;
  if exists (
    select 1 from jsonb_array_elements(candidates) candidate(config)
    left join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
        (p_workspace_id, p_factory_id, (candidate.config->>'definitionRevisionId')::uuid, candidate.config->>'definitionDigest')
    cross join lateral (select revision.definition_json::jsonb as compiled) definition
    left join public.pipelines pipeline on (pipeline.workspace_id, pipeline.factory_id, pipeline.id) =
      (p_workspace_id, p_factory_id, (definition.compiled->>'pipelineId')::uuid)
    left join public.github_repositories repository on (repository.workspace_id, repository.factory_id, repository.id) =
      (p_workspace_id, p_factory_id, (definition.compiled->>'repositoryId')::uuid)
    where revision.id is null or revision.schema_version not in (1, 2)
      or definition.compiled->>'schemaVersion' is distinct from revision.schema_version::text
      or definition.compiled->>'kind' is distinct from 'serial'
      or (definition.compiled#>>'{agent,provider}', definition.compiled#>>'{agent,model}', definition.compiled->>'sandboxProvider')
        is distinct from (candidate.config->>'harness', candidate.config->>'model', candidate.config->>'sandboxProvider')
      or pipeline.id is null or repository.id is null or repository.is_archived
      or jsonb_typeof(definition.compiled->'stages') is distinct from 'array'
      or definition.compiled->'stages' = '[]'::jsonb
      or exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(definition.compiled->'stages') = 'array'
          then definition.compiled->'stages' else '[]'::jsonb end) stored(stage)
        left join public.pipeline_stages current_stage
          on (current_stage.workspace_id, current_stage.pipeline_id, current_stage.id::text) =
            (p_workspace_id, pipeline.id, stored.stage->>'id')
        where current_stage.id is null or current_stage.archived_at is not null
      )
  ) then raise exception 'A candidate does not resolve to an exact compiled definition in this factory.' using errcode = 'PT422'; end if;

  insert into public.factory_benchmark_experiments (
    id, workspace_id, factory_id, suite_revision_id, policy_revision_id, policy_digest, repetitions, seed, timeout_ms,
    task_count, candidate_count, expected_trial_count, materialized_trial_count, eligible_trial_count,
    ineligible_trial_count, request_digest, created_by
  ) values (
    p_experiment_id, p_workspace_id, p_factory_id, p_suite_revision_id, p_policy_revision_id, policy_digest,
    p_repetitions, p_seed, p_timeout_ms, task_count, candidate_count, expected_count, expected_count,
    eligible_tasks * candidate_count * p_repetitions, expected_count - eligible_tasks * candidate_count * p_repetitions,
    request_digest, p_actor_user_id
  ) returning * into experiment;

  insert into public.factory_benchmark_experiment_candidates (
    workspace_id, factory_id, experiment_id, candidate_key, definition_revision_id, definition_digest,
    harness, model, sandbox_provider, worker_runtime
  )
  select p_workspace_id, p_factory_id, p_experiment_id,
    encode(sha256(convert_to(jsonb_build_array('wallie-benchmark-candidate/v1', candidate.config)::text, 'UTF8')), 'hex'),
    (candidate.config->>'definitionRevisionId')::uuid, candidate.config->>'definitionDigest', candidate.config->>'harness',
    candidate.config->>'model', candidate.config->>'sandboxProvider', candidate.config->>'workerRuntime'
  from jsonb_array_elements(candidates) candidate(config);

  with suite_members as (
    select member.task_id, member.task_revision_id, task.replay_eligibility, task.eligibility_reason,
      row_number() over (order by member.task_id) - 1 as task_index
    from public.factory_benchmark_suite_members member
    join public.factory_benchmark_task_revisions task on (task.workspace_id, task.factory_id, task.task_id, task.id) =
      (member.workspace_id, member.factory_id, member.task_id, member.task_revision_id)
    where (member.workspace_id, member.factory_id, member.suite_revision_id) =
      (p_workspace_id, p_factory_id, p_suite_revision_id)
  )
  insert into public.factory_benchmark_experiment_trials (
    trial_id, workspace_id, factory_id, experiment_id, task_id, task_revision_id, candidate_key, repetition,
    seed, timeout_ms, replay_eligibility, eligibility_reason
  )
  select internal.benchmark_experiment_trial_id(p_workspace_id, p_factory_id, p_experiment_id, member.task_revision_id,
      candidate.candidate_key, run.repetition),
    p_workspace_id, p_factory_id, p_experiment_id, member.task_id, member.task_revision_id, candidate.candidate_key, run.repetition,
    ((p_seed::bigint + member.task_index * p_repetitions + run.repetition - 1) % 2147483648)::integer,
    p_timeout_ms, member.replay_eligibility, member.eligibility_reason
  from suite_members member
  cross join generate_series(1, p_repetitions) run(repetition)
  cross join public.factory_benchmark_experiment_candidates candidate
  where (candidate.workspace_id, candidate.factory_id, candidate.experiment_id) = (p_workspace_id, p_factory_id, p_experiment_id);
  get diagnostics materialized_count = row_count;
  if materialized_count <> experiment.expected_trial_count then
    raise exception 'The expected matrix did not materialize exactly.' using errcode = '23514';
  end if;
  return internal.benchmark_experiment_receipt(experiment);
end;
$function$;

-- A stage override must start on its own runtime. Stages without an override
-- and routed sessions are unchanged.
CREATE OR REPLACE FUNCTION internal.start_session_job_attempt(p_job_id uuid, p_attempt_count integer, p_expected_stage_id uuid, p_expected_artifact_version integer, p_model_provider text, p_model_name text, p_run_type text, p_branch_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare control internal.git_continuity_release_control; job public.agent_jobs; session public.sessions; execution_id uuid; routing jsonb;
  stage_agent jsonb;
  definition_agent jsonb;
  workflow_root_id uuid;
  budget_root_id uuid;
  budget_parent_id uuid;
  budget_execution internal.factory_workflow_executions;
  budget_root public.sessions;
begin
  perform internal.assert_checkpoint_publication_service();
  select * into strict control from internal.git_continuity_release_control where singleton for share;
  select * into job from public.agent_jobs where id=p_job_id;
  if not found or p_attempt_count is null or p_attempt_count<=0 or job.attempt_count<>p_attempt_count
    or job.status not in('started','running') then return null; end if;
  select * into session from public.sessions where id=job.session_id and workspace_id=job.workspace_id;
  if not found then return null; end if;
  if session.pipeline_id is not null and (not control.enabled or job.git_continuity_release_revision is distinct from control.revision
    or not exists(select 1 from public.session_git_continuity_enrollments e where e.session_id=session.id and e.workspace_id=session.workspace_id)) then
    raise exception 'Git continuity admission is paused or requires a fresh session.' using errcode='P499P';
  end if;
  perform 1 from public.workspaces where id=job.workspace_id for share;
  if not found then return null; end if;
  perform internal.assert_workspace_accepts_work(job.workspace_id);
  workflow_root_id := internal.find_factory_workflow_lifecycle_root(session.id);
  if workflow_root_id is not null then
    perform internal.lock_factory_workflow_root(workflow_root_id, session.workspace_id, session.factory_id);
    select workflow.* into budget_execution from internal.factory_workflow_executions workflow
    where workflow.root_session_id = workflow_root_id for no key update;
    if not found or budget_execution.lifecycle_status <> 'running' then return null; end if;
    if budget_execution.workflow_json::jsonb ? 'delegationPolicy' then budget_root_id := workflow_root_id; end if;
  end if;
  if budget_root_id is not null then
    select * into strict budget_root from public.sessions where id = budget_root_id;
    if budget_root.archived_at is not null and budget_root.phase_status <> 'approved' then return null; end if;
    if budget_root.id = session.id then
      perform internal.recheck_session_execution_grant(budget_root);
    else
      select origin.parent_session_id into budget_parent_id
      from (
        select marker.parent_session_id from internal.factory_workflow_delegations marker
        where (marker.root_session_id, marker.workspace_id, marker.factory_id, marker.child_session_id) =
          (budget_root_id, session.workspace_id, session.factory_id, session.id)
        union all
        select target.parent_session_id from internal.factory_workflow_repository_validation_jobs integration
        join internal.factory_workflow_repository_delivery_targets target using (root_session_id, join_id, repository_id)
        where (integration.root_session_id, target.workspace_id, target.factory_id, integration.session_id, integration.job_id) =
          (budget_root_id, session.workspace_id, session.factory_id, session.id, p_job_id)
      ) origin;
      if not found or not internal.recheck_factory_workflow_delegation_lineage(
        budget_root_id, session.workspace_id, session.factory_id, budget_parent_id
      ) then return null; end if;
    end if;
    if not internal.reserve_factory_workflow_attempt(
      budget_execution, session.id, p_job_id, p_attempt_count
    ) then return null; end if;
  end if;
  select owner.* into session from public.sessions owner
  where (owner.id, owner.workspace_id) = (job.session_id, job.workspace_id) for no key update;
  if not found then return null; end if;
  if session.execution_purpose = 'production' and session.execute_pinned_definition then
    routing := internal.effective_factory_routing_execution(session.workspace_id, session.factory_id, session.id);
    if routing is not null and (job.claimed_worker_runtime, p_model_provider, p_model_name) is distinct from
      (routing#>>'{configuration,workerRuntime}', routing#>>'{configuration,harness}', routing->>'modelName') then
      raise exception 'The claimed attempt does not match the pinned routing configuration.' using errcode = '23514';
    end if;
    -- Only a stage whose runtime differs from the definition's is checked here.
    -- A worker that is not stage-aware would otherwise start the definition-level
    -- model. Without an override both sides are equal and nothing is enforced.
    if routing is null then
      select internal.factory_definition_stage_agent(revision.definition_json::jsonb, session.current_stage_id),
        revision.definition_json::jsonb -> 'agent'
      into stage_agent, definition_agent
      from public.factory_definition_revisions revision
      where (revision.workspace_id, revision.id) = (session.workspace_id, session.factory_definition_revision_id);
      if found
        and (stage_agent ->> 'provider', stage_agent ->> 'model')
          is distinct from (definition_agent ->> 'provider', definition_agent ->> 'model')
        and (btrim(p_model_provider), btrim(p_model_name))
          is distinct from (stage_agent ->> 'provider', stage_agent ->> 'model') then
        raise exception 'This worker cannot run the stage''s pinned runtime.' using errcode = '23514';
      end if;
    end if;
  end if;
  perform internal.recheck_session_execution_grant(session);
  if not internal.session_execution_admissible(session.id,session.workspace_id) then return null; end if;
  execution_id:=internal.start_session_job_attempt_before_release(p_job_id,p_attempt_count,p_expected_stage_id,p_expected_artifact_version,
    p_model_provider,p_model_name,p_run_type,p_branch_name);
  if execution_id is not null then
    if budget_root_id is not null and not internal.bind_factory_workflow_attempt(
      budget_root_id, p_job_id, p_attempt_count, execution_id
    ) then
      raise exception 'The workflow attempt reservation is unavailable.' using errcode = 'PT409';
    end if;
    perform internal.bind_manual_retry_feedback(p_job_id);
  end if;
  return execution_id;
end;
$function$;
