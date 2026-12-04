-- Stage-scoped routing decisions: the write path (dark).
--
-- A `modelRouting.version = 2` policy decides per stage. Admission of a
-- session under such a policy writes routing_scope = 'stage', keeps the
-- admission's own routing decision, execution and canary columns null, and
-- writes one session_factory_stage_routing_decisions row for every selected
-- stage whose pinned slug matches a task class with a rule. A version 1 policy
-- and every existing session keep session scope; their results and errors are
-- unchanged. The app's contracts and compiler still reject version 2, so no
-- production definition can reach this path yet.
--
-- Function bodies are the live bodies with the smallest edit. Signatures,
-- owners, grants, volatility and comments are unchanged; no signature changes.
--
--  * internal.resolve_factory_model_routing_policy accepts version 2, refuses
--    a version 2 policy whose onUnmatched is not escalate (invalid_policy), and
--    checks a version 2 target against the evidence of its stage slug.
--  * internal.pin_session_model_routing_admission sets the routing scope: stage
--    for a version 2 policy (returning before any session-scoped decision),
--    session otherwise.
--  * internal.pin_session_stage_routing_decisions (new, AFTER INSERT on the
--    admission) writes the stage decisions.
--  * internal.validate_factory_stage_routing_decision (new, AFTER INSERT on
--    the decisions) checks stage_position and stage_slug against the admission.
--  * internal.effective_factory_routing_execution looks the override up per
--    stage, so a stage-scoped session can hold one override per routed stage.
--  * public.create_session_command_with_routing_override accepts an optional
--    "stageId" in its override object: required under a version 2 policy,
--    refused under version 1.
--  * session_factory_routing_overrides is keyed by (session_id, stage_id).
--  * session_factory_stage_routing_decisions requires a routed execution to
--    name its configuration and benchmark candidate.
--
-- Activation, rollback, canary designation and improvement adoption still
-- accept only version 1 policies; a later change extends them.

-- Stage decision receipts -------------------------------------------------------------

-- A routed execution (the stage's own, or its canary baseline) names the exact
-- configuration and benchmark candidate it runs.
alter table public.session_factory_stage_routing_decisions
  add constraint session_stage_routing_execution_identity check ((
    (execution is null or (jsonb_typeof(execution->'configuration') = 'object'
      and jsonb_typeof(execution->'benchmarkCandidateKey') = 'string'
      and btrim(execution->>'benchmarkCandidateKey') <> ''))
    and (canary_baseline_execution is null or (jsonb_typeof(canary_baseline_execution->'configuration') = 'object'
      and jsonb_typeof(canary_baseline_execution->'benchmarkCandidateKey') = 'string'
      and btrim(canary_baseline_execution->>'benchmarkCandidateKey') <> ''))
  ) is true);

-- After the row's checks and immediate foreign keys: the decision names a
-- selected stage of a stage-scoped admission by its 1-based position in
-- selected_stage_ids and by the slug that stage has in the pinned definition.
create function internal.validate_factory_stage_routing_decision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.session_factory_admission_inputs admission
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
         (admission.workspace_id, admission.factory_id, admission.definition_revision_id, admission.definition_digest)
    where (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number) =
        (new.session_id, new.workspace_id, new.factory_id, new.activation_number)
      and admission.routing_scope = 'stage'
      and admission.selected_stage_ids[new.stage_position] = new.stage_id
      and exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(revision.definition_json::jsonb->'stages') = 'array'
          then revision.definition_json::jsonb->'stages' else '[]'::jsonb end) stage(value)
        where stage.value->>'id' = new.stage_id::text and stage.value->>'slug' = new.stage_slug)
  ) then
    raise exception 'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function internal.validate_factory_stage_routing_decision() from public, anon, authenticated, service_role;
create trigger validate_factory_stage_routing_decision after insert
  on public.session_factory_stage_routing_decisions
  for each row execute function internal.validate_factory_stage_routing_decision();

-- Overrides ------------------------------------------------------------------------------

-- One override per (session, stage): exactly one session-wide override (null
-- stage_id) per session, and at most one per routed stage. The writer gives a
-- session-scoped admission only the null stage and a stage-scoped admission
-- only a stage that has a decision; the readers ignore any other row.
alter table public.session_factory_routing_overrides drop constraint session_factory_routing_overrides_pkey;
alter table public.session_factory_routing_overrides
  add constraint session_factory_routing_overrides_stage_key unique nulls not distinct (session_id, stage_id);

-- internal.effective_factory_routing_execution: the override is looked up per
-- stage instead of joined per session, so several stage overrides of one
-- session cannot multiply the result rows. Session scope reads only the
-- session-wide override (null stage), exactly as before.
create or replace function internal.effective_factory_routing_execution(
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
        (select override.routing_execution from public.session_factory_routing_overrides override
          where (override.workspace_id, override.factory_id, override.session_id, override.activation_number,
              override.stage_id) =
            (decision.workspace_id, decision.factory_id, decision.session_id, decision.activation_number,
              decision.stage_id)),
        decision.execution, decision.canary_baseline_execution)
      from public.session_factory_stage_routing_decisions decision
      where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number) =
          (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number)
        and decision.stage_id = coalesce(p_stage_id, (select owner.current_stage_id from public.sessions owner
          where (owner.id, owner.workspace_id) = (admission.session_id, admission.workspace_id))))
    else coalesce((select override.routing_execution from public.session_factory_routing_overrides override
        where (override.workspace_id, override.factory_id, override.session_id, override.activation_number) =
          (admission.workspace_id, admission.factory_id, admission.session_id, admission.activation_number)
          and override.stage_id is null),
      admission.routing_execution, admission.routing_canary_baseline_execution)
  end
  from public.session_factory_admission_inputs admission
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_workspace_id, p_factory_id, p_session_id)
$$;

-- Policy resolution ------------------------------------------------------------------------

-- internal.resolve_factory_model_routing_policy: version 2 is accepted and must
-- escalate an unmatched task; its targets are checked against the evidence of
-- the task's stage slug. Version 1 is unchanged.
CREATE OR REPLACE FUNCTION internal.resolve_factory_model_routing_policy(policy jsonb, admission session_factory_admission_inputs, session_row sessions, task_class_slug text)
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
  evidence_stage_slug text;
begin
  if policy is null then return null; end if;

  if (policy->'version' is distinct from '1'::jsonb and policy->'version' is distinct from '2'::jsonb)
    -- Version 2 decides per stage and never falls back for an unmatched stage.
    or (policy->'version' = '2'::jsonb and policy#>>'{onUnmatched,kind}' is distinct from 'escalate')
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
  -- Version 2 evidence is the trials of the stage the class slug names.
  evidence_stage_slug := case when policy->'version' = '2'::jsonb then task_class_slug end;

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
    select * into decision from internal.check_factory_model_routing_target(admission, session_row, configuration, constraints,
      evidence_stage_slug);
    reason := decision.reason;
    if reason is not null and source = 'primary' and rule#>>'{onUnavailable,kind}' = 'fallback' then
      initial_reason := reason;
      configuration := rule#>'{onUnavailable,configuration}';
      source := 'rule_fallback';
      select * into decision from internal.check_factory_model_routing_target(admission, session_row, configuration, constraints,
        evidence_stage_slug);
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

-- Admission ------------------------------------------------------------------------------

-- internal.pin_session_model_routing_admission: the trigger owns the routing
-- scope. A version 2 policy records stage scope and leaves the admission's
-- routing columns null; its decisions are written after the insert.
CREATE OR REPLACE FUNCTION internal.pin_session_model_routing_admission()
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
  new.routing_scope := 'session';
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
  -- Version 2 decides per stage: internal.pin_session_stage_routing_decisions
  -- writes the stage decisions once this admission row exists.
  if definition#>'{modelRouting,version}' = '2'::jsonb then
    new.routing_scope := 'stage';
    return new;
  end if;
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
$function$;

-- One decision per selected stage whose pinned slug matches a task class with
-- a rule, in the receipt format of the admission's session-scoped decision.
-- Each stage follows the version 1 admission rules for its own slug:
--  * no reviewed activation: the decision is recorded in shadow mode;
--  * a canary: only the decision whose stage slug and class are the canary's is
--    eligible (at most one per session) and gets the session's bucket; the
--    other selected decisions are ineligible baselines, and an ineligible
--    stage that cannot be selected is not routed. A baseline arm keeps its decision in
--    shadow mode with the baseline execution, unless the canary override
--    request of this transaction claims the eligible stage;
--  * otherwise a selected decision must be a reviewed target and gets its
--    exact execution. A canary candidate that cannot be selected refuses the
--    admission, as in version 1. Any other stage that cannot be selected keeps
--    its escalation and reason as an unapplied decision (shadow mode, no
--    execution) and runs on its own stage runtime, else the definition agent.
-- Decisions are resolved before any is written, so every stage is checked
-- against the unrouted pin, as a version 1 admission is.
create function internal.pin_session_stage_routing_decisions()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  owner public.sessions;
  definition jsonb;
  reviewed public.factory_routing_activations;
  is_reviewed boolean;
  canary public.factory_routing_canaries;
  routed_stage_id uuid;
  routed_position bigint;
  routed_slug text;
  decision jsonb;
  execution jsonb;
  arm text;
  eligible boolean;
  bucket integer;
  baseline jsonb;
  has_override_request boolean;
  eligible_stage_id uuid;
  decisions jsonb := '[]'::jsonb;
begin
  select session.* into owner from public.sessions session
  where (session.id, session.workspace_id, session.factory_id, session.factory_definition_revision_id) =
    (new.session_id, new.workspace_id, new.factory_id, new.definition_revision_id)
    and session.execution_purpose = 'production' and session.execute_pinned_definition;
  if not found then
    raise exception 'A stage-scoped routing admission requires its pinned production session.' using errcode = '55000';
  end if;
  definition := internal.pinned_session_execution_definition(owner);
  if definition#>'{modelRouting,version}' is distinct from '2'::jsonb then
    raise exception 'A stage-scoped routing admission requires a version 2 routing policy.' using errcode = '55000';
  end if;
  if definition#>>'{modelRouting,onUnmatched,kind}' is distinct from 'escalate' then
    raise exception 'A version 2 routing policy must escalate unmatched stages.' using errcode = 'PT422';
  end if;
  select * into reviewed from public.factory_routing_activations activation
  where (activation.workspace_id, activation.factory_id, activation.activation_number, activation.revision_id, activation.draft_digest) =
    (new.workspace_id, new.factory_id, new.activation_number, new.definition_revision_id, new.definition_digest);
  is_reviewed := found;
  if is_reviewed then
    select * into canary from public.factory_routing_canaries designation
    where (designation.workspace_id, designation.factory_id, designation.activation_number, designation.candidate_revision_id) =
      (new.workspace_id, new.factory_id, new.activation_number, new.definition_revision_id);
  end if;

  for routed_stage_id, routed_position in
    select selected.stage_id, selected.position
    from unnest(new.selected_stage_ids) with ordinality selected(stage_id, position)
    order by selected.position
  loop
    routed_slug := null;
    select stage.value->>'slug' into routed_slug
    from jsonb_array_elements(definition->'stages') stage(value)
    where stage.value->>'id' = routed_stage_id::text;
    decision := internal.resolve_factory_model_routing(new, owner, routed_slug);
    -- No class, no rule, or an ambiguous match: the stage is not routed.
    if decision->>'ruleId' is null then continue; end if;
    execution := null;
    arm := null;
    eligible := null;
    bucket := null;
    baseline := null;
    has_override_request := false;
    if is_reviewed then
      if canary.id is not null then
        eligible := routed_slug is not distinct from canary.task_class_slug
          and decision->>'taskClassId' is not distinct from canary.task_class_id::text;
        if eligible then
          if eligible_stage_id is not null then
            raise exception 'Only one stage of a session can be canary-eligible.' using errcode = 'PT422';
          end if;
          eligible_stage_id := routed_stage_id;
          bucket := internal.factory_routing_canary_bucket(canary, new.session_id);
          update internal.factory_routing_canary_override_requests pending set session_id = new.session_id
          where (pending.transaction_id, pending.workspace_id, pending.factory_id, pending.canary_id,
            pending.activation_number, pending.revision_id, pending.actor_member_id, pending.rule_id::text, pending.task_class_id)
            = (pg_current_xact_id(), new.workspace_id, new.factory_id, canary.id, new.activation_number, new.definition_revision_id,
              new.invoking_actor_member_id, decision->>'ruleId', canary.task_class_id)
            and pending.session_id is null and new.invoking_actor_service_principal_id is null;
          has_override_request := found;
        elsif decision->>'disposition' is distinct from 'selected' then
          -- An ineligible stage this policy cannot route stays unrouted.
          continue;
        end if;
        arm := case when bucket < canary.candidate_bps then 'candidate' else 'baseline' end;
        if arm = 'baseline' and not has_override_request then
          baseline := internal.make_factory_routing_canary_baseline(canary, new, owner, definition, routed_slug);
        end if;
      end if;
      if arm is distinct from 'baseline' then
        if decision->>'disposition' is distinct from 'selected' then
          if arm = 'candidate' then
            raise exception 'The reviewed routing policy escalated this task (%)', coalesce(decision->>'reason', 'invalid_policy')
              using errcode = 'PT422';
          end if;
          -- Not applied: the row keeps the escalation and its reason in shadow
          -- mode with no execution, and the stage runs unrouted.
        else
          if not reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
              'ruleId', decision->'ruleId', 'target', decision->'source', 'configuration', decision->'configuration')) then
            raise exception 'The reviewed routing policy escalated this task (%)', coalesce(decision->>'reason', 'invalid_policy')
              using errcode = 'PT422';
          end if;
          execution := internal.make_factory_routing_execution(new, definition,
            decision->'configuration', decision->>'benchmarkCandidateKey');
          decision := jsonb_set(decision, '{mode}', '"active"');
        end if;
      end if;
    end if;
    decisions := decisions || jsonb_build_array(jsonb_build_object('stageId', routed_stage_id,
      'stagePosition', routed_position, 'stageSlug', routed_slug, 'decision', decision, 'execution', execution,
      'canaryId', case when arm is not null then canary.id end, 'canaryArm', arm, 'canaryEligible', eligible,
      'canaryBucket', bucket, 'canaryBaselineExecution', baseline));
  end loop;

  insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
    activation_number, stage_position, stage_slug, decision, execution, canary_id, canary_arm, canary_eligible,
    canary_bucket, canary_baseline_execution)
  select new.session_id, routed."stageId", new.workspace_id, new.factory_id, new.activation_number,
    routed."stagePosition", routed."stageSlug", routed.decision, routed.execution, routed."canaryId",
    routed."canaryArm", routed."canaryEligible", routed."canaryBucket", routed."canaryBaselineExecution"
  from jsonb_to_recordset(decisions) routed("stageId" uuid, "stagePosition" integer, "stageSlug" text, decision jsonb,
    execution jsonb, "canaryId" uuid, "canaryArm" text, "canaryEligible" boolean, "canaryBucket" integer,
    "canaryBaselineExecution" jsonb);
  return null;
end;
$$;

comment on function internal.pin_session_stage_routing_decisions() is
  'Writes the per-stage routing decisions of a stage-scoped (modelRouting version 2) admission.';
revoke all on function internal.pin_session_stage_routing_decisions() from public, anon, authenticated, service_role;
create trigger pin_session_stage_routing_decisions after insert on public.session_factory_admission_inputs
  for each row when (new.routing_scope = 'stage')
  execute function internal.pin_session_stage_routing_decisions();

-- Overrides writer -----------------------------------------------------------------------

-- public.create_session_command_with_routing_override: the override object may
-- carry "stageId". A version 2 policy requires it and checks the override
-- against that stage's decision and evidence; a version 1 policy refuses it.
-- Only an override of the first selected stage restamps the queued first run.
CREATE OR REPLACE FUNCTION public.create_session_command_with_routing_override(target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text, expected_factory_definition_digest text, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_attachment_ids uuid[], p_routing_override jsonb, session_linear_issue_id text DEFAULT NULL::text, session_linear_issue_url text DEFAULT NULL::text, session_github_repository_id uuid DEFAULT NULL::uuid, selected_pipeline_id uuid DEFAULT NULL::uuid, selected_stage_ids uuid[] DEFAULT NULL::uuid[], source_session_id uuid DEFAULT NULL::uuid, target_factory_id uuid DEFAULT NULL::uuid, draft_specification boolean DEFAULT false)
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
