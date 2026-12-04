-- Stage-aware routing inspection and analytics readers.
--
-- The execution paths already resolve routing for the stage they act on. This
-- migration moves the remaining readers of session-level routing to the run's
-- stage when the admission is stage-scoped:
--
--  * internal.get_run_routing_decision: the decision of the attempt's stage
--    (manifest routing_decision_stage_id), plus an optional
--    "stage": {id, slug}. A stage without a decision returns null, as an
--    unrouted run does.
--  * internal.get_run_routing_override: only an override of that stage.
--  * internal.record_factory_failure_cohort_member: the task class and routed
--    execution of the run's stage; an unclassified stage-scoped run is scoped
--    to its own stage.
--  * internal.factory_improvement_edit_grant: the routing rule of the stage the
--    cited attempt ran under.
--  * internal.build_factory_routing_canary_report: a stage-scoped session's
--    membership and arm come from its canary-eligible stage decision, and only
--    that stage's runs are measured.
--
-- Session scope (every existing admission) keeps exactly the previous results:
-- every stage-scope branch is gated on routing_scope = 'stage' or on a
-- manifest routing_decision_stage_id, which session scope never sets.
-- Signatures, owners and grants are unchanged (create or replace).

create or replace function internal.get_run_routing_decision(target_workspace_id uuid, target_run_id uuid, target_attempt_count integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with recorded as (
    select admission.workspace_id, admission.factory_id, routed.decision,
      stage_decision.stage_id, stage_decision.stage_slug,
      revision.source_draft_id, draft.routing_evidence_source_draft_id,
      revision.definition_json::jsonb->'modelRouting' as policy,
      internal.can_manage_factory(admission.workspace_id, admission.factory_id) as can_manage_factory
    from public.session_attempt_manifests manifest
    join public.agent_runs run
      on (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.attempt_count, run.stage_id) =
         (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.job_id, manifest.attempt_count, manifest.stage_id)
    join public.sessions owner on (owner.workspace_id, owner.id) = (run.workspace_id, run.session_id)
    join public.session_factory_admission_inputs admission
      on (admission.workspace_id, admission.factory_id, admission.session_id, admission.definition_revision_id, admission.definition_digest) =
         (manifest.workspace_id, owner.factory_id, manifest.routing_decision_session_id, manifest.definition_revision_id, manifest.definition_digest)
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
         (admission.workspace_id, admission.factory_id, admission.definition_revision_id, admission.definition_digest)
    -- Stage scope: the decision of the attempt's stage, linked by its manifest.
    left join public.session_factory_stage_routing_decisions stage_decision
      on admission.routing_scope = 'stage'
        and (stage_decision.session_id, stage_decision.stage_id, stage_decision.workspace_id,
          stage_decision.factory_id, stage_decision.activation_number) =
        (manifest.routing_decision_session_id, manifest.routing_decision_stage_id, admission.workspace_id,
          admission.factory_id, admission.activation_number)
    cross join lateral (
      select case when admission.routing_scope = 'stage' then stage_decision.decision
        else admission.routing_decision end as decision
    ) routed
    left join public.factory_definition_drafts draft
      on (draft.workspace_id, draft.factory_id, draft.id) =
         (revision.workspace_id, revision.factory_id, revision.source_draft_id)
    where manifest.workspace_id = target_workspace_id and manifest.run_id = target_run_id
      and manifest.attempt_count = target_attempt_count and routed.decision is not null
      and auth.uid() is not null and internal.can_access_session(owner.id)
  )
  select jsonb_build_object('factoryId', history.factory_id, 'canManageFactory', history.can_manage_factory,
    'decision', history.decision, 'taskClassName', (
      select task_class.value->>'name'
      from jsonb_array_elements(case when jsonb_typeof(history.policy->'taskClasses') = 'array'
        then history.policy->'taskClasses' else '[]'::jsonb end) task_class(value)
      where task_class.value->>'id' = history.decision->>'taskClassId'
      limit 1
    ), 'benchmarkEvidence', case when history.can_manage_factory and history.decision->>'source' = 'primary' then (
      select receipt.evidence from public.factory_routing_draft_evidence receipt
      where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) =
        (history.workspace_id, history.factory_id, coalesce((
          select direct.draft_id from public.factory_routing_draft_evidence direct
          where (direct.workspace_id, direct.factory_id, direct.draft_id) =
            (history.workspace_id, history.factory_id, history.source_draft_id)
        ), history.routing_evidence_source_draft_id))
        and receipt.experiment_id::text = history.decision#>>'{configuration,experimentId}'
        and receipt.candidate_key = history.decision->>'benchmarkCandidateKey'
        and receipt.evidence->>'ruleId' = history.decision->>'ruleId'
        and receipt.evidence->>'scorerRevisionId' = history.decision#>>'{configuration,scorerRevisionId}'
        and exists (
          select 1 from jsonb_array_elements(history.policy->'rules') rule(value)
          where rule.value->>'id' = history.decision->>'ruleId'
            and rule.value->'constraints' = receipt.evidence->'constraints'
            and rule.value->'configuration' = history.decision->'configuration'
        )
    ) end) || case when history.stage_id is null then '{}'::jsonb
      else jsonb_build_object('stage', jsonb_build_object('id', history.stage_id, 'slug', history.stage_slug)) end
  from recorded history
$function$;

create or replace function internal.get_run_routing_override(target_workspace_id uuid, target_run_id uuid, target_attempt_count integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('actorMemberId', override.actor_member_id, 'reason', override.reason,
    'target', override.target, 'configuration', override.routing_execution->'configuration',
    'benchmarkCandidateKey', override.routing_execution->>'benchmarkCandidateKey', 'createdAt', override.created_at)
  from public.session_attempt_manifests manifest
  join public.agent_runs run
    on (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.attempt_count, run.stage_id) =
       (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.job_id, manifest.attempt_count, manifest.stage_id)
  join public.sessions owner on (owner.workspace_id, owner.id) = (run.workspace_id, run.session_id)
  join public.session_factory_routing_overrides override
    on (override.workspace_id, override.factory_id, override.session_id) =
       (owner.workspace_id, owner.factory_id, manifest.routing_decision_session_id)
    -- Stage scope: only an override of the attempt's routed stage.
    and (manifest.routing_decision_stage_id is null or override.stage_id = manifest.routing_decision_stage_id)
  where (manifest.workspace_id, manifest.run_id, manifest.attempt_count) =
    (target_workspace_id, target_run_id, target_attempt_count)
    and auth.uid() is not null and internal.can_access_session(owner.id)
$function$;

create or replace function internal.record_factory_failure_cohort_member(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid, p_run_id uuid, p_run_attempt_count integer, p_source_kind text, p_symptom_key text, p_observed_at timestamp with time zone, p_target_commit_sha text, p_evaluation_attempt_id uuid DEFAULT NULL::uuid, p_evaluation_job_id uuid DEFAULT NULL::uuid, p_scorer_revision_id uuid DEFAULT NULL::uuid, p_validation_record_key text DEFAULT NULL::text, p_target_tree_sha text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  identity record;
  matched_cohort_id uuid;
begin
  if exists (
    select 1 from internal.factory_failure_cohort_members member
    where member.run_id = p_run_id and member.evaluation_attempt_id is not distinct from p_evaluation_attempt_id
      and member.validation_record_key is not distinct from p_validation_record_key
  ) then return; end if;

  select run.agent_id, run.agent_prompt_revision_id,
    coalesce(manifest.model_provider, run.model_provider) as model_provider,
    coalesce(manifest.model_name, run.model_name) as model_name,
    definition.id as definition_revision_id, definition.canonical_digest as definition_digest,
    case when routing.receipt is not null then routed.id else definition.id end as execution_revision_id,
    case when routing.receipt is not null then routed.canonical_digest else definition.canonical_digest end as execution_digest,
    case when routed_decision.decision->>'taskClassId' is not null
      then routed_decision.decision->>'taskClassSlug' end as task_class_slug,
    coalesce(case when admission.routing_scope = 'stage' then coalesce(manifest.stage_id, run.stage_id) end,
      admission.selected_stage_ids[1], manifest.stage_id, run.stage_id, owner.id) as unclassified_scope_id
  into identity
  from public.agent_runs run
  join public.sessions owner on (owner.id, owner.workspace_id, owner.factory_id, owner.execution_purpose) =
    (run.session_id, run.workspace_id, p_factory_id, 'production')
  join public.workspaces workspace on workspace.id = owner.workspace_id and workspace.deletion_requested_at is null
  left join public.session_attempt_manifests manifest
    on (manifest.run_id, manifest.workspace_id, manifest.session_id, manifest.attempt_count) =
       (run.id, run.workspace_id, run.session_id, p_run_attempt_count)
  left join public.factory_definition_revisions definition
    on (definition.workspace_id, definition.factory_id, definition.id) =
       (owner.workspace_id, owner.factory_id, owner.factory_definition_revision_id)
    and owner.execute_pinned_definition
  left join public.session_factory_admission_inputs admission
    on (admission.session_id, admission.workspace_id, admission.factory_id) = (owner.id, owner.workspace_id, owner.factory_id)
  -- Stage scope attributes the run to its own stage's decision and execution.
  left join public.session_factory_stage_routing_decisions stage_decision
    on admission.routing_scope = 'stage'
      and (stage_decision.session_id, stage_decision.workspace_id, stage_decision.factory_id,
        stage_decision.activation_number, stage_decision.stage_id) =
      (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number,
        coalesce(manifest.stage_id, run.stage_id))
  cross join lateral (
    select case when admission.routing_scope = 'stage' then stage_decision.decision
      else admission.routing_decision end as decision
  ) routed_decision
  left join lateral (
    select internal.effective_factory_routing_execution(owner.workspace_id, owner.factory_id, owner.id,
      manifest.stage_id) as receipt
  ) routing on manifest.routing_decision_session_id is not null
  left join public.factory_definition_revisions routed
    on (routed.workspace_id, routed.factory_id, routed.id::text, routed.canonical_digest) =
       (owner.workspace_id, owner.factory_id, routing.receipt#>>'{configuration,definitionRevisionId}',
        routing.receipt->>'definitionDigest')
  where (run.workspace_id, run.session_id, run.id) = (p_workspace_id, p_session_id, p_run_id)
    and (manifest.run_id is not null or run.attempt_count = p_run_attempt_count)
    and not exists (select 1 from public.session_retained_content_erasures erasure where erasure.session_id = owner.id);
  if not found then return; end if;

  if identity.task_class_slug is not null then identity.unclassified_scope_id := null; end if;
  insert into internal.factory_failure_cohorts (workspace_id, factory_id, task_class_slug, unclassified_scope_id,
    agent_id, symptom_kind, symptom_key)
  values (p_workspace_id, p_factory_id, identity.task_class_slug, identity.unclassified_scope_id,
    identity.agent_id, p_source_kind, p_symptom_key)
  on conflict (workspace_id, factory_id, task_class_slug, unclassified_scope_id, agent_id, symptom_kind, symptom_key)
  do nothing returning id into matched_cohort_id;

  if matched_cohort_id is null then
    select cohort.id into strict matched_cohort_id from internal.factory_failure_cohorts cohort
    where (cohort.workspace_id, cohort.factory_id, cohort.agent_id, cohort.symptom_kind, cohort.symptom_key) =
      (p_workspace_id, p_factory_id, identity.agent_id, p_source_kind, p_symptom_key)
      and cohort.task_class_slug is not distinct from identity.task_class_slug
      and cohort.unclassified_scope_id is not distinct from identity.unclassified_scope_id;
  end if;

  insert into internal.factory_failure_cohort_members (
    cohort_id, workspace_id, factory_id, session_id, run_id, run_attempt_count,
    definition_revision_id, definition_digest, execution_revision_id, execution_digest,
    agent_prompt_revision_id, model_provider, model_name, source_kind, evaluation_attempt_id, evaluation_job_id,
    scorer_revision_id, validation_run_id, validation_record_key, target_commit_sha, target_tree_sha, observed_at
  ) values (
    matched_cohort_id, p_workspace_id, p_factory_id, p_session_id, p_run_id, p_run_attempt_count,
    identity.definition_revision_id, identity.definition_digest, identity.execution_revision_id, identity.execution_digest,
    identity.agent_prompt_revision_id, identity.model_provider, identity.model_name, p_source_kind,
    p_evaluation_attempt_id, p_evaluation_job_id, p_scorer_revision_id,
    case when p_source_kind = 'validation' then p_run_id end, p_validation_record_key,
    p_target_commit_sha, p_target_tree_sha, p_observed_at
  ) on conflict (run_id, evaluation_attempt_id, validation_record_key) do nothing;
end;
$function$;

create or replace function internal.factory_improvement_edit_grant(diagnosis internal.factory_diagnoses, p_members uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with cited as materialized (
    select coalesce(manifest.stage_id, run.stage_id)::text as stage_id, cohort.agent_id::text as agent_id,
      manifest.definition_skill_ids as skill_ids, member.scorer_revision_id::text as scorer_id,
      case when manifest.routing_decision_session_id is not null
        and routed_decision.decision->>'source' = 'primary'
        and routed_decision.decision->'configuration' = routed.receipt->'configuration'
        and routed.receipt#>>'{configuration,definitionRevisionId}' = member.execution_revision_id::text
        then routed_decision.decision->>'ruleId' end as rule_id
    from internal.factory_failure_cohorts cohort
    cross join lateral internal.visible_factory_failure_cohort_members(cohort) member
    join public.agent_runs run on (run.workspace_id, run.session_id, run.id) =
      (member.workspace_id, member.session_id, member.run_id)
    left join public.session_attempt_manifests manifest on
      (manifest.workspace_id, manifest.run_id, manifest.session_id, manifest.attempt_count) =
      (member.workspace_id, member.run_id, member.session_id, member.run_attempt_count)
    left join public.session_factory_admission_inputs admission on
      (admission.workspace_id, admission.factory_id, admission.session_id) =
      (member.workspace_id, member.factory_id, manifest.routing_decision_session_id)
    -- Stage scope: the decision and execution of the stage the attempt ran under.
    left join public.session_factory_stage_routing_decisions stage_decision
      on admission.routing_scope = 'stage'
        and (stage_decision.session_id, stage_decision.stage_id, stage_decision.workspace_id,
          stage_decision.factory_id, stage_decision.activation_number) =
        (manifest.routing_decision_session_id, manifest.routing_decision_stage_id, admission.workspace_id,
          admission.factory_id, admission.activation_number)
    cross join lateral (
      select case when admission.routing_scope = 'stage' then stage_decision.decision
        else admission.routing_decision end as decision
    ) routed_decision
    left join lateral (
      select internal.effective_factory_routing_execution(member.workspace_id, member.factory_id, member.session_id,
        manifest.stage_id) as receipt
    ) routed on manifest.routing_decision_session_id is not null
    where (cohort.workspace_id, cohort.factory_id, cohort.id) = (diagnosis.workspace_id, diagnosis.factory_id, diagnosis.cohort_id)
      and member.id = any(p_members)
  )
  select jsonb_build_object(
    'stageIds', array(select distinct stage_id from cited where stage_id is not null order by stage_id),
    'agentIds', array(select distinct agent_id from cited order by agent_id),
    'skillRevisionIds', array(select distinct id from cited cross join lateral unnest(skill_ids) skill(id) order by id),
    'scorerRevisionIds', array(select distinct scorer_id from cited where scorer_id is not null order by scorer_id),
    'routingRuleIds', array(select distinct rule_id from cited where rule_id is not null order by rule_id));
$function$;

create or replace function internal.build_factory_routing_canary_report(p_workspace_id uuid, p_factory_id uuid, p_canary_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  canary public.factory_routing_canaries;
  benchmark_key text;
  frozen_scorer_revision_id uuid;
  baseline_definition jsonb;
  baseline_primary jsonb;
  observed_at timestamptz := statement_timestamp();
  window_from timestamptz;
  window_to timestamptz;
  result jsonb;
begin
  select designation.* into canary
  from public.factory_routing_canaries designation
  where (designation.workspace_id, designation.factory_id) = (p_workspace_id, p_factory_id)
    and (p_canary_id is null or designation.id = p_canary_id)
  order by designation.activation_number desc limit 1;
  if not found then return null; end if;

  window_from := coalesce(p_from, canary.created_at);
  window_to := least(coalesce(p_to, observed_at), observed_at);
  if (p_from is not null and not isfinite(p_from)) or (p_to is not null and not isfinite(p_to))
      or window_from > window_to or (window_from = window_to and (p_from is not null or p_to is not null)) then
    raise exception 'The routing canary enrollment window is invalid.' using errcode = '22023';
  end if;

  select evidence.candidate_key, (evidence.evidence->>'scorerRevisionId')::uuid
  into benchmark_key, frozen_scorer_revision_id
  from public.factory_routing_activations reviewed
  join public.factory_routing_draft_evidence evidence
    on (evidence.workspace_id, evidence.factory_id, evidence.draft_id) =
       (reviewed.workspace_id, reviewed.factory_id, reviewed.benchmark_evidence_draft_id)
  where (reviewed.workspace_id, reviewed.factory_id, reviewed.activation_number, reviewed.revision_id) =
    (p_workspace_id, p_factory_id, canary.activation_number, canary.candidate_revision_id);

  select revision.definition_json::jsonb into baseline_definition
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) =
    (p_workspace_id, p_factory_id, canary.baseline_revision_id);

  select rule.value->'configuration' into baseline_primary
  from jsonb_array_elements(baseline_definition#>'{modelRouting,taskClasses}') task_class(value)
  join jsonb_array_elements(baseline_definition#>'{modelRouting,rules}') rule(value)
    on rule.value->>'taskClassId' = task_class.value->>'id'
  where task_class.value->>'slug' = canary.task_class_slug;

  with assignments as materialized (
    select admission.session_id, admission.routing_canary_arm as arm,
      admission.routing_canary_eligible as eligible, admission.selected_stage_ids[1] as stage_id,
      admission.github_repository_id as repository_id,
      override.session_id is not null as overridden,
      case when admission.routing_canary_arm = 'candidate' then
        admission.routing_decision->>'source' is distinct from 'primary'
        or admission.routing_execution->>'benchmarkCandidateKey' is distinct from benchmark_key
      else admission.routing_canary_baseline_execution is not null
        and admission.routing_canary_baseline_execution->'configuration' is distinct from baseline_primary
      end as fallback,
      case when admission.routing_canary_arm = 'candidate' then admission.routing_execution
        else admission.routing_canary_baseline_execution end as execution,
      admission.model_provider, admission.model_name,
      owner.phase_status = 'approved' or owner.archived_at is not null
        or owner.execution_exhausted_at is not null as workflow_closed,
      null::uuid as run_stage_id
    from public.session_factory_admission_inputs admission
    join public.sessions owner
      on (owner.workspace_id, owner.factory_id, owner.id) =
         (admission.workspace_id, admission.factory_id, admission.session_id)
    left join public.session_factory_routing_overrides override
      on (override.workspace_id, override.factory_id, override.activation_number, override.session_id) =
         (admission.workspace_id, admission.factory_id, admission.activation_number, admission.session_id)
    where (admission.workspace_id, admission.factory_id, admission.routing_canary_id, admission.activation_number) =
          (p_workspace_id, p_factory_id, canary.id, canary.activation_number)
      and admission.created_at >= window_from and admission.created_at < window_to
      and owner.execution_purpose = 'production' and owner.execute_pinned_definition
      and admission.routing_scope = 'session'
    union all
    -- Stage scope: the session's canary-eligible stage decision (else one
    -- ineligible assignment) carries membership and arm; only that stage's
    -- runs are measured.
    (select distinct on (decision.session_id) decision.session_id, decision.canary_arm as arm,
      decision.canary_eligible as eligible, decision.stage_id,
      admission.github_repository_id as repository_id,
      override.stage_id is not null as overridden,
      case when decision.canary_arm = 'candidate' then
        decision.decision->>'source' is distinct from 'primary'
        or decision.execution->>'benchmarkCandidateKey' is distinct from benchmark_key
      else decision.canary_baseline_execution is not null
        and decision.canary_baseline_execution->'configuration' is distinct from baseline_primary
      end as fallback,
      case when decision.canary_arm = 'candidate' then decision.execution
        else decision.canary_baseline_execution end as execution,
      admission.model_provider, admission.model_name,
      owner.phase_status = 'approved' or owner.archived_at is not null
        or owner.execution_exhausted_at is not null as workflow_closed,
      decision.stage_id as run_stage_id
    from public.session_factory_stage_routing_decisions decision
    join public.session_factory_admission_inputs admission
      on (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number) =
         (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number)
    join public.sessions owner
      on (owner.workspace_id, owner.factory_id, owner.id) =
         (admission.workspace_id, admission.factory_id, admission.session_id)
    left join public.session_factory_routing_overrides override
      on (override.workspace_id, override.factory_id, override.activation_number, override.session_id) =
         (admission.workspace_id, admission.factory_id, admission.activation_number, admission.session_id)
      and override.stage_id = decision.stage_id
    where (decision.workspace_id, decision.factory_id, decision.canary_id, decision.activation_number) =
          (p_workspace_id, p_factory_id, canary.id, canary.activation_number)
      and admission.routing_scope = 'stage'
      and admission.created_at >= window_from and admission.created_at < window_to
      and owner.execution_purpose = 'production' and owner.execute_pinned_definition
    order by decision.session_id, decision.canary_eligible desc, decision.stage_position)
  ), members as materialized (
    select * from assignments where eligible
  ), attempts as (
    select member.session_id, run.status::text as status,
      case when run.status in ('success', 'error', 'canceled') and run.finished_at between run.started_at and observed_at
        then extract(epoch from (run.finished_at - run.started_at)) * 1000 end as latency_ms,
      case when run.status not in ('success', 'error', 'canceled') then 'pending'
        when run.usage_finalized_at <= observed_at and run.total_cost_usd >= 0
          and run.total_cost_usd not in ('NaN'::numeric, 'Infinity'::numeric)
          and run.cost_provenance in ('measured', 'estimated') then run.cost_provenance
        else 'unavailable' end as cost_state,
      run.total_cost_usd as cost_usd,
      (run.model_provider, run.model_name, run.agent_id::text, run.agent_prompt_revision_id::text)
        is distinct from (
          -- Without a routed execution a stage-scoped member runs on its canary
          -- stage's own runtime when the baseline definition gives it one.
          coalesce(member.execution#>>'{configuration,harness}',
            case when member.run_stage_id is null then baseline_definition#>>'{agent,provider}'
              else internal.factory_definition_stage_agent(baseline_definition, member.run_stage_id)->>'provider' end,
            member.model_provider),
          coalesce(member.execution->>'modelName',
            case when member.run_stage_id is null then baseline_definition#>>'{agent,model}'
              else internal.factory_definition_stage_agent(baseline_definition, member.run_stage_id)->>'model' end,
            member.model_name),
          coalesce(member.execution#>>'{implementationAgent,agentId}', baseline_definition#>>'{implementationAgent,agentId}', run.agent_id::text),
          coalesce(member.execution#>>'{implementationAgent,promptRevisionId}', baseline_definition#>>'{implementationAgent,promptRevisionId}', run.agent_prompt_revision_id::text)
        ) or (member.execution is not null and (manifest.run_id is null
          or (manifest.worker_runtime, manifest.sandbox_provider, manifest.sandbox_connection_revision::text,
            manifest.agent_effort) is distinct from (
            member.execution#>>'{configuration,workerRuntime}', member.execution->>'sandboxProvider',
            member.execution->>'sandboxConnectionRevision', case when member.execution#>>'{configuration,harness}' = 'codex'
              then coalesce(member.execution->>'effort', 'xhigh') end))) as exposure_mismatch
    from members member
    join public.agent_runs run on (run.workspace_id, run.session_id) = (p_workspace_id, member.session_id)
    left join public.session_attempt_manifests manifest
      on (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.attempt_count) =
         (run.workspace_id, run.session_id, run.id, run.attempt_count)
    where run.started_at <= observed_at
      and (member.run_stage_id is null or run.stage_id = member.run_stage_id)
  ), usage_by_session as (
    select session_id, count(*) as started, count(*) filter (where status = 'success') as succeeded,
      count(*) filter (where status = 'error') as failed, count(*) filter (where status = 'canceled') as canceled,
      count(*) filter (where status not in ('success', 'error', 'canceled')) as pending,
      count(*) filter (where cost_state = 'measured') as measured,
      count(*) filter (where cost_state = 'estimated') as estimated,
      count(*) filter (where cost_state = 'unavailable') as unavailable,
      count(*) filter (where cost_state = 'pending') as pending_cost,
      sum(cost_usd) filter (where cost_state in ('measured', 'estimated')) as known_spend,
      count(latency_ms) as measured_latencies, sum(latency_ms) as measured_wall_ms,
      bool_or(exposure_mismatch) as exposure_mismatch
    from attempts group by session_id
  ), session_evidence as materialized (
    select member.*, usage.started, usage.succeeded, usage.failed, usage.canceled, usage.pending,
      usage.measured, usage.estimated, usage.unavailable, usage.pending_cost, usage.known_spend,
      coalesce(usage.exposure_mismatch, false) as exposure_mismatch,
      case when member.workflow_closed and not open_jobs.present and usage.measured + usage.estimated = usage.started
        then usage.known_spend end as complete_spend,
      case when member.workflow_closed and not open_jobs.present and usage.measured_latencies = usage.started
        then usage.measured_wall_ms end as complete_wall_ms,
      score.status as score_status, score.numeric_score, score.scoring_contract
    from members member
    left join usage_by_session usage using (session_id)
    cross join lateral (
      select exists (select 1 from public.agent_jobs job
        where (job.workspace_id, job.session_id) = (p_workspace_id, member.session_id)
          and job.status in ('queued', 'started', 'running')) as present
    ) open_jobs
    -- Fix the observed quality target before looking at samples or judgments.
    -- The first approved output of the matching stage is stable after reruns.
    left join lateral (
      select artifact as item
      from public.session_stage_approval_receipts approval
      join public.session_artifacts artifact
        on (artifact.workspace_id, artifact.session_id, artifact.stage_id, artifact.id, artifact.version) =
           (approval.workspace_id, approval.session_id, approval.stage_id, approval.artifact_id, approval.artifact_version)
      where (approval.workspace_id, approval.session_id, approval.stage_id) =
        (p_workspace_id, member.session_id, member.stage_id) and approval.approved_at <= observed_at
      order by approval.approval_number limit 1
    ) accepted on true
    left join lateral internal.factory_session_artifact_producer(accepted.item, member.repository_id) producer on true
    left join lateral (
      select case
          when sample.outcome <> 'sampled' then sample.outcome
          when skipped.sample_receipt_id is not null or job.status = 'canceled' then 'skipped'
          when job.status in ('queued', 'claimed') or job.id is null then 'pending'
          when job.status = 'succeeded' then case
            when receipt.status in ('pass', 'fail') and receipt.profile_revision_id is null then 'inconclusive'
            else receipt.status end
          else 'error' end as status,
        case when job.status = 'succeeded' and receipt.status in ('pass', 'fail')
          and receipt.profile_revision_id is not null
          and receipt.result#>>'{score,kind}' = 'numeric' then (receipt.result#>>'{score,value}')::numeric end as numeric_score,
        case when job.status = 'succeeded' and receipt.status in ('pass', 'fail')
          and receipt.profile_revision_id is not null then jsonb_build_array(
          sample.policy_id, receipt.profile_revision_id, receipt.provider_name, receipt.provider_model,
          receipt.adapter_runtime, receipt.worker_runtime, receipt.result#>>'{score,kind}') end as scoring_contract
      from public.factory_scorer_sample_receipts sample
      left join public.factory_scorer_admission_skips skipped on skipped.sample_receipt_id = sample.id
      left join public.factory_evaluation_jobs job
        on (job.workspace_id, job.factory_id, job.session_id, job.run_id, job.scorer_revision_id, job.sample_receipt_id, job.target_commit_sha) =
           (sample.workspace_id, sample.factory_id, sample.session_id, sample.run_id, sample.scorer_revision_id, sample.id, sample.target_commit_sha)
        and job.source_attempt_id is null
      left join lateral (
        select recorded.* from public.factory_evaluation_receipts recorded
        where (recorded.workspace_id, recorded.factory_id, recorded.session_id, recorded.run_id,
          recorded.scorer_revision_id, recorded.job_id, recorded.sample_receipt_id, recorded.target_commit_sha) =
          (job.workspace_id, job.factory_id, job.session_id, job.run_id,
            job.scorer_revision_id, job.id, job.sample_receipt_id, job.target_commit_sha)
          and recorded.finished_at <= observed_at
        order by recorded.attempt_number desc limit 1
      ) receipt on true
      where (sample.workspace_id, sample.factory_id, sample.session_id, sample.run_id, sample.attempt_count,
        sample.scorer_revision_id, sample.target_commit_sha) = (p_workspace_id, p_factory_id, member.session_id,
        producer.run_id, producer.attempt_count, frozen_scorer_revision_id, producer.commit_sha)
        and sample.benchmark_trial_id is null and sample.policy_id is not null and sample.created_at <= observed_at
      order by (job.id is not null) desc, sample.created_at, sample.id limit 1
    ) score on true
  ), score_semantics as (
    select count(distinct scoring_contract) > 1 as mixed from session_evidence
  ), arm_totals as (
    select arm.name, count(evidence.session_id) as assignments,
      count(evidence.complete_spend) as spend_support, count(evidence.complete_wall_ms) as latency_support,
      count(*) filter (where evidence.score_status in ('pass', 'fail')) as score_support,
      coalesce(sum(evidence.unavailable + evidence.pending_cost), 0) > 0 as incomplete_usage,
      coalesce(bool_or(evidence.overridden or evidence.fallback or evidence.exposure_mismatch), false) as deviated,
      jsonb_build_object(
        'assignedSessions', count(evidence.session_id), 'startedSessions', count(evidence.started),
        'startedAttempts', coalesce(sum(evidence.started), 0), 'succeededAttempts', coalesce(sum(evidence.succeeded), 0),
        'failedAttempts', coalesce(sum(evidence.failed), 0), 'canceledAttempts', coalesce(sum(evidence.canceled), 0),
        'pendingAttempts', coalesce(sum(evidence.pending), 0),
        'overriddenSessions', count(*) filter (where evidence.overridden),
        'fallbackSessions', count(*) filter (where evidence.fallback),
        'exposureMismatchSessions', count(*) filter (where evidence.exposure_mismatch),
        'measuredCostAttempts', coalesce(sum(evidence.measured), 0), 'estimatedCostAttempts', coalesce(sum(evidence.estimated), 0),
        'unavailableCostAttempts', coalesce(sum(evidence.unavailable), 0), 'pendingCostAttempts', coalesce(sum(evidence.pending_cost), 0),
        'knownSpendUsd', sum(evidence.known_spend), 'completeSpendSessions', count(evidence.complete_spend),
        'meanSpendUsd', avg(evidence.complete_spend), 'knownLatencySessions', count(evidence.complete_wall_ms),
        'meanLatencyMs', avg(evidence.complete_wall_ms),
        'scoredSessions', count(*) filter (where evidence.score_status in ('pass', 'fail')),
        'scorePasses', count(*) filter (where evidence.score_status = 'pass'),
        'scoreFailures', count(*) filter (where evidence.score_status = 'fail'),
        'scoreInconclusiveSessions', count(*) filter (where evidence.score_status = 'inconclusive'),
        'scorePendingSessions', count(*) filter (where evidence.score_status = 'pending'),
        'scoreNotSampledSessions', count(*) filter (where evidence.score_status = 'not_sampled'),
        'unavailableScoreSessions', count(evidence.session_id) filter (where coalesce(evidence.score_status, '') not in ('pass', 'fail')),
        'meanNumericScore', case when not (select mixed from score_semantics) then avg(evidence.numeric_score) end
      ) as metrics
    from (values ('baseline'), ('candidate')) as arm(name)
    left join session_evidence evidence on evidence.arm = arm.name
    group by arm.name
  ), reliability as (
    select array_remove(array[
      case when min(assignments) < canary.minimum_support then 'insufficient_enrollment' end,
      case when min(score_support) < canary.minimum_support then 'insufficient_quality' end,
      case when min(spend_support) < canary.minimum_support then 'insufficient_spend' end,
      case when min(latency_support) < canary.minimum_support then 'insufficient_latency' end,
      case when (select mixed from score_semantics) then 'incomparable_scores' end,
      case when bool_or(incomplete_usage) then 'incomplete_usage' end,
      case when bool_or(deviated) then 'exposure_deviations' end
    ], null) as reasons
    from arm_totals
  )
  select jsonb_build_object(
    'canary', jsonb_build_object(
      'id', canary.id, 'activationNumber', canary.activation_number, 'baselineActivationNumber', canary.baseline_activation_number,
      'candidateRevisionId', canary.candidate_revision_id, 'baselineRevisionId', canary.baseline_revision_id,
      'taskClassId', canary.task_class_id, 'taskClassSlug', canary.task_class_slug,
      'candidateBps', canary.candidate_bps, 'minimumSupport', canary.minimum_support, 'createdAt', canary.created_at,
      'scorerRevisionId', frozen_scorer_revision_id),
    'window', jsonb_build_object('from', window_from, 'to', window_to, 'asOf', observed_at),
    'status', case when cardinality(reliability.reasons) = 0 then 'comparable' else 'inconclusive' end,
    'reasons', to_jsonb(reliability.reasons),
    'outsideClassSessions', (select count(*) from assignments where not eligible),
    'baseline', (select metrics from arm_totals where name = 'baseline'),
    'candidate', (select metrics from arm_totals where name = 'candidate')
  ) into result from reliability;
  return result;
end;
$function$;
