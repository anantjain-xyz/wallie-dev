set lock_timeout = '5s';

-- Without a check of its own, publishing a definition took the newest workspace
-- check of any runtime and refused when it was not the runtime the definition
-- needs, so a later check of another runtime hid a valid one. A definition's own check from a replaced
-- connection hid a valid workspace check in the same way. Session execution
-- already looks for the exact runtime; publishing now does too.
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
  -- Every distinct runtime the definition declares needs its own current check:
  -- this repository, connection revision, agent and model. A check of anything
  -- else neither proves the runtime nor hides its check. The definition's own
  -- check decides before a workspace check of the same runtime. Keep this rule
  -- equal to latestDefinitionRuntimeCheck in src/lib/sandbox-capabilities.
  for v_runtime in select runtime.provider, runtime.model
      from internal.factory_definition_runtimes(p_definition) runtime loop
    select c.* into v_capability from public.sandbox_capability_checks c
      where c.workspace_id = p_workspace_id and c.github_repository_id = v_repository_id
        and (c.factory_definition_digest is null or c.factory_definition_digest = p_definition_digest)
        and c.sandbox_provider = v_sandbox_provider
        and c.sandbox_connection_revision = v_connection_revision
        and c.agent_provider = v_runtime.provider
        and c.agent_model = v_runtime.model
      order by (c.factory_definition_digest is not null) desc, c.checked_at desc, c.id desc
      limit 1 for share;
    if not found or v_capability.status is distinct from 'success'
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
