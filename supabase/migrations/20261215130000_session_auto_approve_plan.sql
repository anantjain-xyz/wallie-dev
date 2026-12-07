-- Plan stage auto-approval is an immutable admission choice. The session pins
-- the exact plan stage selected at creation; the worker may then approve that
-- stage once its artifact is durably published, using the same approval RPC and
-- authorization rules as a human reviewer.

alter table public.sessions add column auto_approve_plan_stage_id uuid references public.pipeline_stages(id);
alter table public.sessions add column auto_approve_plan_attempted_artifact_id uuid;

create index sessions_auto_approve_plan_pending_idx
  on public.sessions (updated_at, id)
  where auto_approve_plan_stage_id is not null and phase_status = 'awaiting_review' and archived_at is null;

create function internal.preserve_session_auto_approve_plan_stage()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.auto_approve_plan_stage_id is not null
    and new.auto_approve_plan_stage_id is distinct from old.auto_approve_plan_stage_id then
    raise exception 'Plan auto-approval stage is fixed at session admission.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.preserve_session_auto_approve_plan_stage() from public, anon, authenticated, service_role;
create trigger preserve_session_auto_approve_plan_stage before update of auto_approve_plan_stage_id on public.sessions
  for each row execute function internal.preserve_session_auto_approve_plan_stage();

-- Pin the selected plan stage after admission. The actor must be an active
-- human member authorized by the stage's approval rules.
create function internal.pin_session_auto_approve_plan_stage(p_session public.sessions, p_actor_member_id uuid)
returns void language plpgsql set search_path = '' as $$
declare
  plan_stage public.pipeline_stages;
  actor public.workspace_members;
begin
  select stage.* into plan_stage
  from internal.session_execution_stages(p_session) stage
  join public.session_selected_stages selected
    on (selected.session_id, selected.workspace_id, selected.stage_id) =
      (p_session.id, p_session.workspace_id, stage.id)
  where stage.slug = 'plan'
  order by stage.position
  limit 1;
  if plan_stage.id is null then
    raise exception 'Select a plan stage to auto-approve.' using errcode = 'PT422';
  end if;

  select member.* into actor from public.workspace_members member
  where (member.workspace_id, member.id) = (p_session.workspace_id, p_actor_member_id)
    and member.kind = 'human' and member.is_active;
  if not found then
    raise exception 'An active workspace member must authorize plan auto-approval.' using errcode = '42501';
  end if;
  if not (plan_stage.anyone_can_approve
    or coalesce(cardinality(plan_stage.approver_member_ids), 0) > 0
      and p_actor_member_id = any(plan_stage.approver_member_ids)
    or coalesce(cardinality(plan_stage.approver_member_ids), 0) = 0
      and actor.role in ('owner', 'admin')) then
    raise exception 'This member is not authorized to approve the plan stage.' using errcode = '42501';
  end if;

  update public.sessions session
  set auto_approve_plan_stage_id = plan_stage.id
  where session.id = p_session.id;
end;
$$;
revoke all on function internal.pin_session_auto_approve_plan_stage(public.sessions, uuid)
  from public, anon, authenticated, service_role;

-- Creation command entry points ------------------------------------------------

drop function if exists public.find_session_creation_command(uuid,uuid,uuid,text,uuid,uuid,boolean,jsonb);
drop function if exists public.create_session_command_once(
  uuid,uuid,uuid,text,text,text,text,text,text,uuid[],text,text,uuid,uuid,uuid[],uuid,uuid,boolean,jsonb);
drop function if exists public.create_session_command_with_routing_override(
  uuid,uuid,uuid,text,text,text,text,text,text,uuid[],jsonb,text,text,uuid,uuid,uuid[],uuid,uuid,boolean);

create function public.find_session_creation_command(
  target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text,
  target_factory_id uuid default null, source_session_id uuid default null,
  draft_specification boolean default false, p_workflow_selection jsonb default null,
  auto_approve_plan_stage boolean default false
) returns table(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  accepted record;
  admitted public.sessions;
  receipt_factory_id uuid;
  prior_selection jsonb;
  selection jsonb := internal.normalize_factory_workflow_intake_selection(p_workflow_selection);
begin
  if draft_specification is null or auto_approve_plan_stage is null then
    raise exception 'Invalid session creation option.' using errcode = '22023';
  end if;
  if selection is not null and auto_approve_plan_stage then
    raise exception 'Select a published workflow or auto-approve the plan stage.' using errcode = '22023';
  end if;
  select session.factory_id into receipt_factory_id
  from internal.session_creation_requests request
  join public.sessions session on (session.workspace_id, session.id) = (request.workspace_id, request.session_id)
  where (request.workspace_id, request.creator_member_id, request.request_id) =
    (target_workspace_id, find_session_creation_command.creator_member_id, target_request_id);
  if found then
    perform internal.assert_session_mutation_human_access(target_workspace_id, receipt_factory_id, creator_member_id);
  end if;
  select * into accepted from internal.find_session_creation_command(
    target_workspace_id, creator_member_id, target_request_id, target_request_hash, target_factory_id, source_session_id);
  if not found then return; end if;
  select session.* into strict admitted from public.sessions session where session.id = accepted.session_id;
  select jsonb_build_object('workflowId', pin.workflow_id, 'activationId', pin.activation_id)
    into prior_selection from internal.factory_workflow_authoring_session_pins pin
  where (pin.workspace_id, pin.factory_id, pin.session_id) = (admitted.workspace_id, admitted.factory_id, admitted.id);
  if draft_specification is distinct from (admitted.specification_stage_id is not null)
    or selection is distinct from prior_selection
    or auto_approve_plan_stage is distinct from (admitted.auto_approve_plan_stage_id is not null) then
    raise exception 'This creation request was already used for different session input' using errcode = 'P0005';
  end if;
  if exists (
    select 1 from internal.session_mutation_receipts receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.operation, receipt.request_id, receipt.session_id) =
      (target_workspace_id, admitted.factory_id, 'create', target_request_id, admitted.id)
      and receipt.grant_id is not null
  ) then
    perform internal.recheck_session_execution_grant(admitted);
  end if;
  return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
end;
$$;

create function public.create_session_command_once(
  target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text,
  expected_factory_definition_digest text, session_title text, session_prompt_md text,
  agent_model_provider text, agent_model_name text, session_attachment_ids uuid[],
  session_linear_issue_id text default null, session_linear_issue_url text default null,
  session_github_repository_id uuid default null, selected_pipeline_id uuid default null,
  selected_stage_ids uuid[] default null, source_session_id uuid default null, target_factory_id uuid default null,
  draft_specification boolean default false, p_workflow_selection jsonb default null,
  auto_approve_plan_stage boolean default false
) returns table(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  accepted record;
  admitted public.sessions;
  operation_actor internal.session_mutation_actor;
  definition jsonb;
  approved public.factory_execution_grants;
  actual_factory_id uuid;
  agent_id uuid;
  repository_id uuid;
  pipeline_id uuid;
  intent jsonb;
  prior jsonb;
  receipt_exists boolean;
  selection jsonb := internal.normalize_factory_workflow_intake_selection(p_workflow_selection);
  attachment_count integer := coalesce(cardinality(session_attachment_ids),0);
  bound_attachment_count integer;
  browser_only_input boolean := attachment_count > 0 or session_linear_issue_id is not null or session_linear_issue_url is not null;
begin
  if selection is not null and (draft_specification or auto_approve_plan_stage or source_session_id is not null
    or coalesce(expected_factory_definition_digest, '') = '') then
    raise exception 'A confirmed new factory session is required to select a published workflow.' using errcode = '22023';
  end if;
  if draft_specification is null or auto_approve_plan_stage is null or target_request_id is null
    or target_request_hash is null or target_request_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'A request identity, digest and valid creation options are required.' using errcode = '22023';
  end if;
  perform internal.assert_workspace_accepts_work(target_workspace_id);
  select factory.id into actual_factory_id from public.factories factory
  where factory.workspace_id = target_workspace_id
    and case when target_factory_id is null then factory.is_default else factory.id = target_factory_id end;
  if not found then raise exception 'The active factory changed.' using errcode = 'P0003'; end if;
  perform internal.assert_session_mutation_human_access(target_workspace_id, actual_factory_id, creator_member_id);
  perform internal.lock_session_mutation_key(target_workspace_id, actual_factory_id, 'create', target_request_id);

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'session-create:' || target_workspace_id::text || ':' || creator_member_id::text || ':' || target_request_id::text, 0));
  select * into accepted from public.find_session_creation_command(target_workspace_id, creator_member_id,
    target_request_id, target_request_hash, target_factory_id, source_session_id, draft_specification, selection,
    auto_approve_plan_stage);
  if found then
    return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
    return;
  end if;
  select exists (
    select 1 from internal.session_mutation_receipts receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.operation, receipt.request_id) =
      (target_workspace_id, actual_factory_id, 'create', target_request_id)
  ) into receipt_exists;

  if source_session_id is null and (selection is not null or not browser_only_input)
    and length(btrim(session_title, E' \t\r\n')) between 1 and 200
    and length(btrim(session_prompt_md, E' \t\r\n')) between 1 and 20000 then
    select revision.definition_json::jsonb into definition from public.factory_definition_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.canonical_digest) =
      (target_workspace_id, actual_factory_id, expected_factory_definition_digest)
      and exists (
        select 1 from public.factory_definition_activations activation
        where (activation.workspace_id, activation.factory_id, activation.revision_id) =
          (revision.workspace_id, revision.factory_id, revision.id)
      );
    agent_id := (definition#>>'{implementationAgent,agentId}')::uuid;
    repository_id := (definition->>'repositoryId')::uuid;
    pipeline_id := (definition->>'pipelineId')::uuid;
    if definition ? 'executionGrant' and definition ? 'credentialBindingId' and agent_id is not null
      and (session_github_repository_id is null or session_github_repository_id = repository_id)
      and (selected_pipeline_id is null or selected_pipeline_id = pipeline_id)
      and (selected_stage_ids is null or selected_stage_ids =
        internal.read_factory_definition_stage_ids(target_workspace_id, pipeline_id, definition)) then
      approved := internal.resolve_definition_execution_grant(target_workspace_id, actual_factory_id,
        definition, repository_id, (definition->>'executionPolicyRevisionId')::uuid);
      operation_actor := row(target_workspace_id, actual_factory_id, creator_member_id, null, null,
        approved.id, approved.version, repository_id, null)::internal.session_mutation_actor;
      intent := jsonb_build_object('title', btrim(session_title, E' \t\r\n'), 'prompt', btrim(session_prompt_md, E' \t\r\n'),
        'agentId', agent_id, 'repositoryId', repository_id, 'draftSpecification', draft_specification);
      if selection is not null then
        intent := intent || jsonb_build_object('workflowSelection', selection);
      end if;
      if auto_approve_plan_stage then
        intent := intent || jsonb_build_object('autoApprovePlanStage', true);
      end if;
      if browser_only_input then
        intent := intent || jsonb_build_object('browserRequestHash',target_request_hash);
      end if;
      prior := internal.find_session_mutation_receipt(operation_actor, 'create', target_request_id, intent);
      if prior is not null then
        insert into internal.session_creation_requests(workspace_id, creator_member_id, request_id, request_hash,
          session_id, job_id, run_id)
        values (target_workspace_id, creator_member_id, target_request_id, target_request_hash,
          (prior->>'sessionId')::uuid, (prior->>'jobId')::uuid, (prior->>'runId')::uuid);
        return query select (prior->>'sessionId')::uuid, (prior->>'sessionNumber')::integer, prior->>'workspaceSlug',
          (prior->>'jobId')::uuid, (prior->>'runId')::uuid;
        return;
      end if;
    end if;
  end if;

  if intent is not null then
    if attachment_count > 0 then
      if attachment_count > 5 then
        raise exception 'A session may include at most five image attachments' using errcode='22023';
      end if;
      if attachment_count <> (select count(distinct id) from unnest(session_attachment_ids) attachment(id)) then
        raise exception 'Session attachment ids must be unique and non-null' using errcode='22023';
      end if;
      perform internal.lock_factory_session_creation_attachments(target_workspace_id, creator_member_id, session_attachment_ids);
    end if;
    select * into strict accepted from internal.create_attributed_session(
      target_workspace_id, creator_member_id, intent->>'title', intent->>'prompt', agent_model_provider, agent_model_name,
      session_linear_issue_id=>session_linear_issue_id, session_linear_issue_url=>session_linear_issue_url,
      session_github_repository_id=>repository_id, selected_pipeline_id=>selected_pipeline_id, selected_stage_ids=>selected_stage_ids,
      p_actor=>operation_actor, p_expected_agent_id=>agent_id, p_expected_definition_digest=>expected_factory_definition_digest);
    if attachment_count > 0 then
      update public.session_attachments attachment
      set session_id = accepted.session_id, position = requested.ordinality, status = 'attached',
        expires_at = null, delete_claimed_at = null, attached_at = now()
      from unnest(session_attachment_ids) with ordinality requested(id, ordinality)
      where attachment.id = requested.id and attachment.workspace_id = target_workspace_id
        and attachment.uploaded_by_member_id = creator_member_id and attachment.status = 'ready' and attachment.session_id is null;
      get diagnostics bound_attachment_count = row_count;
      if bound_attachment_count <> attachment_count then
        raise exception 'Session attachments could not be bound atomically' using errcode='P0004';
      end if;
    end if;
    insert into internal.session_creation_requests(workspace_id, creator_member_id, request_id, request_hash, session_id, job_id, run_id)
    values (target_workspace_id, creator_member_id, target_request_id, target_request_hash,
      accepted.session_id, accepted.job_id, accepted.run_id);
  else
    if receipt_exists then
      raise exception 'The session request identity was already used for different input.' using errcode = 'P0005';
    end if;
    if selection is not null then
      raise exception 'The selected workflow requires the confirmed factory admission.' using errcode='PT409';
    end if;
    select * into strict accepted from internal.create_session_command_once(
      target_workspace_id, creator_member_id, target_request_id, target_request_hash, expected_factory_definition_digest,
      session_title, session_prompt_md, agent_model_provider, agent_model_name, session_attachment_ids,
      session_linear_issue_id, session_linear_issue_url, session_github_repository_id, selected_pipeline_id,
      selected_stage_ids, source_session_id, target_factory_id);
    operation_actor := internal.session_mutation_human_actor(target_workspace_id, actual_factory_id, creator_member_id, accepted.session_id);
    intent := jsonb_build_object('browserRequestHash', target_request_hash);
  end if;
  if selection is not null then
    perform internal.bind_factory_workflow_intake_selection(target_workspace_id, actual_factory_id,
      accepted.session_id, selection);
  elsif draft_specification then
    select session.* into strict admitted from public.sessions session where session.id = accepted.session_id;
    perform internal.pin_session_specification_stage(admitted);
  end if;
  if auto_approve_plan_stage then
    select session.* into strict admitted from public.sessions session where session.id = accepted.session_id;
    perform internal.pin_session_auto_approve_plan_stage(admitted, creator_member_id);
  end if;
  perform internal.record_session_mutation_receipt(operation_actor, 'create', target_request_id, intent, accepted.session_id,
    jsonb_build_object('jobId', accepted.job_id, 'runId', accepted.run_id));
  return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
end;
$$;

revoke all on function public.create_session_command_once(
  uuid,uuid,uuid,text,text,text,text,text,text,uuid[],text,text,uuid,uuid,uuid[],uuid,uuid,boolean,jsonb,boolean),
  public.find_session_creation_command(uuid,uuid,uuid,text,uuid,uuid,boolean,jsonb,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.create_session_command_once(
  uuid,uuid,uuid,text,text,text,text,text,text,uuid[],text,text,uuid,uuid,uuid[],uuid,uuid,boolean,jsonb,boolean),
  public.find_session_creation_command(uuid,uuid,uuid,text,uuid,uuid,boolean,jsonb,boolean)
  to service_role;

create or replace function public.get_session_detail_page(target_workspace_slug text, target_session_number integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  detail jsonb;
  specification_stage uuid;
  auto_approve_plan_stage uuid;
  monitoring jsonb;
  resolved_session_id uuid;
begin
  detail := internal.get_session_detail_page(target_workspace_slug, target_session_number);
  resolved_session_id := (detail#>>'{session,id}')::uuid;
  if resolved_session_id is null then return detail; end if;
  select session.specification_stage_id, session.auto_approve_plan_stage_id
    into specification_stage, auto_approve_plan_stage
  from public.sessions session
  where session.id = resolved_session_id and session.execution_purpose = 'production';
  if not found then return null; end if;
  detail := jsonb_set(detail, '{session,specificationStageId}', coalesce(to_jsonb(specification_stage), 'null'::jsonb));
  detail := jsonb_set(detail, '{session,autoApprovePlanStageId}', coalesce(to_jsonb(auto_approve_plan_stage), 'null'::jsonb));
  monitoring := internal.read_factory_monitoring_incident(resolved_session_id);
  if monitoring is not null then detail := jsonb_set(detail, '{session,monitoring}', monitoring); end if;
  return detail;
end;
$$;
revoke all on function public.get_session_detail_page(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.get_session_detail_page(text, integer) to authenticated;
CREATE OR REPLACE FUNCTION public.create_session_command_with_routing_override(target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text, expected_factory_definition_digest text, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_attachment_ids uuid[], p_routing_override jsonb, session_linear_issue_id text DEFAULT NULL::text, session_linear_issue_url text DEFAULT NULL::text, session_github_repository_id uuid DEFAULT NULL::uuid, selected_pipeline_id uuid DEFAULT NULL::uuid, selected_stage_ids uuid[] DEFAULT NULL::uuid[], source_session_id uuid DEFAULT NULL::uuid, target_factory_id uuid DEFAULT NULL::uuid, draft_specification boolean DEFAULT false, auto_approve_plan_stage boolean DEFAULT false)
 RETURNS TABLE(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actual_factory_id uuid;
  prior public.session_factory_routing_overrides;
  accepted record;
  owner public.sessions;
  admission public.session_factory_admission_inputs;
  reviewed public.factory_routing_activations;
  canary public.factory_routing_canaries;
  reserved_session_id uuid;
  expected_activation bigint;
  selected_rule_id uuid;
  selected_target text := p_routing_override->>'target';
  override_reason text := btrim(p_routing_override->>'reason', E' \t\r\n');
  workflow jsonb;
  rule jsonb;
  configuration jsonb;
  checked record;
  execution jsonb;
  selected_stage_id uuid;
  stage_decision public.session_factory_stage_routing_decisions;
  admitted boolean;
  routed_decision jsonb;
  routed_canary_id uuid;
  routed_canary_eligible boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  if jsonb_typeof(p_routing_override) is distinct from 'object'
    or jsonb_typeof(p_routing_override->'expectedActivationNumber') is distinct from 'number'
    or not coalesce(pg_input_is_valid(p_routing_override->>'expectedActivationNumber', 'bigint'), false)
    or not coalesce(pg_input_is_valid(p_routing_override->>'ruleId', 'uuid'), false)
    or not coalesce(selected_target in ('primary', 'rule_fallback'), false)
    or jsonb_typeof(p_routing_override->'reason') is distinct from 'string'
    or not coalesce(length(override_reason) between 1 and 500, false)
    or (select count(*) from jsonb_object_keys(p_routing_override)) <> (case when p_routing_override ? 'stageId' then 5 else 4 end)
    or (p_routing_override ? 'stageId' and not coalesce(jsonb_typeof(p_routing_override->'stageId') = 'string'
      and pg_input_is_valid(p_routing_override->>'stageId', 'uuid'), false)) then
    raise exception 'Select a reviewed task route and provide an override reason.' using errcode = '22023';
  end if;
  expected_activation := (p_routing_override->>'expectedActivationNumber')::bigint;
  selected_rule_id := (p_routing_override->>'ruleId')::uuid;
  -- A stage-scoped (version 2) policy routes each stage: its override names one routed stage.
  selected_stage_id := (p_routing_override->>'stageId')::uuid;
  if expected_activation <= 0 then
    raise exception 'A reviewed activation is required for a routing override.' using errcode = '22023';
  end if;
  if auto_approve_plan_stage is null then
    raise exception 'Invalid plan auto-approval option.' using errcode = '22023';
  end if;
  if source_session_id is not null or draft_specification is distinct from false then
    raise exception 'A routing override requires a new task without a draft specification.' using errcode = '22023';
  end if;

  perform internal.assert_workspace_accepts_work(target_workspace_id);
  select factory.id into actual_factory_id from public.factories factory
  where factory.workspace_id = target_workspace_id
    and case when target_factory_id is null then factory.is_default else factory.id = target_factory_id end;
  if not found then raise exception 'The active factory changed.' using errcode = 'P0003'; end if;
  perform internal.assert_session_mutation_human_access(target_workspace_id, actual_factory_id, creator_member_id);
  perform internal.lock_session_mutation_key(target_workspace_id, actual_factory_id, 'create', target_request_id);
  select * into accepted from public.find_session_creation_command(target_workspace_id, creator_member_id,
    target_request_id, target_request_hash, actual_factory_id, source_session_id, draft_specification,
    null, auto_approve_plan_stage);
  if found then
    select * into prior from public.session_factory_routing_overrides stored
    where (stored.workspace_id, stored.factory_id, stored.session_id) =
      (target_workspace_id, actual_factory_id, accepted.session_id)
      and stored.stage_id is not distinct from selected_stage_id;
    if not found or (prior.activation_number, prior.rule_id, prior.target, prior.actor_member_id, prior.reason) is distinct from
      (expected_activation, selected_rule_id, selected_target, creator_member_id, override_reason) then
      raise exception 'This creation request was already used for different routing input.' using errcode = 'P0005';
    end if;
    return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
    return;
  end if;
  perform 1 from public.workspace_members member
  where (member.workspace_id, member.id) = (target_workspace_id, creator_member_id)
    and member.kind = 'human' and member.is_active and member.role in ('owner', 'admin') for share;
  if not found then raise exception 'An active workspace manager must authorize a routing override.' using errcode = '42501'; end if;
  if exists (select 1 from internal.session_mutation_receipts receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.operation, receipt.request_id) =
      (target_workspace_id, actual_factory_id, 'create', target_request_id)) then
    raise exception 'This creation request was already used for different routing input.' using errcode = 'P0005';
  end if;
  select review.* into reviewed from public.factory_routing_activations review
  where (review.workspace_id, review.factory_id, review.activation_number, review.draft_digest) =
    (target_workspace_id, actual_factory_id, expected_activation, expected_factory_definition_digest)
    and review.activation_number = (select max(activation.activation_number) from public.factory_definition_activations activation
      where (activation.workspace_id, activation.factory_id) = (target_workspace_id, actual_factory_id));
  if not found then raise exception 'The reviewed routing activation changed. Reload before retrying.' using errcode = 'PT409'; end if;

  -- Match the requested option against the original workflow even when the
  -- session will be assigned a different execution profile for the control.
  select revision.definition_json::jsonb into strict workflow
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (reviewed.workspace_id, reviewed.factory_id, reviewed.revision_id, reviewed.draft_digest);
  if workflow#>'{modelRouting,version}' = '2'::jsonb and selected_stage_id is null then
    raise exception 'Select the routed stage this override applies to.' using errcode = '22023';
  elsif workflow#>'{modelRouting,version}' is distinct from '2'::jsonb and selected_stage_id is not null then
    raise exception 'A session-wide routing override cannot select a stage.' using errcode = '22023';
  end if;
  select entry.value into rule from jsonb_array_elements(workflow#>'{modelRouting,rules}') entry(value)
  where entry.value->>'id' = selected_rule_id::text;
  configuration := case selected_target when 'primary' then rule->'configuration' else rule#>'{onUnavailable,configuration}' end;
  if configuration is null or not reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
    'ruleId', selected_rule_id, 'target', selected_target, 'configuration', configuration)) then
    raise exception 'The routing override is outside the reviewed choices for this task.' using errcode = 'PT422';
  end if;

  select * into canary from public.factory_routing_canaries designation
  where (designation.workspace_id, designation.factory_id, designation.activation_number, designation.candidate_revision_id) =
    (reviewed.workspace_id, reviewed.factory_id, reviewed.activation_number, reviewed.revision_id);
  if found then
    if rule->>'taskClassId' is distinct from canary.task_class_id::text then
      raise exception 'The reviewed routing rule does not apply to the admitted task class.' using errcode = 'PT422';
    end if;
    insert into internal.factory_routing_canary_override_requests(transaction_id, request_id, workspace_id, factory_id,
      canary_id, activation_number, revision_id, actor_member_id, rule_id, task_class_id)
    values (pg_current_xact_id(), target_request_id, target_workspace_id, actual_factory_id,
      canary.id, expected_activation, reviewed.revision_id, creator_member_id, selected_rule_id, canary.task_class_id);
  end if;
  select * into strict accepted from public.create_session_command_once(
    target_workspace_id, creator_member_id, target_request_id, target_request_hash, expected_factory_definition_digest,
    session_title, session_prompt_md, agent_model_provider, agent_model_name, session_attachment_ids,
    session_linear_issue_id, session_linear_issue_url, session_github_repository_id, selected_pipeline_id,
    selected_stage_ids, source_session_id, actual_factory_id, draft_specification,
    null, auto_approve_plan_stage
  );
  if canary.id is not null then
    delete from internal.factory_routing_canary_override_requests pending
    where (pending.transaction_id, pending.request_id) = (pg_current_xact_id(), target_request_id)
    returning pending.session_id into reserved_session_id;
    if not found or reserved_session_id is distinct from accepted.session_id then
      raise exception 'The routing override does not match the admitted canary task.' using errcode = 'PT422';
    end if;
  end if;
  select * into strict owner from public.sessions session
  where (session.workspace_id, session.factory_id, session.id) = (target_workspace_id, actual_factory_id, accepted.session_id);
  select * into admission from public.session_factory_admission_inputs receipt
  where (receipt.workspace_id, receipt.factory_id, receipt.session_id, receipt.activation_number, receipt.definition_revision_id) =
    (owner.workspace_id, owner.factory_id, owner.id, expected_activation, reviewed.revision_id)
    and receipt.invoking_actor_member_id = creator_member_id
    and receipt.invoking_actor_service_principal_id is null;
  admitted := found;
  routed_decision := admission.routing_decision;
  routed_canary_id := admission.routing_canary_id;
  routed_canary_eligible := admission.routing_canary_eligible;
  if admitted and admission.routing_scope = 'stage' then
    -- Stage scope: the selected stage's decision carries the receipt and the assignment.
    select * into stage_decision from public.session_factory_stage_routing_decisions decision
    where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number, decision.stage_id) =
      (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number, selected_stage_id);
    routed_decision := stage_decision.decision;
    routed_canary_id := stage_decision.canary_id;
    routed_canary_eligible := stage_decision.canary_eligible;
    -- Version 1 refuses an escalated task even with an override. A stage that
    -- escalated is refused the same way, with its recorded reason.
    if routed_decision->>'ruleId' = selected_rule_id::text
      and routed_decision->>'disposition' is distinct from 'selected'
      and routed_canary_eligible is distinct from true then
      raise exception 'The reviewed routing policy escalated this task (%)',
        coalesce(routed_decision->>'reason', 'invalid_policy') using errcode = 'PT422';
    end if;
  end if;
  if not admitted or routed_decision->>'ruleId' is distinct from selected_rule_id::text
    or (routed_canary_id is null and routed_decision->>'mode' is distinct from 'active')
    or (routed_canary_id is not null and routed_canary_eligible is distinct from true) then
    raise exception 'The reviewed routing rule does not apply to the admitted task class.' using errcode = 'PT422';
  end if;
  select * into checked from internal.check_factory_model_routing_target(admission, owner, configuration, rule->'constraints',
    stage_decision.stage_slug);
  if checked.reason is not null or checked.benchmark_candidate_key is null then
    raise exception 'The reviewed override target is unavailable (%)', coalesce(checked.reason,'configuration_unavailable')
      using errcode = 'PT422';
  end if;
  execution := internal.make_factory_routing_execution(admission, workflow, configuration, checked.benchmark_candidate_key);
  insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number,
    rule_id, target, actor_member_id, reason, routing_execution, stage_id)
  values (owner.id, owner.workspace_id, owner.factory_id, expected_activation,
    selected_rule_id, selected_target, creator_member_id, override_reason, execution, selected_stage_id);
  -- The shared creation transaction has yet to release this job to a worker.
  -- A later stage's override applies when that stage is queued.
  if selected_stage_id is null or selected_stage_id = admission.selected_stage_ids[1] then
    update public.agent_runs run
    set model_provider = configuration->>'harness', model_name = execution->>'modelName'
    where (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.status) =
      (owner.workspace_id, owner.id, accepted.run_id, accepted.job_id, 'queued')
      and run.attempt_count is null;
    if not found then raise exception 'A routing override requires an unstarted task.' using errcode = 'PT409'; end if;
  end if;
  return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
end;
$function$;

revoke all on function public.create_session_command_with_routing_override(
  uuid,uuid,uuid,text,text,text,text,text,text,uuid[],jsonb,text,text,uuid,uuid,uuid[],uuid,uuid,boolean,boolean
) from public, anon, authenticated, service_role;
grant execute on function public.create_session_command_with_routing_override(
  uuid,uuid,uuid,text,text,text,text,text,text,uuid[],jsonb,text,text,uuid,uuid,uuid[],uuid,uuid,boolean,boolean
) to service_role;
