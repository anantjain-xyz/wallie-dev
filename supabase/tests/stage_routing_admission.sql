begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- Version 2 routing policies decide per stage. These tests admit sessions
-- through the real write path and prove version 1 admission unchanged.

-- The bodies before stage-scoped admission, verbatim from the database.
create temp table legacy_bodies(name text primary key, body text not null);
insert into legacy_bodies values ('internal.resolve_factory_model_routing_policy(jsonb,session_factory_admission_inputs,sessions,text)', $legacy$CREATE OR REPLACE FUNCTION internal.resolve_factory_model_routing_policy(policy jsonb, admission session_factory_admission_inputs, session_row sessions, task_class_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  matching_classes jsonb;
  matching_rules jsonb;
  task_class_id text;
  rule jsonb;
  configuration jsonb;
  constraints jsonb;
  prefix jsonb;
  decision record;
  source text;
  reason text;
  initial_reason text;
begin
  if policy is null then return null; end if;

  if policy->'version' is distinct from '1'::jsonb
    or jsonb_typeof(policy->'taskClasses') is distinct from 'array'
    or jsonb_typeof(policy->'rules') is distinct from 'array' then
    reason := 'invalid_policy';
  else
    select jsonb_agg(entry) into matching_classes
    from jsonb_array_elements(policy->'taskClasses') as classes(entry)
    where entry->>'slug' = task_class_slug;
    if jsonb_array_length(matching_classes) > 1 then
      reason := 'ambiguous_class';
    else
      task_class_id := matching_classes->0->>'id';
      select jsonb_agg(entry) into matching_rules
      from jsonb_array_elements(policy->'rules') as rules(entry)
      where entry->>'taskClassId' = task_class_id;
      if jsonb_array_length(matching_rules) > 1 then
        reason := 'ambiguous_rule';
      else
        rule := matching_rules->0;
      end if;
    end if;
  end if;
  prefix := jsonb_build_object('version', 1, 'taskClassSlug', task_class_slug,
    'taskClassId', task_class_id, 'ruleId', rule->>'id');

  if reason is null and rule is null then
    reason := case when task_class_id is null then 'unmatched_class' else 'no_rule' end;
    if policy#>>'{onUnmatched,kind}' = 'fallback' then
      configuration := policy#>'{onUnmatched,configuration}';
      constraints := policy#>'{onUnmatched,constraints}';
      source := 'unmatched_fallback';
      initial_reason := reason;
    end if;
  elsif reason is null then
    configuration := rule->'configuration';
    constraints := rule->'constraints';
    source := 'primary';
  end if;

  if configuration is not null then
    select * into decision from internal.check_factory_model_routing_target(admission, session_row, configuration, constraints);
    reason := decision.reason;
    if reason is not null and source = 'primary' and rule#>>'{onUnavailable,kind}' = 'fallback' then
      initial_reason := reason;
      configuration := rule#>'{onUnavailable,configuration}';
      source := 'rule_fallback';
      select * into decision from internal.check_factory_model_routing_target(admission, session_row, configuration, constraints);
      reason := decision.reason;
    end if;
    if reason is null then
      return prefix || jsonb_build_object('disposition', 'selected', 'source', source, 'reason', 'qualified',
        'configuration', configuration, 'benchmarkCandidateKey', decision.benchmark_candidate_key,
        'initialReason', initial_reason);
    end if;
  end if;
  return prefix || jsonb_build_object('disposition', 'escalated', 'source', null, 'reason', coalesce(reason, 'invalid_policy'),
    'configuration', null, 'benchmarkCandidateKey', null, 'initialReason', initial_reason);
end;
$function$
$legacy$);
insert into legacy_bodies values ('internal.pin_session_model_routing_admission()', $legacy$CREATE OR REPLACE FUNCTION internal.pin_session_model_routing_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  owner public.sessions;
  definition jsonb;
  task_class_slug text;
  reviewed public.factory_routing_activations;
  canary public.factory_routing_canaries;
  has_override_request boolean := false;
begin
  new.routing_decision := null;
  new.routing_execution := null;
  new.routing_canary_id := null;
  new.routing_canary_arm := null;
  new.routing_canary_eligible := null;
  new.routing_canary_bucket := null;
  new.routing_canary_baseline_execution := null;
  select session.* into owner from public.sessions session
  where (session.id, session.workspace_id, session.factory_id, session.factory_definition_revision_id) =
    (new.session_id, new.workspace_id, new.factory_id, new.definition_revision_id)
    and session.execution_purpose = 'production' and session.execute_pinned_definition;
  if not found then return new; end if;
  definition := internal.pinned_session_execution_definition(owner);
  if not (definition ? 'modelRouting') then return new; end if;
  select stage.value->>'slug' into task_class_slug
  from jsonb_array_elements(definition->'stages') stage(value)
  where stage.value->>'id' = new.selected_stage_ids[1]::text;
  new.routing_decision := internal.resolve_factory_model_routing(new, owner, task_class_slug);
  select * into reviewed from public.factory_routing_activations activation
  where (activation.workspace_id, activation.factory_id, activation.activation_number, activation.revision_id, activation.draft_digest) =
    (new.workspace_id, new.factory_id, new.activation_number, new.definition_revision_id, new.definition_digest);
  if not found then return new; end if;
  select * into canary from public.factory_routing_canaries designation
  where (designation.workspace_id, designation.factory_id, designation.activation_number, designation.candidate_revision_id) =
    (new.workspace_id, new.factory_id, new.activation_number, new.definition_revision_id);
  if found then
    new.routing_canary_id := canary.id;
    new.routing_canary_eligible := task_class_slug is not distinct from canary.task_class_slug
      and new.routing_decision->>'taskClassId' is not distinct from canary.task_class_id::text;
    if new.routing_canary_eligible then
      new.routing_canary_bucket := internal.factory_routing_canary_bucket(canary, new.session_id);
      update internal.factory_routing_canary_override_requests pending set session_id = new.session_id
      where (pending.transaction_id, pending.workspace_id, pending.factory_id, pending.canary_id,
        pending.activation_number, pending.revision_id, pending.actor_member_id, pending.rule_id::text, pending.task_class_id)
        = (pg_current_xact_id(), new.workspace_id, new.factory_id, canary.id, new.activation_number, new.definition_revision_id,
          new.invoking_actor_member_id, new.routing_decision->>'ruleId', canary.task_class_id)
        and pending.session_id is null and new.invoking_actor_service_principal_id is null;
      has_override_request := found;
    end if;
    new.routing_canary_arm := case when new.routing_canary_bucket < canary.candidate_bps then 'candidate' else 'baseline' end;
    if new.routing_canary_arm = 'baseline' then
      if not has_override_request then
        new.routing_canary_baseline_execution := internal.make_factory_routing_canary_baseline(
          canary, new, owner, definition, task_class_slug);
      end if;
      return new;
    end if;
  end if;
  if new.routing_decision->>'disposition' is distinct from 'selected'
    or not reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
      'ruleId', new.routing_decision->'ruleId', 'target', new.routing_decision->'source',
      'configuration', new.routing_decision->'configuration')) then
    raise exception 'The reviewed routing policy escalated this task (%)', coalesce(new.routing_decision->>'reason', 'invalid_policy')
      using errcode = 'PT422';
  end if;
  new.routing_execution := internal.make_factory_routing_execution(new, definition,
    new.routing_decision->'configuration', new.routing_decision->>'benchmarkCandidateKey');
  new.routing_decision := jsonb_set(new.routing_decision, '{mode}', '"active"');
  return new;
end;
$function$
$legacy$);
insert into legacy_bodies values ('internal.effective_factory_routing_execution(uuid,uuid,uuid,uuid)', $legacy$CREATE OR REPLACE FUNCTION internal.effective_factory_routing_execution(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid, p_stage_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select case when admission.routing_scope = 'stage' then (
      select coalesce(
        case when override.stage_id = decision.stage_id then override.routing_execution end,
        decision.execution, decision.canary_baseline_execution)
      from public.session_factory_stage_routing_decisions decision
      where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number) =
          (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number)
        and decision.stage_id = coalesce(p_stage_id, (select owner.current_stage_id from public.sessions owner
          where (owner.id, owner.workspace_id) = (admission.session_id, admission.workspace_id))))
    else coalesce(case when override.stage_id is null then override.routing_execution end,
      admission.routing_execution, admission.routing_canary_baseline_execution)
  end
  from public.session_factory_admission_inputs admission
  left join public.session_factory_routing_overrides override
    on (override.workspace_id, override.factory_id, override.session_id, override.activation_number) =
       (admission.workspace_id, admission.factory_id, admission.session_id, admission.activation_number)
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_workspace_id, p_factory_id, p_session_id)
$function$
$legacy$);
insert into legacy_bodies values ('public.create_session_command_with_routing_override(uuid,uuid,uuid,text,text,text,text,text,text,uuid[],jsonb,text,text,uuid,uuid,uuid[],uuid,uuid,boolean)', $legacy$CREATE OR REPLACE FUNCTION public.create_session_command_with_routing_override(target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text, expected_factory_definition_digest text, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_attachment_ids uuid[], p_routing_override jsonb, session_linear_issue_id text DEFAULT NULL::text, session_linear_issue_url text DEFAULT NULL::text, session_github_repository_id uuid DEFAULT NULL::uuid, selected_pipeline_id uuid DEFAULT NULL::uuid, selected_stage_ids uuid[] DEFAULT NULL::uuid[], source_session_id uuid DEFAULT NULL::uuid, target_factory_id uuid DEFAULT NULL::uuid, draft_specification boolean DEFAULT false)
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
begin
  perform internal.assert_checkpoint_publication_service();
  if jsonb_typeof(p_routing_override) is distinct from 'object'
    or jsonb_typeof(p_routing_override->'expectedActivationNumber') is distinct from 'number'
    or not coalesce(pg_input_is_valid(p_routing_override->>'expectedActivationNumber', 'bigint'), false)
    or not coalesce(pg_input_is_valid(p_routing_override->>'ruleId', 'uuid'), false)
    or not coalesce(selected_target in ('primary', 'rule_fallback'), false)
    or jsonb_typeof(p_routing_override->'reason') is distinct from 'string'
    or not coalesce(length(override_reason) between 1 and 500, false)
    or (select count(*) from jsonb_object_keys(p_routing_override)) <> 4 then
    raise exception 'Select a reviewed task route and provide an override reason.' using errcode = '22023';
  end if;
  expected_activation := (p_routing_override->>'expectedActivationNumber')::bigint;
  selected_rule_id := (p_routing_override->>'ruleId')::uuid;
  if expected_activation <= 0 then
    raise exception 'A reviewed activation is required for a routing override.' using errcode = '22023';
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
    target_request_id, target_request_hash, actual_factory_id, source_session_id, draft_specification);
  if found then
    select * into prior from public.session_factory_routing_overrides stored
    where (stored.workspace_id, stored.factory_id, stored.session_id) =
      (target_workspace_id, actual_factory_id, accepted.session_id);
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
    selected_stage_ids, source_session_id, actual_factory_id, draft_specification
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
  if not found or admission.routing_decision->>'ruleId' is distinct from selected_rule_id::text
    or (admission.routing_canary_id is null and admission.routing_decision->>'mode' is distinct from 'active')
    or (admission.routing_canary_id is not null and admission.routing_canary_eligible is distinct from true) then
    raise exception 'The reviewed routing rule does not apply to the admitted task class.' using errcode = 'PT422';
  end if;
  select * into checked from internal.check_factory_model_routing_target(admission, owner, configuration, rule->'constraints');
  if checked.reason is not null or checked.benchmark_candidate_key is null then
    raise exception 'The reviewed override target is unavailable (%)', coalesce(checked.reason,'configuration_unavailable')
      using errcode = 'PT422';
  end if;
  execution := internal.make_factory_routing_execution(admission, workflow, configuration, checked.benchmark_candidate_key);
  insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number,
    rule_id, target, actor_member_id, reason, routing_execution)
  values (owner.id, owner.workspace_id, owner.factory_id, expected_activation,
    selected_rule_id, selected_target, creator_member_id, override_reason, execution);
  -- The shared creation transaction has yet to release this job to a worker.
  update public.agent_runs run
  set model_provider = configuration->>'harness', model_name = execution->>'modelName'
  where (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.status) =
    (owner.workspace_id, owner.id, accepted.run_id, accepted.job_id, 'queued')
    and run.attempt_count is null;
  if not found then raise exception 'A routing override requires an unstarted task.' using errcode = 'PT409'; end if;
  return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
end;
$function$
$legacy$);
create function pg_temp.legacy_resolve_policy(policy jsonb, admission session_factory_admission_inputs, session_row sessions, task_class_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  matching_classes jsonb;
  matching_rules jsonb;
  task_class_id text;
  rule jsonb;
  configuration jsonb;
  constraints jsonb;
  prefix jsonb;
  decision record;
  source text;
  reason text;
  initial_reason text;
begin
  if policy is null then return null; end if;

  if policy->'version' is distinct from '1'::jsonb
    or jsonb_typeof(policy->'taskClasses') is distinct from 'array'
    or jsonb_typeof(policy->'rules') is distinct from 'array' then
    reason := 'invalid_policy';
  else
    select jsonb_agg(entry) into matching_classes
    from jsonb_array_elements(policy->'taskClasses') as classes(entry)
    where entry->>'slug' = task_class_slug;
    if jsonb_array_length(matching_classes) > 1 then
      reason := 'ambiguous_class';
    else
      task_class_id := matching_classes->0->>'id';
      select jsonb_agg(entry) into matching_rules
      from jsonb_array_elements(policy->'rules') as rules(entry)
      where entry->>'taskClassId' = task_class_id;
      if jsonb_array_length(matching_rules) > 1 then
        reason := 'ambiguous_rule';
      else
        rule := matching_rules->0;
      end if;
    end if;
  end if;
  prefix := jsonb_build_object('version', 1, 'taskClassSlug', task_class_slug,
    'taskClassId', task_class_id, 'ruleId', rule->>'id');

  if reason is null and rule is null then
    reason := case when task_class_id is null then 'unmatched_class' else 'no_rule' end;
    if policy#>>'{onUnmatched,kind}' = 'fallback' then
      configuration := policy#>'{onUnmatched,configuration}';
      constraints := policy#>'{onUnmatched,constraints}';
      source := 'unmatched_fallback';
      initial_reason := reason;
    end if;
  elsif reason is null then
    configuration := rule->'configuration';
    constraints := rule->'constraints';
    source := 'primary';
  end if;

  if configuration is not null then
    select * into decision from internal.check_factory_model_routing_target(admission, session_row, configuration, constraints);
    reason := decision.reason;
    if reason is not null and source = 'primary' and rule#>>'{onUnavailable,kind}' = 'fallback' then
      initial_reason := reason;
      configuration := rule#>'{onUnavailable,configuration}';
      source := 'rule_fallback';
      select * into decision from internal.check_factory_model_routing_target(admission, session_row, configuration, constraints);
      reason := decision.reason;
    end if;
    if reason is null then
      return prefix || jsonb_build_object('disposition', 'selected', 'source', source, 'reason', 'qualified',
        'configuration', configuration, 'benchmarkCandidateKey', decision.benchmark_candidate_key,
        'initialReason', initial_reason);
    end if;
  end if;
  return prefix || jsonb_build_object('disposition', 'escalated', 'source', null, 'reason', coalesce(reason, 'invalid_policy'),
    'configuration', null, 'benchmarkCandidateKey', null, 'initialReason', initial_reason);
end;
$function$;
create function pg_temp.legacy_effective(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid, p_stage_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select case when admission.routing_scope = 'stage' then (
      select coalesce(
        case when override.stage_id = decision.stage_id then override.routing_execution end,
        decision.execution, decision.canary_baseline_execution)
      from public.session_factory_stage_routing_decisions decision
      where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number) =
          (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number)
        and decision.stage_id = coalesce(p_stage_id, (select owner.current_stage_id from public.sessions owner
          where (owner.id, owner.workspace_id) = (admission.session_id, admission.workspace_id))))
    else coalesce(case when override.stage_id is null then override.routing_execution end,
      admission.routing_execution, admission.routing_canary_baseline_execution)
  end
  from public.session_factory_admission_inputs admission
  left join public.session_factory_routing_overrides override
    on (override.workspace_id, override.factory_id, override.session_id, override.activation_number) =
       (admission.workspace_id, admission.factory_id, admission.session_id, admission.activation_number)
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_workspace_id, p_factory_id, p_session_id)
$function$;

-- Tasks captured from runs of stage plan (two), build (one), a run without a
-- stage, and one task whose provenance has no stageSlug key at all although
-- its run was a plan run: matching reads the task's provenance, not the run.
-- Replay anchors every run to the fixture's only pipeline stage; the recorded
-- slug is what the run's stage was called when it ran.
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type, status, attempt_count,
  finished_at)
select pg_temp.live_id(600 + slot), pg_temp.live_id(11), pg_temp.live_id(44), pg_temp.live_id(41), slug, 'manual_run',
  'success', 1,
  clock_timestamp()
from (values (1, 'plan'), (2, 'plan'), (3, 'build'), (4, null), (5, 'plan')) source(slot, slug);
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, run_type,
  model_provider, model_name, status, attempt_count, finished_at)
select pg_temp.live_id(610 + slot), pg_temp.live_id(11), pg_temp.live_id(44), pg_temp.live_id(600 + slot),
  pg_temp.live_id(41), slug,
  'project', 'codex', 'gpt-4.1-2025-04-14', 'success', 1, clock_timestamp()
from (values (1, 'plan'), (2, 'plan'), (3, 'build'), (4, null), (5, 'plan')) source(slot, slug);
create temp table stage_tasks(slot integer primary key, task_id uuid, revision_id uuid);
insert into stage_tasks(slot, task_id, revision_id)
select slot, revision.task_id, revision.id from live_scope scope cross join generate_series(1, 4) slot
cross join lateral public.create_factory_benchmark_task(scope.workspace_id, scope.factory_id, scope.owner_id,
  pg_temp.live_id(610 + slot), 'Stage task ' || slot, 'Keep the frozen acceptance criteria.', '{}', 'eligible') revision;
insert into public.factory_benchmark_tasks(id, workspace_id, factory_id, source_run_id, source_session_id,
  source_provenance, created_by)
values (pg_temp.live_id(625), pg_temp.live_id(11), (select factory_id from live_scope), pg_temp.live_id(615),
  pg_temp.live_id(44), '{}', pg_temp.live_id(1));
insert into public.factory_benchmark_task_revisions(id, workspace_id, factory_id, task_id, revision_number, name,
  acceptance_criteria, tags, replay_eligibility, created_by)
values (pg_temp.live_id(635), pg_temp.live_id(11), (select factory_id from live_scope), pg_temp.live_id(625), 1,
  'Stage task 5', 'Keep the frozen acceptance criteria.', '{}', 'eligible', pg_temp.live_id(1));
insert into stage_tasks values (5, pg_temp.live_id(625), pg_temp.live_id(635));
insert into public.factory_benchmark_task_inputs(task_id, workspace_id, factory_id, source_run_id, source_session_id,
  source_job_id, source_attempt_count, definition_revision_id, repository_id, checkout_sha)
select task.task_id, pg_temp.live_id(11), scope.factory_id, pg_temp.live_id(610 + task.slot), pg_temp.live_id(44),
  pg_temp.live_id(600 + task.slot), 1, pg_temp.live_id(43), pg_temp.live_id(42), repeat('a', 40)
from stage_tasks task cross join live_scope scope;

create temp table stage_suite as
select suite.* from live_scope scope
cross join lateral public.save_factory_benchmark_suite_revision(scope.workspace_id, scope.factory_id, scope.owner_id,
  'Stage suite', 'regression', p_task_revision_ids => (select array_agg(revision_id order by slot) from stage_tasks)) suite;

create function pg_temp.freeze_stage(p_slot integer) returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment_axes_with_evaluation(
    scope.workspace_id, scope.factory_id, scope.owner_id, pg_temp.live_id(p_slot), suite.id, policy.id,
    jsonb_build_array(
      jsonb_build_object('definitionRevisionId', pg_temp.live_id(101), 'qualificationId', pg_temp.live_id(51), 'workerRuntime', 'workerd'),
      jsonb_build_object('definitionRevisionId', pg_temp.live_id(102), 'qualificationId', pg_temp.live_id(51), 'workerRuntime', 'workerd')),
    2, 211, 120000, jsonb_build_object('scorerRevisionIds', (select jsonb_agg(id) from frontier_scorer), 'budgetLimitUsd', 20))
  from live_scope scope cross join stage_suite suite cross join live_policy policy;
$$;
create function pg_temp.candidate(p_position integer)
returns public.factory_benchmark_experiment_candidates language sql as $$
  select candidate.* from public.factory_benchmark_experiment_candidates candidate join live_scope scope using (workspace_id, factory_id)
  where candidate.experiment_id = pg_temp.live_id(690) and candidate.comparison_position = p_position;
$$;

-- An unscheduled comparison names the canonical model key so its price can be
-- saved before the measured comparison freezes and pins it.
select pg_temp.freeze_stage(689);
select public.save_benchmark_model_price(scope.workspace_id, scope.owner_id, candidate.canonical_model_key, 0,
  '2.5', '10', 'Synthetic stage price', null)
from live_scope scope join public.factory_benchmark_experiment_candidates candidate using (workspace_id, factory_id)
where candidate.experiment_id = pg_temp.live_id(689) and candidate.comparison_position = 1;

update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';
select pg_temp.freeze_stage(690);
select isnt((pg_temp.candidate(1)).price_revision_id, null, 'the comparison pins the saved price');
select public.configure_factory_benchmark_live_schedule(scope.workspace_id, scope.factory_id, pg_temp.live_id(690),
  scope.owner_id, (key.receipt->>'id')::uuid, 0.2, 0.1, 50, 1, 20)
from live_scope scope cross join live_connection key;
-- Position 1 records no execution dollars, so its cost is priced from 40 input
-- and 12 output tokens: 40 x $2.50/M + 12 x $10/M = $0.00022. Position 2
-- records $0.14 measured. Every trial reports at least 50ms of wall time.
select pg_temp.frontier_execute(p_unpriced_position => 1, p_latency_floor_ms => 50) from generate_series(1, 20);
select public.reconcile_factory_benchmark_evaluations(100);

-- Verdicts and judge dollars per task stage: plan passes at $0.01, build passes
-- at $0.02, and both stageless tasks fail at $0.03.
create function pg_temp.stage_score() returns void language plpgsql as $$
declare
  claim record;
  stage text;
begin
  while true loop
    select * into claim from public.claim_factory_judge_job();
    if not found then exit; end if;
    select task.source_provenance->>'stageSlug' into stage
    from public.factory_scorer_sample_receipts sample
    join public.factory_benchmark_trials execution on execution.id = sample.benchmark_trial_id
    join public.factory_benchmark_task_revisions revision on revision.id = execution.task_revision_id
    join public.factory_benchmark_tasks task on task.id = revision.task_id
    where sample.id = claim.sample_receipt_id;
    if public.begin_factory_judge_invocation(claim.workspace_id, claim.factory_id, claim.job_id, claim.attempt_id,
      claim.lease_id, (select id from frontier_judge), repeat('f', 64), 'workerd')->>'status' is distinct from 'authorized'
    then raise exception 'Could not authorize the stage judge.'; end if;
    if not public.finish_factory_judge_invocation(claim.workspace_id, claim.factory_id, claim.job_id, claim.attempt_id,
      claim.lease_id, 'completed', jsonb_build_object('schemaVersion', 1,
        'status', case when stage is null then 'fail' else 'pass' end,
        'evidence', (select evidence from public.factory_scorer_sample_receipts where id = claim.sample_receipt_id),
        'score', jsonb_build_object('kind', 'boolean', 'value', stage is not null)),
      p_provider_model => 'openai/gpt-example', p_provider_name => 'OpenAI',
      p_cost_usd => case stage when 'plan' then 0.01 when 'build' then 0.02 else 0.03 end,
      p_cost_provenance => 'measured')
    then raise exception 'Could not retain the stage verdict.'; end if;
  end loop;
end;
$$;
select pg_temp.stage_score();

create function pg_temp.limits(p_floor integer, p_minimum integer, p_cost numeric, p_latency integer default null,
  p_confidence integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('qualityFloorBps', p_floor, 'minResolvedTrials', p_minimum, 'maxMeanCostUsd', p_cost,
    'maxLatencyMs', p_latency, 'minConfidenceBps', p_confidence);
$$;

-- Routing fixture ------------------------------------------------------------------------
--
-- Evidence above: plan tasks pass for both candidates (four trials each), build
-- tasks pass (two trials each), stageless tasks fail; no task belongs to ship.
-- The pinned workflow runs plan, build, review and ship. A version 2 policy
-- routes plan to candidate 1 and build to candidate 2 from their own stage
-- evidence; ship has a rule but no evidence; review matches no class.

insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
values (pg_temp.live_id(1), 'platform_api_key', 'stage-routing-admission-ciphertext');
create function pg_temp.configuration(p_position integer) returns jsonb language sql as $$
  select jsonb_build_object('agentId', revision.definition_json::jsonb#>>'{implementationAgent,agentId}',
    'definitionRevisionId', candidate.definition_revision_id, 'experimentId', candidate.experiment_id,
    'qualificationId', candidate.qualification_id, 'scorerRevisionId', (select id from frontier_scorer),
    'modelKey', candidate.canonical_model_key, 'harness', candidate.harness, 'workerRuntime', candidate.worker_runtime)
  from public.factory_benchmark_experiment_candidates candidate
  join public.factory_definition_revisions revision on revision.id = candidate.definition_revision_id
  where (candidate.experiment_id, candidate.comparison_position) = (pg_temp.live_id(690), p_position);
$$;
create function pg_temp.admission() returns public.session_factory_admission_inputs language sql as $$
  select jsonb_populate_record(null::public.session_factory_admission_inputs, jsonb_build_object(
    'workspace_id', workspace_id, 'factory_id', factory_id, 'github_repository_id', pg_temp.live_id(42),
    'credential_owner_member_id', pg_temp.live_id(21)))
  from live_scope;
$$;

insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, prompt_template_md) values
  (pg_temp.live_id(901), pg_temp.live_id(11), pg_temp.live_id(40), 2, 'plan', 'Plan', 'Plan the task.'),
  (pg_temp.live_id(902), pg_temp.live_id(11), pg_temp.live_id(40), 3, 'build', 'Build', 'Build the task.'),
  (pg_temp.live_id(903), pg_temp.live_id(11), pg_temp.live_id(40), 4, 'ship', 'Ship', 'Ship the task.');
create function pg_temp.stages(p_build_slug text default 'build') returns jsonb language sql immutable as $$
  select jsonb_build_array(
    jsonb_build_object('id', pg_temp.live_id(901), 'slug', 'plan'),
    jsonb_build_object('id', pg_temp.live_id(902), 'slug', p_build_slug),
    jsonb_build_object('id', pg_temp.live_id(41), 'slug', 'review'),
    jsonb_build_object('id', pg_temp.live_id(903), 'slug', 'ship'));
$$;
create function pg_temp.rule(p_slot integer, p_class integer, p_position integer, p_limits jsonb,
  p_fallback integer default null) returns jsonb language sql as $$
  select jsonb_build_object('id', pg_temp.live_id(p_slot), 'taskClassId', pg_temp.live_id(p_class),
    'configuration', pg_temp.configuration(p_position), 'constraints', p_limits,
    'onUnavailable', case when p_fallback is null then '{"kind":"escalate"}'::jsonb
      else jsonb_build_object('kind', 'fallback', 'configuration', pg_temp.configuration(p_fallback)) end);
$$;
create function pg_temp.policy(p_version integer, p_rules jsonb, p_unmatched jsonb default '{"kind":"escalate"}')
returns jsonb language sql immutable as $$
  select jsonb_build_object('version', p_version, 'taskClasses', jsonb_build_array(
      jsonb_build_object('id', pg_temp.live_id(711), 'slug', 'plan', 'name', 'Plan work'),
      jsonb_build_object('id', pg_temp.live_id(712), 'slug', 'build', 'name', 'Build work'),
      jsonb_build_object('id', pg_temp.live_id(713), 'slug', 'ship', 'name', 'Ship work')),
    'rules', p_rules, 'onUnmatched', p_unmatched);
$$;
-- Plan: candidate 1 on plan evidence (80% floor, three trials, priced cost).
-- Build: candidate 2 on build evidence, falling back to candidate 1.
-- Ship: no ship evidence for either candidate.
create function pg_temp.stage_rules() returns jsonb language sql as $$
  select jsonb_build_array(
    pg_temp.rule(721, 711, 1, pg_temp.limits(8000, 3, 0.011)),
    pg_temp.rule(722, 712, 2, pg_temp.limits(6000, 2, null), 1),
    pg_temp.rule(723, 713, 1, pg_temp.limits(6000, 2, null), 2));
$$;
create function pg_temp.pin(p_slot integer, p_policy jsonb, p_stages jsonb default pg_temp.stages()) returns void
language sql as $$
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.live_id(p_slot), base.workspace_id, base.factory_id, 1, body.text,
    encode(sha256(convert_to(body.text, 'UTF8')), 'hex'), base.created_by
  from public.factory_definition_revisions base
  cross join lateral (select (base.definition_json::jsonb || jsonb_build_object('stages', p_stages)
    || case when p_policy is null then '{}'::jsonb else jsonb_build_object('modelRouting', p_policy) end)::text) body(text)
  where base.id = pg_temp.live_id(43);
$$;
create function pg_temp.digest(p_slot integer) returns text language sql stable as $$
  select canonical_digest from public.factory_definition_revisions where id = pg_temp.live_id(p_slot);
$$;
create function pg_temp.activate(p_number bigint, p_slot integer) returns void language sql as $$
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  select workspace_id, factory_id, pg_temp.live_id(p_slot), p_number, owner_id from live_scope;
$$;
-- Every primary and fallback configuration of a policy is a reviewed target.
create function pg_temp.review(p_number bigint, p_slot integer) returns void language sql as $$
  select pg_temp.activate(p_number, p_slot);
  insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id,
    previous_activation_number, previous_revision_id, draft_id, draft_digest, benchmark_evidence_draft_id,
    reviewed_by_member_id, reviewed_targets)
  select scope.workspace_id, scope.factory_id, p_number, pg_temp.live_id(p_slot), nullif(p_number - 1, 0),
    (select revision_id from public.factory_definition_activations prior
      where (prior.workspace_id, prior.factory_id, prior.activation_number) = (scope.workspace_id, scope.factory_id, p_number - 1)),
    pg_temp.live_id(990), pg_temp.digest(p_slot), pg_temp.live_id(990), pg_temp.live_id(21),
    (select coalesce(jsonb_agg(jsonb_build_object('ruleId', target.rule_id, 'target', target.target,
      'configuration', target.configuration)), '[]'::jsonb)
     from public.factory_definition_revisions revision
     cross join lateral internal.factory_routing_policy_targets(revision.definition_json::jsonb->'modelRouting') target
     where revision.id = pg_temp.live_id(p_slot))
  from live_scope scope;
$$;
create function pg_temp.canary(p_number bigint, p_slot integer, p_bps integer) returns void language sql as $$
  insert into public.factory_routing_canaries(workspace_id, factory_id, activation_number, baseline_activation_number,
    candidate_revision_id, baseline_revision_id, task_class_id, task_class_slug, candidate_bps)
  select scope.workspace_id, scope.factory_id, p_number, p_number - 1, pg_temp.live_id(p_slot),
    (select revision_id from public.factory_definition_activations prior
      where (prior.workspace_id, prior.factory_id, prior.activation_number) = (scope.workspace_id, scope.factory_id, p_number - 1)),
    pg_temp.live_id(711), 'plan', p_bps
  from live_scope scope;
$$;

select public.set_git_continuity_release(true, revision, 'Stage routing admission fixture')
from public.get_git_continuity_release_state() where not enabled;
insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select pg_temp.live_id(11), max(number) from public.sessions where workspace_id = pg_temp.live_id(11)
on conflict(workspace_id) do update set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);

create temp table fixture_sessions(label text primary key, id uuid not null);
create function pg_temp.admit(p_label text) returns uuid language plpgsql as $$
declare created uuid;
begin
  select session.session_id into strict created from public.create_session_with_first_job(pg_temp.live_id(11),
    pg_temp.live_id(21), 'Stage routing ' || p_label, 'Route each stage.', 'codex', 'gpt-4.1-2025-04-14',
    session_github_repository_id => pg_temp.live_id(42), selected_pipeline_id => pg_temp.live_id(40)) session;
  insert into fixture_sessions values (p_label, created);
  return created;
end;
$$;
create function pg_temp.sid(p_label text) returns uuid language sql stable as $$
  select id from fixture_sessions where label = p_label
$$;
create function pg_temp.admission_of(p_label text) returns public.session_factory_admission_inputs language sql stable as $$
  select * from public.session_factory_admission_inputs where session_id = pg_temp.sid(p_label)
$$;
create function pg_temp.decision(p_label text, p_stage integer) returns public.session_factory_stage_routing_decisions
language sql stable as $$
  select * from public.session_factory_stage_routing_decisions
  where (session_id, stage_id) = (pg_temp.sid(p_label), pg_temp.live_id(p_stage))
$$;
create function pg_temp.routed_stages(p_label text) returns text[] language sql stable as $$
  select coalesce(array_agg(format('%s:%s:%s', stage_position, stage_slug, decision->>'disposition') order by stage_position),
    '{}') from public.session_factory_stage_routing_decisions where session_id = pg_temp.sid(p_label)
$$;
create function pg_temp.key(p_position integer) returns text language sql stable as $$
  select (pg_temp.candidate(p_position)).candidate_key
$$;
create function pg_temp.effective(p_label text, p_stage integer) returns jsonb language sql stable as $$
  select internal.effective_factory_routing_execution(scope.workspace_id, scope.factory_id, pg_temp.sid(p_label),
    pg_temp.live_id(p_stage)) from live_scope scope
$$;
create function pg_temp.runtime_source(p_label text, p_stage integer) returns text language sql stable as $$
  select internal.session_stage_runtime(s, pg_temp.live_id(p_stage))->>'source' from public.sessions s
  where s.id = pg_temp.sid(p_label)
$$;
create function pg_temp.first_run(p_label text) returns text language sql stable as $$
  select format('%s/%s/%s', run.model_provider, run.model_name, run.stage_id = pg_temp.live_id(901))
  from public.agent_runs run where run.session_id = pg_temp.sid(p_label) order by run.created_at limit 1
$$;
-- Leave each admitted first job queued but out of the way of later fixtures.
create function pg_temp.park(p_label text) returns void language sql as $$
  update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 day'
  where session_id = pg_temp.sid(p_label) and status = 'queued';
$$;

select pg_temp.pin(801, pg_temp.policy(2, pg_temp.stage_rules()));

-- Policy resolution -------------------------------------------------------------------------

create function pg_temp.resolve(p_policy jsonb, p_slug text) returns jsonb language sql as $$
  select internal.resolve_factory_model_routing_policy(p_policy, pg_temp.admission(), null::public.sessions, p_slug)
$$;
create function pg_temp.legacy_resolve(p_policy jsonb, p_slug text) returns jsonb language sql as $$
  select pg_temp.legacy_resolve_policy(p_policy, pg_temp.admission(), null::public.sessions, p_slug)
$$;
-- Version 1 policies over every outcome: whole-comparison evidence selects,
-- misses a floor, falls back, falls back to an unavailable target, has no rule,
-- has no class, falls back for an unmatched class, is ambiguous or invalid.
create temp table parity_policies(label text, policy jsonb);
insert into parity_policies
select 'selected primary', pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(6000, 3, null))))
union all select 'below the floor', pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(8000, 3, null))))
union all select 'fallback selected', pg_temp.policy(1, jsonb_build_array(
  jsonb_set(pg_temp.rule(731, 711, 1, pg_temp.limits(6000, 3, null), 2), '{configuration,workerRuntime}', '"node"')))
union all select 'fallback unavailable', pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(8000, 3, null), 2)))
union all select 'measured selected', pg_temp.policy(1, jsonb_build_array(pg_temp.rule(732, 712, 2, pg_temp.limits(6000, 3, 0.25))))
union all select 'unmatched fallback', pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(6000, 3, null))),
  jsonb_build_object('kind', 'fallback', 'configuration', pg_temp.configuration(2), 'constraints', pg_temp.limits(6000, 3, null)))
union all select 'ambiguous rule', pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(6000, 3, null)),
  pg_temp.rule(733, 711, 2, pg_temp.limits(6000, 3, null))))
union all select 'invalid', jsonb_build_object('version', 1, 'taskClasses', '{}'::jsonb, 'rules', '[]'::jsonb)
union all select 'stage rules', pg_temp.policy(1, pg_temp.stage_rules());
insert into parity_policies
select 'ambiguous class', jsonb_set(policy, '{taskClasses,1,slug}', '"plan"') from parity_policies where label = 'selected primary';

select is_empty($$select label, slug from parity_policies cross join unnest(array['plan', 'build', 'ship', 'review', null]) slug
    where pg_temp.resolve(policy, slug) is distinct from pg_temp.legacy_resolve(policy, slug)$$,
  'version 1: the resolver returns the previous decision for every policy and slug');
select is(array(select distinct coalesce(pg_temp.resolve(policy, 'plan')->>'source', '')
      || '/' || (pg_temp.resolve(policy, 'plan')->>'reason') from parity_policies order by 1),
  array['/ambiguous_class', '/ambiguous_rule', '/invalid_policy', '/no_rule', '/threshold_not_met', 'primary/qualified',
    'rule_fallback/qualified'],
  'version 1: the parity policies cover selection, fallback and each escalation for the plan slug');
select is((select pg_temp.resolve(policy, 'review')->>'source' from parity_policies where label = 'unmatched fallback'),
  'unmatched_fallback', 'version 1: the parity policies cover an unmatched fallback');

-- Version 2 checks each class against the evidence of its own stage.
select is(pg_temp.resolve(pg_temp.policy(1, pg_temp.stage_rules()), 'plan')->>'reason', 'threshold_not_met',
  'version 1 judges the plan rule on the whole comparison');
select is(pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules()), 'plan') - 'initialReason',
  jsonb_build_object('version', 1, 'taskClassSlug', 'plan', 'taskClassId', pg_temp.live_id(711),
    'ruleId', pg_temp.live_id(721), 'disposition', 'selected', 'source', 'primary', 'reason', 'qualified',
    'configuration', pg_temp.configuration(1), 'benchmarkCandidateKey', pg_temp.key(1)),
  'version 2 selects the plan rule from plan evidence, in the version 1 receipt format');
select is(pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules()), 'build')->>'benchmarkCandidateKey', pg_temp.key(2),
  'version 2 selects the build rule from build evidence');
select is(pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules()), 'ship')
    - array['version', 'taskClassSlug', 'taskClassId', 'ruleId'],
  '{"disposition":"escalated","source":null,"reason":"evidence_unavailable","configuration":null,
    "benchmarkCandidateKey":null,"initialReason":"evidence_unavailable"}'::jsonb,
  'version 2 escalates a stage without evidence after trying its fallback');
select is(pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules()), 'review')->>'reason', 'unmatched_class',
  'version 2 does not match an unconfigured stage');
select is(pg_temp.legacy_resolve(pg_temp.policy(2, pg_temp.stage_rules()), 'plan')->>'reason', 'invalid_policy',
  'the previous resolver refused version 2');
select is(pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules(), jsonb_build_object('kind', 'fallback',
    'configuration', pg_temp.configuration(2), 'constraints', pg_temp.limits(6000, 2, null))), 'review')->>'reason',
  'invalid_policy', 'version 2 refuses an unmatched fallback');
select is(pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules()) - 'onUnmatched', 'plan')->>'reason',
  'invalid_policy', 'version 2 requires an explicit unmatched escalation');
select is(pg_temp.resolve(pg_temp.policy(3, pg_temp.stage_rules()), 'plan')->>'reason', 'invalid_policy',
  'other versions stay invalid');

-- Shadow admission ---------------------------------------------------------------------------

select pg_temp.activate(1, 801);
select pg_temp.admit('shadow');
select pg_temp.park('shadow');
select is((select (routing_scope, routing_decision, routing_execution, routing_canary_id, routing_canary_arm,
      routing_canary_eligible, routing_canary_bucket, routing_canary_baseline_execution)::text
    from pg_temp.admission_of('shadow')), '(stage,,,,,,,)',
  'a version 2 admission records stage scope and keeps its own routing columns null');
select is(pg_temp.routed_stages('shadow'), array['1:plan:selected', '2:build:selected', '4:ship:escalated'],
  'shadow mode records the decision of every stage with a rule, including an escalation, by position');
select is((pg_temp.decision('shadow', 901)).decision,
  pg_temp.resolve(pg_temp.policy(2, pg_temp.stage_rules()), 'plan') || jsonb_build_object('mode', 'shadow',
    'policyRevisionId', pg_temp.live_id(801), 'policyDigest', pg_temp.digest(801)),
  'a shadow stage decision is the admission receipt for that stage');
select is((select count(*) from public.session_factory_stage_routing_decisions
    where session_id = pg_temp.sid('shadow') and execution is null and canary_id is null
      and canary_baseline_execution is null), 3::bigint, 'shadow decisions route nothing');
select is(array[pg_temp.runtime_source('shadow', 901), pg_temp.runtime_source('shadow', 902)], array['definition', 'definition'],
  'shadow stages run on the definition agent');
select is(pg_temp.first_run('shadow'), 'codex/gpt-4.1-2025-04-14/t', 'the shadow first run keeps the definition agent');

-- Active admission ---------------------------------------------------------------------------

select pg_temp.review(2, 801);
select pg_temp.admit('active');
select is((select (routing_scope, routing_decision, routing_execution, routing_canary_id)::text
    from pg_temp.admission_of('active')), '(stage,,,)', 'an active version 2 admission keeps its own columns null');
select is(pg_temp.routed_stages('active'), array['1:plan:selected', '2:build:selected', '4:ship:escalated'],
  'active mode routes plan and build, records why ship was not routed, and keeps no decision for the unmatched review stage');
select is((select array[decision->>'mode', decision->>'reason', (execution is null)::text, (canary_id is null)::text]
    from pg_temp.decision('active', 903)), array['shadow', 'evidence_unavailable', 'true', 'true'],
  'an unselectable stage keeps its escalation and reason as an unapplied decision with no execution');
select is(pg_temp.effective('active', 903), null::jsonb, 'an unselectable stage has no routed execution');
select is(array[(pg_temp.decision('active', 901)).decision->>'mode', (pg_temp.decision('active', 902)).decision->>'mode'],
  array['active', 'active'], 'routed stage decisions are active');
select is(array[(pg_temp.decision('active', 901)).execution->>'benchmarkCandidateKey',
    (pg_temp.decision('active', 902)).execution->>'benchmarkCandidateKey'], array[pg_temp.key(1), pg_temp.key(2)],
  'plan and build run on different benchmark-qualified candidates');
select is(array[(pg_temp.decision('active', 901)).execution#>>'{configuration,definitionRevisionId}',
    (pg_temp.decision('active', 902)).execution#>>'{configuration,definitionRevisionId}'],
  array[pg_temp.live_id(101)::text, pg_temp.live_id(102)::text], 'each stage pins its own configuration');
select is(pg_temp.effective('active', 901), (pg_temp.decision('active', 901)).execution,
  'the plan stage reads its own execution');
select is(pg_temp.effective('active', 902), (pg_temp.decision('active', 902)).execution,
  'the build stage reads its own execution');
select is(array[pg_temp.runtime_source('active', 901), pg_temp.runtime_source('active', 902),
    pg_temp.runtime_source('active', 41), pg_temp.runtime_source('active', 903)],
  array['routing', 'routing', 'definition', 'definition'],
  'routed stages run on their routing; unmatched and unselectable stages run on the definition agent');
select is(pg_temp.first_run('active'), 'codex/gpt-4.1-2025-04-14/t', 'the first run is the routed plan stage');

-- End to end: attempts link the decision of their own stage.
create function pg_temp.attempt(p_label text, p_stage integer) returns uuid language plpgsql as $$
declare queued record; started uuid; owner public.sessions; routing jsonb;
begin
  update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
  where session_id = pg_temp.sid(p_label) and status = 'queued';
  update public.agent_jobs set status = 'canceled' where session_id = pg_temp.sid(p_label) and status = 'queued';
  update public.sessions set current_stage_id = pg_temp.live_id(p_stage) where id = pg_temp.sid(p_label);
  select * into strict owner from public.sessions where id = pg_temp.sid(p_label);
  select * into strict queued from public.enqueue_session_job_with_run(owner.id, owner.workspace_id,
    owner.current_stage_id, pg_temp.live_id(21), 'manual_run', 'codex', 'ignored-by-pinned-definition', 'code');
  routing := internal.effective_factory_routing_execution(owner.workspace_id, owner.factory_id, owner.id, owner.current_stage_id);
  update public.agent_jobs set status = 'running', attempt_count = 1,
    claimed_worker_runtime = coalesce(routing#>>'{configuration,workerRuntime}', 'workerd'),
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
  where id = queued.job_id;
  started := public.start_session_job_attempt(queued.job_id, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', 'gpt-4.1-2025-04-14', 'code', 'wallie/stage-routing-' || queued.job_id::text);
  perform public.pin_session_job_git_input(queued.job_id, 1, started, pg_temp.live_id(42), 'main', repeat('a', 40));
  update public.agent_runs set sandbox_provider = 'vercel', sandbox_connection_revision = pg_temp.live_id(50),
    sandbox_vercel_team_id = 'team_live', sandbox_vercel_project_id = 'prj_live', sandbox_id = 'sbx_stage_routing'
  where id = started;
  if not public.pin_session_attempt_manifest(queued.job_id, started, 1, repeat('b', 64), 24, 3, repeat('a', 40), '[]',
      'workerd', 7, case when routing is not null then coalesce(routing->>'effort', 'xhigh') end, pg_temp.live_id(21)) then
    raise exception 'The fixture attempt could not pin its manifest.';
  end if;
  update public.agent_runs set status = 'canceled', finished_at = clock_timestamp() where id = started;
  update public.agent_jobs set status = 'canceled' where id = queued.job_id;
  return started;
end;
$$;
create function pg_temp.link(p_run uuid) returns text language sql stable as $$
  select format('%s/%s', routing_decision_session_id = (select session_id from public.agent_runs where id = p_run),
    routing_decision_stage_id) from public.session_attempt_manifests where run_id = p_run
$$;
create temp table active_attempts as
select stage, pg_temp.attempt('active', stage) as run_id from unnest(array[901, 902, 41, 903]) stage;
select is((select array_agg(pg_temp.link(run_id) order by array_position(array[901, 902, 41, 903], stage)) from active_attempts),
  array[format('t/%s', pg_temp.live_id(901)), format('t/%s', pg_temp.live_id(902)), '/',
    format('t/%s', pg_temp.live_id(903))],
  'each attempt manifest links the decision of its own stage, and a stage without a decision links none');
select is((select array_agg(format('%s:%s', run.agent_id, run.model_name) order by array_position(array[901, 902, 41, 903], stage))
    from active_attempts attempt join public.agent_runs run on run.id = attempt.run_id),
  array_fill(format('%s:gpt-4.1-2025-04-14', pg_temp.live_id(47)), array[4]),
  'every stage runs the qualified model and the pinned agent');

-- Run Inspector shows each attempt the decision of its own stage.
grant select on active_attempts to authenticated;
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '62300000-0000-4000-9000-000000000001';
select is((select array_agg(case when receipt is null then 'none' else format('%s/%s/%s', receipt#>>'{stage,slug}',
      coalesce(receipt#>>'{decision,ruleId}', receipt#>>'{decision,reason}'),
      receipt->>'taskClassName') end order by array_position(array[901, 902, 41, 903], stage))
    from active_attempts cross join lateral (select public.get_run_routing_decision(pg_temp.live_id(11), run_id, 1) receipt) inspected),
  array[format('plan/%s/Plan work', pg_temp.live_id(721)), format('build/%s/Build work', pg_temp.live_id(722)), 'none',
    format('ship/%s/Ship work', pg_temp.live_id(723))],
  'Run Inspector shows each stage its own receipt, an escalated one included, and none for an unmatched stage');
select is((select receipt#>>'{decision,disposition}' || '/' || (receipt#>>'{decision,reason}')
    from active_attempts cross join lateral (select public.get_run_routing_decision(pg_temp.live_id(11), run_id, 1) receipt) inspected
    where stage = 903), 'escalated/evidence_unavailable', 'Run Inspector shows why the ship stage was not routed');
reset role;
set local request.jwt.claim.role = 'service_role';

-- Canary ---------------------------------------------------------------------------------------
--
-- The plan class is the canary. Activation 3 enrolls almost every session as a
-- candidate; activation 4 almost none. Each assertion follows the session's
-- recorded bucket.

select pg_temp.review(3, 801);
select pg_temp.canary(3, 801, 9999);
select pg_temp.admit('canary-candidate');
select pg_temp.park('canary-candidate');
select pg_temp.review(4, 801);
select pg_temp.canary(4, 801, 1);
select pg_temp.admit('canary-baseline');
select pg_temp.park('canary-baseline');
create function pg_temp.assignment(p_label text, p_stage integer) returns text language sql stable as $$
  select format('%s:%s:%s:%s:%s', decision.canary_id is not null, decision.canary_eligible, decision.canary_arm,
    decision.execution->>'benchmarkCandidateKey', decision.canary_baseline_execution->>'benchmarkCandidateKey')
  from pg_temp.decision(p_label, p_stage) decision
$$;
select is((select (routing_canary_id, routing_canary_arm, routing_canary_eligible, routing_canary_bucket)::text
    from public.session_factory_admission_inputs where session_id in (pg_temp.sid('canary-candidate'), pg_temp.sid('canary-baseline'))
    group by 1), '(,,,)', 'a stage-scoped canary assignment lives only on decision rows');
select is((select array_agg(canary_bucket) from public.session_factory_stage_routing_decisions
    where session_id = pg_temp.sid('canary-candidate') and canary_eligible),
  array[internal.factory_routing_canary_bucket(canary, pg_temp.sid('canary-candidate'))],
  'only the canary stage is eligible, with the session''s bucket')
from public.factory_routing_canaries canary where canary.activation_number = 3 and canary.workspace_id = pg_temp.live_id(11);
select is(pg_temp.assignment('canary-candidate', 901),
  case when (pg_temp.decision('canary-candidate', 901)).canary_bucket < 9999
    then format('t:t:candidate:%s:', pg_temp.key(1)) else format('t:t:baseline::%s', pg_temp.key(1)) end,
  'the canary stage of a candidate session runs the candidate decision');
select is(pg_temp.assignment('canary-candidate', 902), format('t:f:baseline::%s', pg_temp.key(2)),
  'another routed stage is an ineligible baseline on the baseline activation''s routing for that stage');
select is((pg_temp.decision('canary-candidate', 902)).decision->>'mode', 'shadow',
  'a baseline stage keeps its decision in shadow mode');
select is(pg_temp.routed_stages('canary-candidate'), array['1:plan:selected', '2:build:selected'],
  'an ineligible stage that cannot be selected stays unrouted under a canary');
select is(pg_temp.assignment('canary-baseline', 901),
  case when (pg_temp.decision('canary-baseline', 901)).canary_bucket < 1
    then format('t:t:candidate:%s:', pg_temp.key(1)) else format('t:t:baseline::%s', pg_temp.key(1)) end,
  'the canary stage of a baseline session runs the baseline activation''s routing');
select is(pg_temp.effective('canary-baseline', 901), (pg_temp.decision('canary-baseline', 901)).canary_baseline_execution,
  'a baseline canary stage reads its baseline execution');
select is((select count(*) from public.session_factory_stage_routing_decisions
    where session_id in (pg_temp.sid('canary-candidate'), pg_temp.sid('canary-baseline')) and canary_eligible), 2::bigint,
  'each canary session has exactly one eligible stage');
select is((select count(distinct activation_number) from public.session_factory_stage_routing_decisions
    where session_id = pg_temp.sid('canary-baseline') and activation_number = 4), 1::bigint,
  'canary assignments use the admission''s activation');

-- A second stage of the canary class is refused.
select pg_temp.pin(803, pg_temp.policy(2, pg_temp.stage_rules()), pg_temp.stages('plan'));
select pg_temp.review(5, 803);
select pg_temp.canary(5, 803, 9999);
select throws_ok($$select pg_temp.admit('two-canary-stages')$$, 'PT422',
  'Only one stage of a session can be canary-eligible.', 'a session cannot have a second canary-eligible stage');

-- Overrides ------------------------------------------------------------------------------------

select pg_temp.review(6, 801);
create function pg_temp.override(p_request integer, p_rule integer, p_target text, p_stage integer,
  p_activation bigint default 6, p_slot integer default 801)
returns table(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid) language sql as $$
  select accepted.* from live_scope scope
  cross join lateral public.create_session_command_with_routing_override(scope.workspace_id, pg_temp.live_id(21),
    pg_temp.live_id(p_request), repeat('a', 64), pg_temp.digest(p_slot), 'Override ' || p_request,
    'Use the reviewed route.', 'codex', 'gpt-4.1-2025-04-14', '{}'::uuid[],
    jsonb_build_object('expectedActivationNumber', p_activation, 'ruleId', pg_temp.live_id(p_rule), 'target', p_target,
      'reason', 'Reviewed stage override') || case when p_stage is null then '{}'::jsonb
      else jsonb_build_object('stageId', pg_temp.live_id(p_stage)) end,
    session_github_repository_id => pg_temp.live_id(42), selected_pipeline_id => pg_temp.live_id(40),
    target_factory_id => scope.factory_id) accepted
$$;
select throws_ok($$select * from pg_temp.override(1001, 722, 'rule_fallback', null)$$, '22023',
  'Select the routed stage this override applies to.', 'a stage-scoped override requires its stage');
select throws_ok($$select * from pg_temp.override(1001, 723, 'primary', 903)$$, 'PT422',
  'The reviewed routing rule does not apply to the admitted task class.',
  'an override cannot route a stage that has no decision');
select throws_ok($$select * from pg_temp.override(1001, 721, 'primary', 902)$$, 'PT422',
  'The reviewed routing rule does not apply to the admitted task class.',
  'an override names the rule of its own stage');
insert into fixture_sessions select 'override-build', session_id from pg_temp.override(1002, 722, 'rule_fallback', 902);
select pg_temp.park('override-build');
select is((select format('%s:%s:%s', stage_id = pg_temp.live_id(902), target, routing_execution->>'benchmarkCandidateKey')
    from public.session_factory_routing_overrides where session_id = pg_temp.sid('override-build')),
  format('t:rule_fallback:%s', pg_temp.key(1)), 'a stage override belongs to its stage');
select is(pg_temp.effective('override-build', 902)->>'benchmarkCandidateKey', pg_temp.key(1),
  'the overridden stage runs the override');
select is(pg_temp.effective('override-build', 901), (pg_temp.decision('override-build', 901)).execution,
  'another stage keeps its own decision');
select is(pg_temp.first_run('override-build'), 'codex/gpt-4.1-2025-04-14/t',
  'an override of a later stage leaves the queued first run on its own stage routing');
select is((select session_id from pg_temp.override(1002, 722, 'rule_fallback', 902)), pg_temp.sid('override-build'),
  'a retried stage override replays the original session');
select throws_ok($$select * from pg_temp.override(1002, 722, 'rule_fallback', 901)$$, 'P0005',
  'This creation request was already used for different routing input.',
  'a retry for another stage is a different request');
select throws_ok($$select * from pg_temp.override(1002, 722, 'rule_fallback', null)$$, 'P0005',
  'This creation request was already used for different routing input.', 'a retry without the stage is a different request');

insert into fixture_sessions select 'override-plan', session_id from pg_temp.override(1003, 721, 'primary', 901);
select pg_temp.park('override-plan');
select is((select stage_id from public.session_factory_routing_overrides where session_id = pg_temp.sid('override-plan')),
  pg_temp.live_id(901), 'a first-stage override belongs to the first stage');
select is(pg_temp.effective('override-plan', 901)->>'benchmarkCandidateKey', pg_temp.key(1),
  'the first stage runs its override');

-- Several stage overrides of one session each apply to their own stage.
insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id,
  target, actor_member_id, reason, routing_execution, stage_id)
select pg_temp.sid('override-plan'), workspace_id, factory_id, 6, pg_temp.live_id(722), 'rule_fallback', pg_temp.live_id(21),
  'Second stage override', (pg_temp.decision('override-plan', 902)).execution || '{"modelName":"second-override"}',
  pg_temp.live_id(902) from live_scope;
select is(array[pg_temp.effective('override-plan', 901)->>'modelName', pg_temp.effective('override-plan', 902)->>'modelName'],
  array['gpt-4.1-2025-04-14', 'second-override'], 'two overrides of one session each route their own stage');
select throws_ok(format($$insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id,
    activation_number, rule_id, target, actor_member_id, reason, routing_execution, stage_id)
    select %L, workspace_id, factory_id, 6, %L, 'primary', %L, 'Duplicate', '{}'::jsonb, %L from live_scope$$,
    pg_temp.sid('override-plan'), pg_temp.live_id(722), pg_temp.live_id(21), pg_temp.live_id(902)), '23505', null,
  'a stage holds at most one override');
select throws_ok(format($$insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id,
    activation_number, rule_id, target, actor_member_id, reason, routing_execution)
    select %L, workspace_id, factory_id, 6, %L, 'primary', %L, 'Session-wide', '{}'::jsonb from live_scope;
    insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id,
    activation_number, rule_id, target, actor_member_id, reason, routing_execution)
    select %L, workspace_id, factory_id, 6, %L, 'primary', %L, 'Second session-wide', '{}'::jsonb from live_scope$$,
    pg_temp.sid('override-plan'), pg_temp.live_id(722), pg_temp.live_id(21),
    pg_temp.sid('override-plan'), pg_temp.live_id(722), pg_temp.live_id(21)), '23505', null,
  'a session holds at most one session-wide override');

-- Refusals --------------------------------------------------------------------------------------

select pg_temp.pin(802, pg_temp.policy(2, pg_temp.stage_rules(), jsonb_build_object('kind', 'fallback',
  'configuration', pg_temp.configuration(2), 'constraints', pg_temp.limits(6000, 2, null))));
select pg_temp.activate(7, 802);
select throws_ok($$select pg_temp.admit('unmatched-fallback')$$, 'PT422',
  'A version 2 routing policy must escalate unmatched stages.', 'admission refuses a version 2 unmatched fallback');
select throws_ok($$insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id,
    factory_id, activation_number, stage_position, stage_slug, decision, execution)
    select session_id, stage_id, workspace_id, factory_id, activation_number, stage_position, stage_slug, decision, execution
    from public.session_factory_stage_routing_decisions where session_id = pg_temp.sid('active') and stage_id = pg_temp.live_id(901)$$,
  '23505', null, 'a stage has one immutable decision');

-- Version 1 parity ---------------------------------------------------------------------------
--
-- Each scenario admits one session with the current bodies and one with the
-- verbatim previous bodies of the resolver, the admission trigger, the routed
-- execution reader and the override writer installed in their place (this
-- transaction only), then compares everything the admission wrote.

create temp table current_bodies as
select name, pg_get_functiondef(name::regprocedure) as body from legacy_bodies;
create function pg_temp.use_bodies(p_legacy boolean) returns void language plpgsql as $$
declare body text;
begin
  for body in select case when p_legacy then legacy.body else current.body end
    from legacy_bodies legacy join current_bodies current using (name) loop
    execute body;
  end loop;
end;
$$;
create function pg_temp.outcome(p_label text, p_override integer, p_activation bigint) returns jsonb language plpgsql as $$
declare created uuid;
begin
  if p_override is null then
    created := pg_temp.admit(p_label);
  else
    select session_id into strict created from pg_temp.override(p_override, 731, 'rule_fallback', null, p_activation, 804);
    insert into fixture_sessions values (p_label, created);
  end if;
  perform pg_temp.park(p_label);
  return jsonb_build_object(
    'admission', (select to_jsonb(admission) - array['session_id', 'created_at', 'title_sha256', 'prompt_sha256',
        'original_title', 'original_prompt_md', 'routing_canary_bucket']
      from public.session_factory_admission_inputs admission where admission.session_id = created),
    'run', (select jsonb_agg(jsonb_build_object('provider', run.model_provider, 'model', run.model_name,
        'agent', run.agent_id, 'prompt', run.agent_prompt_revision_id, 'stage', run.stage_id, 'status', run.status))
      from public.agent_runs run where run.session_id = created),
    'override', (select to_jsonb(override) - array['session_id', 'created_at']
      from public.session_factory_routing_overrides override where override.session_id = created),
    'effective', (select jsonb_agg(internal.effective_factory_routing_execution(scope.workspace_id, scope.factory_id,
        created, stage.id) order by stage.position) from live_scope scope cross join public.pipeline_stages stage
      where stage.pipeline_id = pg_temp.live_id(40)),
    'stageDecisions', (select count(*) from public.session_factory_stage_routing_decisions decision
      where decision.session_id = created));
exception when others then
  return jsonb_build_object('error', sqlstate, 'message', sqlerrm);
end;
$$;
create temp table parity_outcomes(label text primary key, current jsonb, legacy jsonb);
create function pg_temp.parity(p_label text, p_override integer default null, p_activation bigint default null)
returns void language plpgsql as $$
declare current jsonb; legacy jsonb;
begin
  current := pg_temp.outcome(p_label || '-current', p_override, p_activation);
  perform pg_temp.use_bodies(true);
  legacy := pg_temp.outcome(p_label || '-legacy', p_override + 1, p_activation);
  perform pg_temp.use_bodies(false);
  insert into parity_outcomes values (p_label, current, legacy);
end;
$$;

-- Plan selects candidate 1 on the whole comparison (60% floor), else candidate 2.
select pg_temp.pin(804, pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(6000, 3, null), 2))));
-- Plan misses an 80% floor and has no fallback.
select pg_temp.pin(805, pg_temp.policy(1, jsonb_build_array(pg_temp.rule(731, 711, 1, pg_temp.limits(8000, 3, null)))));
-- Plan's primary is unavailable on its worker runtime; its fallback qualifies.
select pg_temp.pin(806, pg_temp.policy(1, jsonb_build_array(jsonb_set(
  pg_temp.rule(731, 711, 1, pg_temp.limits(6000, 3, null), 2), '{configuration,workerRuntime}', '"node"'))));
-- No rule for the plan class: the first stage escalates as unmatched.
select pg_temp.pin(807, pg_temp.policy(1, jsonb_build_array(pg_temp.rule(732, 712, 2, pg_temp.limits(6000, 3, null)))));

select pg_temp.activate(8, 804);
select pg_temp.parity('shadow');
select pg_temp.activate(9, 807);
select pg_temp.parity('shadow-no-rule');
select pg_temp.review(10, 804);
select pg_temp.parity('active');
select pg_temp.review(11, 806);
select pg_temp.parity('fallback');
select pg_temp.review(12, 805);
select pg_temp.parity('unavailable');
select pg_temp.review(13, 807);
select pg_temp.parity('active-no-rule');
select pg_temp.review(14, 804);
select pg_temp.canary(14, 804, 9999);
select pg_temp.parity('canary-candidate');
select pg_temp.review(15, 804);
select pg_temp.canary(15, 804, 1);
select pg_temp.parity('canary-baseline');
select pg_temp.parity('canary-override', 1101, 15);
select pg_temp.review(16, 804);
select pg_temp.parity('override', 1103, 16);

select is(current, legacy, 'version 1 parity: ' || label) from parity_outcomes order by label;
select is((select jsonb_object_agg(label, coalesce(current->>'error', '') || '|'
      || coalesce(current#>>'{admission,routing_scope}', '') || '|'
      || coalesce(current#>>'{admission,routing_decision,mode}', '') || '|'
      || coalesce(current#>>'{admission,routing_decision,source}', current#>>'{admission,routing_decision,reason}', '') || '|'
      || coalesce(current#>>'{admission,routing_canary_arm}', '') || '|'
      || coalesce(current#>>'{override,target}', '') || '|' || coalesce(current->>'stageDecisions', ''))
    from parity_outcomes),
  jsonb_build_object(
    'shadow', '|session|shadow|primary|||0',
    'shadow-no-rule', '|session|shadow|no_rule|||0',
    'active', '|session|active|primary|||0',
    'fallback', '|session|active|rule_fallback|||0',
    'unavailable', 'PT422||||||',
    'active-no-rule', 'PT422||||||',
    'canary-candidate', '|session|active|primary|candidate||0',
    'canary-baseline', '|session|shadow|primary|baseline||0',
    'canary-override', '|session|shadow|primary|baseline|rule_fallback|0',
    'override', '|session|active|primary||rule_fallback|0'),
  'the version 1 scenarios cover shadow, no rule, selected, fallback, escalation, both canary arms and overrides');
select throws_ok($$select * from pg_temp.override(1105, 731, 'rule_fallback', 901, 16, 804)$$, '22023',
  'A session-wide routing override cannot select a stage.', 'a version 1 override cannot select a stage');

-- The routed execution reader matches the previous body for every session and
-- stage of every session-scoped admission above, with and without overrides.
select is_empty($$select session.id, stage.id
    from public.session_factory_admission_inputs admission
    join public.sessions session on session.id = admission.session_id
    cross join (select null::uuid as id union all select id from public.pipeline_stages
      where pipeline_id = pg_temp.live_id(40)) stage
    where admission.routing_scope = 'session' and admission.workspace_id = pg_temp.live_id(11)
      and internal.effective_factory_routing_execution(session.workspace_id, session.factory_id, session.id, stage.id)
        is distinct from pg_temp.legacy_effective(session.workspace_id, session.factory_id, session.id, stage.id)$$,
  'version 1: the routed execution reader returns the previous result for every stage');
select ok((select count(*) filter (where internal.effective_factory_routing_execution(workspace_id, factory_id, session_id) is not null)
    from public.session_factory_admission_inputs where routing_scope = 'session' and workspace_id = pg_temp.live_id(11)) >= 4,
  'the reader parity covers routed sessions');

select * from finish();
rollback;
