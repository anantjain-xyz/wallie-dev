-- invariant-oracle: allow NoStrandedInProgress -- cancels fixture jobs by a direct write before inspecting their history
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '59100000-0000-4000-8000-000000000001';

select public.set_git_continuity_release(true, revision, 'Stage-aware routing inspection fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.rid(slot integer) returns uuid language sql immutable as $$
  select ('59100000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Reference readers: the exact bodies these functions had before this change
-- (taken from the live database). Session-scoped sessions must keep returning
-- exactly these results.
create function pg_temp.legacy_run_routing_decision(target_workspace_id uuid, target_run_id uuid, target_attempt_count integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with recorded as (
    select admission.workspace_id, admission.factory_id, admission.routing_decision as decision,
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
    left join public.factory_definition_drafts draft
      on (draft.workspace_id, draft.factory_id, draft.id) =
         (revision.workspace_id, revision.factory_id, revision.source_draft_id)
    where manifest.workspace_id = target_workspace_id and manifest.run_id = target_run_id
      and manifest.attempt_count = target_attempt_count and admission.routing_decision is not null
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
    ) end)
  from recorded history
$function$;

create function pg_temp.legacy_run_routing_override(target_workspace_id uuid, target_run_id uuid, target_attempt_count integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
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
  where (manifest.workspace_id, manifest.run_id, manifest.attempt_count) =
    (target_workspace_id, target_run_id, target_attempt_count)
    and auth.uid() is not null and internal.can_access_session(owner.id)
$function$;

create function pg_temp.legacy_edit_grant(diagnosis internal.factory_diagnoses, p_members uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with cited as materialized (
    select coalesce(manifest.stage_id, run.stage_id)::text as stage_id, cohort.agent_id::text as agent_id,
      manifest.definition_skill_ids as skill_ids, member.scorer_revision_id::text as scorer_id,
      case when manifest.routing_decision_session_id is not null
        and admission.routing_decision->>'source' = 'primary'
        and admission.routing_decision->'configuration' = routed.receipt->'configuration'
        and routed.receipt#>>'{configuration,definitionRevisionId}' = member.execution_revision_id::text
        then admission.routing_decision->>'ruleId' end as rule_id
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
    left join lateral (
      select internal.effective_factory_routing_execution(member.workspace_id, member.factory_id, member.session_id) as receipt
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

create function pg_temp.legacy_record_cohort_member(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid, p_run_id uuid, p_run_attempt_count integer, p_source_kind text, p_symptom_key text, p_observed_at timestamp with time zone, p_target_commit_sha text, p_evaluation_attempt_id uuid DEFAULT NULL::uuid, p_evaluation_job_id uuid DEFAULT NULL::uuid, p_scorer_revision_id uuid DEFAULT NULL::uuid, p_validation_record_key text DEFAULT NULL::text, p_target_tree_sha text DEFAULT NULL::text)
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
    case when admission.routing_decision->>'taskClassId' is not null
      then admission.routing_decision->>'taskClassSlug' end as task_class_slug,
    coalesce(admission.selected_stage_ids[1], manifest.stage_id, run.stage_id, owner.id) as unclassified_scope_id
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
  left join lateral (
    select internal.effective_factory_routing_execution(owner.workspace_id, owner.factory_id, owner.id) as receipt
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

create function pg_temp.legacy_canary_report(p_workspace_id uuid, p_factory_id uuid, p_canary_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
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
        or owner.execution_exhausted_at is not null as workflow_closed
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
          coalesce(member.execution#>>'{configuration,harness}', baseline_definition#>>'{agent,provider}', member.model_provider),
          coalesce(member.execution->>'modelName', baseline_definition#>>'{agent,model}', member.model_name),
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

-- Fixture --------------------------------------------------------------------------
--
-- Stages A (plan, 21), B (build, 22) and C (ship, 23). Sessions are admitted on
-- a plain definition; the routed pin, the admission scopes, stage decisions,
-- overrides, runs and attempt manifests are fixture rows written as the table
-- owner, as nothing writes stage scope yet.

insert into auth.users(id, email) values (pg_temp.rid(1), 'stage-routing-inspection-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rid(10), 'stage-routing-inspection', 'Stage routing inspection');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rid(11), pg_temp.rid(10), pg_temp.rid(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.rid(20), pg_temp.rid(10), 'Pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name) values
  (pg_temp.rid(21), pg_temp.rid(20), pg_temp.rid(10), 1, 'plan', 'Plan'),
  (pg_temp.rid(22), pg_temp.rid(20), pg_temp.rid(10), 2, 'build', 'Build'),
  (pg_temp.rid(23), pg_temp.rid(20), pg_temp.rid(10), 3, 'ship', 'Ship');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  (pg_temp.rid(30), pg_temp.rid(10), 59100001, 'https://github.com/settings/installations/59100001', 5910,
   'Organization', 'fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  (pg_temp.rid(31), pg_temp.rid(10), pg_temp.rid(30), 59100011, 'stage-routing-inspection',
   'fixture/stage-routing-inspection', true, 'https://github.com/fixture/stage-routing-inspection', 'main');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential) values
  (pg_temp.rid(1), 'platform_api_key', 'stage-routing-inspection-ciphertext');
insert into public.workspace_sandbox_settings(workspace_id, active_provider) values (pg_temp.rid(10), 'e2b')
  on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
  values (pg_temp.rid(10), 'stage-routing-inspection-sandbox-ciphertext');

create temp table fixture_scope as
select f.workspace_id, f.id as factory_id from public.factories f where f.workspace_id = pg_temp.rid(10) and f.is_default;
create function pg_temp.factory() returns uuid language sql stable as $$ select factory_id from fixture_scope $$;
create temp table fixture_agent as
select jsonb_build_object('agentId', agent.id, 'promptRevisionId', revision.id, 'promptMd', revision.prompt_md,
  'promptSha256', revision.prompt_sha256) as body
from public.factory_agents agent join fixture_scope scope using (workspace_id, factory_id)
join public.factory_agent_prompt_revisions revision on revision.agent_id = agent.id and revision.revision_number = 1
where agent.is_default;

create function pg_temp.stage(p_slot integer, p_slug text) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', pg_temp.rid(p_slot), 'slug', p_slug, 'name', initcap(p_slug), 'description', '',
    'promptTemplateMd', initcap(p_slug) || ' {{session.title}}.', 'anyoneCanApprove', true,
    'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb)
$$;
create function pg_temp.definition(p_extra jsonb default '{}'::jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
    'pipelineId', pg_temp.rid(20), 'repositoryId', pg_temp.rid(31),
    'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null,
    'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', 'high',
      'concurrencyLimit', 1, 'stallTimeoutMs', 900000, 'maxRetries', 3, 'maxTurns', 5),
    'stages', jsonb_build_array(pg_temp.stage(21, 'plan'), pg_temp.stage(22, 'build'), pg_temp.stage(23, 'ship')))
    || p_extra
$$;
create function pg_temp.digest(p_definition jsonb) returns text language sql immutable as $$
  select encode(sha256(convert_to(p_definition::text, 'UTF8')), 'hex')
$$;
create function pg_temp.add_revision(p_slot integer, p_definition jsonb) returns void language sql as $$
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.rid(p_slot), workspace_id, factory_id, 1, p_definition::text, pg_temp.digest(p_definition), pg_temp.rid(1)
  from fixture_scope
$$;

select pg_temp.add_revision(600, pg_temp.definition());
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, pg_temp.rid(600), 1, pg_temp.rid(1) from fixture_scope;
insert into public.sandbox_capability_checks(workspace_id, github_repository_id, status, capabilities,
  sandbox_provider, agent_provider, agent_model, sandbox_connection_revision, factory_definition_digest, checked_at)
select c.workspace_id, pg_temp.rid(31), 'success',
  (select jsonb_object_agg(probe, jsonb_build_object('ok', true, 'detail', null))
    from unnest(array['git','node','packageManager','agentCli','playwrightPackage','chromium','screenshotSmoke']) probe),
  'e2b', 'codex', 'gpt-5.5', c.connection_revision, pg_temp.digest(pg_temp.definition()), clock_timestamp()
from public.workspace_e2b_sandbox_connections c where c.workspace_id = pg_temp.rid(10);

create function pg_temp.admit(p_title text) returns uuid language sql as $$
  select created.session_id from public.create_session_with_first_job(
    pg_temp.rid(10), pg_temp.rid(11), p_title, 'Stage routing inspection fixture', 'codex', 'gpt-5.5',
    session_github_repository_id => pg_temp.rid(31)) created
$$;
create temp table fixture_sessions(label text primary key, id uuid not null, scope text not null);
-- Session-scoped sessions are admitted first so a canary window can hold only them.
insert into fixture_sessions values
  ('routed', pg_temp.admit('Session-scoped canary candidate with override'), 'session'),
  ('routed-plain', pg_temp.admit('Session-scoped routed without canary'), 'session'),
  ('routed-baseline', pg_temp.admit('Session-scoped canary baseline'), 'session'),
  ('plain', pg_temp.admit('Session-scoped unrouted'), 'session');
create temp table fixture_boundary as select clock_timestamp() as at;
insert into fixture_sessions values
  ('stage', pg_temp.admit('Stage-scoped: canary plan, routed build, unrouted ship'), 'stage'),
  ('stage2', pg_temp.admit('Stage-scoped canary baseline'), 'stage'),
  ('stage-outside', pg_temp.admit('Stage-scoped outside the canary class'), 'stage');
create function pg_temp.sid(p_label text) returns uuid language sql stable as $$
  select id from fixture_sessions where label = p_label
$$;

-- The routed target revision and the pinned definition with a routing policy.
select pg_temp.add_revision(601, pg_temp.definition() || jsonb_build_object('implementationAgent', body))
from fixture_agent;
select pg_temp.add_revision(602, pg_temp.definition(jsonb_build_object(
  'modelRouting', jsonb_build_object('version', 1, 'taskClasses', jsonb_build_array(
      jsonb_build_object('id', pg_temp.rid(901), 'slug', 'plan', 'name', 'Plan work'),
      jsonb_build_object('id', pg_temp.rid(902), 'slug', 'build', 'name', 'Build work')),
    'rules', '[]'::jsonb, 'onUnmatched', '{"kind":"escalate"}'::jsonb),
  'implementationAgent', body))) from fixture_agent;

create function pg_temp.execution(p_model text, p_key text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'configuration', jsonb_build_object('agentId', agent.body->'agentId', 'definitionRevisionId', pg_temp.rid(601),
      'experimentId', pg_temp.rid(801), 'qualificationId', pg_temp.rid(802),
      'harness', 'codex', 'modelKey', 'openai/' || p_model, 'workerRuntime', 'workerd'),
    'modelName', p_model, 'effort', 'low', 'sandboxProvider', 'e2b',
    'definitionDigest', revision.canonical_digest, 'implementationAgent', agent.body - 'promptMd',
    -- A candidate key is a SHA-256 digest, as the app's receipt contract requires.
    'benchmarkCandidateKey', encode(sha256(convert_to(p_key, 'UTF8')), 'hex'))
  from fixture_agent agent cross join public.factory_definition_revisions revision
  where revision.id = pg_temp.rid(601)
$$;
create function pg_temp.decision(p_execution jsonb, p_class integer, p_rule integer) returns jsonb
language sql immutable as $$
  select jsonb_build_object('version', 1, 'mode', 'active', 'disposition', 'selected', 'source', 'primary',
    'reason', 'qualified', 'initialReason', null, 'policyRevisionId', pg_temp.rid(602),
    'policyDigest', repeat('f', 64),
    'ruleId', pg_temp.rid(p_rule), 'taskClassId', pg_temp.rid(p_class),
    'taskClassSlug', case p_class when 901 then 'plan' else 'build' end,
    'configuration', p_execution->'configuration', 'benchmarkCandidateKey', p_execution->'benchmarkCandidateKey')
$$;
create function pg_temp.shadow() returns jsonb language sql immutable as $$
  select '{"version":1,"mode":"shadow","disposition":"selected"}'::jsonb
$$;

-- Retire the admission runs; the fixture adds its own attempts per stage.
update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
where session_id in (select id from fixture_sessions);
update public.agent_jobs set status = 'canceled' where session_id in (select id from fixture_sessions);

-- Fixture rows below are written as the table owner with triggers and
-- foreign-key checks bypassed, as no writer produces stage scope yet.
set local session_replication_role = replica;

-- A reviewed canary at the sessions' activation.
insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id, draft_id,
  draft_digest, benchmark_evidence_draft_id, reviewed_by_member_id, reviewed_targets)
select workspace_id, factory_id, 1, pg_temp.rid(600), pg_temp.rid(800), repeat('c', 64), pg_temp.rid(800),
  pg_temp.rid(11), '[]'::jsonb from fixture_scope;
insert into public.factory_routing_canaries(id, workspace_id, factory_id, activation_number, baseline_activation_number,
  candidate_revision_id, baseline_revision_id, task_class_id, task_class_slug, candidate_bps)
select pg_temp.rid(700), workspace_id, factory_id, 1, 0, pg_temp.rid(601), pg_temp.rid(600), pg_temp.rid(901),
  'plan', 5000 from fixture_scope;

update public.sessions set factory_definition_revision_id = pg_temp.rid(602)
where id in (select id from fixture_sessions);
update public.session_factory_admission_inputs admission
set definition_revision_id = pg_temp.rid(602), definition_digest = (select canonical_digest
    from public.factory_definition_revisions where id = pg_temp.rid(602)),
  routing_scope = fixture.scope,
  routing_decision = case fixture.label
    when 'routed' then pg_temp.decision(pg_temp.execution('gpt-5.5-routed', 'routed-key'), 901, 911)
    when 'routed-plain' then pg_temp.decision(pg_temp.execution('gpt-5.5-routed', 'routed-key'), 901, 911)
    when 'routed-baseline' then pg_temp.shadow() end,
  routing_execution = case when fixture.label in ('routed', 'routed-plain')
    then pg_temp.execution('gpt-5.5-routed', 'routed-key') end,
  routing_canary_id = case when fixture.label in ('routed', 'routed-baseline') then pg_temp.rid(700) end,
  routing_canary_arm = case fixture.label when 'routed' then 'candidate' when 'routed-baseline' then 'baseline' end,
  routing_canary_eligible = case when fixture.label in ('routed', 'routed-baseline') then true end,
  routing_canary_bucket = case fixture.label when 'routed' then 10 when 'routed-baseline' then 9000 end,
  routing_canary_baseline_execution = case when fixture.label = 'routed-baseline'
    then pg_temp.execution('gpt-5.5-base', 'base-key') end
from fixture_sessions fixture
where admission.session_id = fixture.id;

-- Overrides: the session-wide override of a session-scoped admission, an
-- override of stage A only, and a session-wide override a stage-scoped
-- admission ignores.
insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id,
  target, actor_member_id, reason, routing_execution, stage_id)
select pg_temp.sid(label), pg_temp.rid(10), pg_temp.factory(), 1, pg_temp.rid(911), 'primary', pg_temp.rid(11),
  reason, pg_temp.execution('gpt-5.5-override', 'override-key'), stage_id
from (values ('routed', 'Session override', null::uuid), ('stage', 'Plan override', pg_temp.rid(21)),
  ('stage2', 'Ignored session-wide override', null)) o(label, reason, stage_id);

-- Attempts: every session runs attempts on several stages.
create temp table fixture_runs(label text, stage integer, attempt integer, id uuid default gen_random_uuid(),
  primary key (label, attempt));
insert into fixture_runs(label, stage, attempt) values
  ('routed', 21, 11), ('routed', 22, 12), ('routed', 23, 13),
  ('routed-plain', 21, 11), ('routed-plain', 22, 12),
  ('routed-baseline', 21, 11), ('routed-baseline', 22, 12), ('routed-baseline', 23, 13),
  ('plain', 21, 11), ('plain', 22, 12),
  ('stage', 21, 11), ('stage', 21, 12), ('stage', 22, 13), ('stage', 23, 14),
  ('stage2', 21, 11), ('stage2', 22, 12),
  ('stage-outside', 21, 11);
create function pg_temp.run(p_label text, p_attempt integer) returns uuid language sql stable as $$
  select id from fixture_runs where (label, attempt) = (p_label, p_attempt)
$$;

insert into public.agent_runs
select populated.* from fixture_runs fixture
cross join lateral (
  select run as source from public.agent_runs run where run.session_id = pg_temp.sid(fixture.label)
  order by run.created_at limit 1
) first
cross join lateral jsonb_populate_record(first.source, jsonb_build_object('id', fixture.id,
  'stage_id', pg_temp.rid(fixture.stage), 'attempt_count', fixture.attempt, 'status', 'error',
  'started_at', clock_timestamp() - interval '10 minutes', 'finished_at', clock_timestamp() - interval '5 minutes',
  'created_at', clock_timestamp() - interval '10 minutes')) populated;
set local session_replication_role = origin;

-- Manifests link the way internal.pin_attempt_model_routing_admission does:
-- session scope links the routed admission; stage scope links the run's stage
-- decision, and nothing when that stage has none.
create function pg_temp.add_manifests(p_scope text) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  insert into public.session_attempt_manifests(run_id, workspace_id, session_id, job_id, attempt_count, stage_id,
    definition_provenance, definition_revision_id, definition_digest, definition_skill_ids, definition_tool_ids,
    repository_id, repository_full_name, base_branch, initial_base_sha, input_sha, checkout_sha, prompt_sha256,
    prompt_utf8_bytes, renderer_version, predecessors, worker_runtime, run_type, model_provider, model_name,
    routing_decision_session_id, routing_decision_stage_id)
  select run.id, run.workspace_id, run.session_id, run.agent_job_id, run.attempt_count, run.stage_id, 'pinned',
    admission.definition_revision_id, admission.definition_digest, '{}', '{}', pg_temp.rid(31),
    'fixture/stage-routing-inspection', 'main', repeat('a', 40), repeat('a', 40), repeat('a', 40), repeat('b', 64),
    10, 1, '[]', 'workerd', 'code', run.model_provider, run.model_name,
    case when admission.routing_scope = 'stage' then decision.session_id
      when admission.routing_decision is not null then admission.session_id end,
    decision.stage_id
  from fixture_runs fixture
  join public.agent_runs run on run.id = fixture.id
  join public.session_factory_admission_inputs admission on admission.session_id = run.session_id
  left join public.session_factory_stage_routing_decisions decision
    on admission.routing_scope = 'stage' and (decision.session_id, decision.stage_id) = (run.session_id, run.stage_id)
  where admission.routing_scope = p_scope;
  set local session_replication_role = origin;
end;
$$;

create function pg_temp.inspect(p_label text, p_attempt integer) returns jsonb language sql stable as $$
  select public.get_run_routing_decision(pg_temp.rid(10), pg_temp.run(p_label, p_attempt), p_attempt)
$$;
create function pg_temp.legacy_inspect(p_label text, p_attempt integer) returns jsonb language sql stable as $$
  select pg_temp.legacy_run_routing_decision(pg_temp.rid(10), pg_temp.run(p_label, p_attempt), p_attempt)
    || jsonb_build_object('override',
      pg_temp.legacy_run_routing_override(pg_temp.rid(10), pg_temp.run(p_label, p_attempt), p_attempt))
$$;
create function pg_temp.report(p_to timestamptz default null) returns jsonb language sql stable as $$
  select internal.build_factory_routing_canary_report(pg_temp.rid(10), pg_temp.factory(), pg_temp.rid(700),
    clock_timestamp() - interval '1 hour', p_to)
$$;
create function pg_temp.legacy_report(p_to timestamptz default null) returns jsonb language sql stable as $$
  select pg_temp.legacy_canary_report(pg_temp.rid(10), pg_temp.factory(), pg_temp.rid(700),
    clock_timestamp() - interval '1 hour', p_to)
$$;
-- The report's window ends are fixed per call; compare everything else.
create function pg_temp.report_body(p_report jsonb) returns jsonb language sql immutable as $$
  select p_report - 'window'
$$;

-- Cohort membership a recorder would write for a run, rolled back afterwards.
-- Members reference validation evidence the fixture does not hold, so
-- recording bypasses foreign-key checks.
create function pg_temp.cohort_snapshot(p_legacy boolean, p_label text, p_attempt integer) returns jsonb
language plpgsql as $$
declare result jsonb;
begin
  begin
    set local session_replication_role = replica;
    if p_legacy then
      perform pg_temp.legacy_record_cohort_member(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label),
        pg_temp.run(p_label, p_attempt), p_attempt, 'validation', 'parity', '2026-12-01T00:00:00Z',
        repeat('d', 40), null, null, null, 'parity-key', repeat('e', 40));
    else
      perform internal.record_factory_failure_cohort_member(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label),
        pg_temp.run(p_label, p_attempt), p_attempt, 'validation', 'parity', '2026-12-01T00:00:00Z',
        repeat('d', 40), null, null, null, 'parity-key', repeat('e', 40));
    end if;
    select jsonb_build_object(
      'cohort', to_jsonb(cohort) - array['id', 'created_at', 'updated_at'],
      'member', to_jsonb(member) - array['id', 'cohort_id', 'created_at', 'updated_at'])
    into result
    from internal.factory_failure_cohort_members member
    join internal.factory_failure_cohorts cohort on cohort.id = member.cohort_id
    where member.run_id = pg_temp.run(p_label, p_attempt);
    raise exception 'fixture rollback';
  exception when raise_exception then
    if sqlerrm <> 'fixture rollback' then raise; end if;
  end;
  set local session_replication_role = origin;
  return result;
end;
$$;
create function pg_temp.record(p_label text, p_attempt integer, p_symptom text) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  perform internal.record_factory_failure_cohort_member(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label),
    pg_temp.run(p_label, p_attempt), p_attempt, 'validation', p_symptom, '2026-12-01T00:00:00Z',
    repeat('d', 40), null, null, null, 'fixture-key', repeat('e', 40));
  set local session_replication_role = origin;
end;
$$;
create function pg_temp.member(p_label text, p_attempt integer) returns internal.factory_failure_cohort_members
language sql stable as $$
  select member.* from internal.factory_failure_cohort_members member where member.run_id = pg_temp.run(p_label, p_attempt)
$$;
create function pg_temp.cohort(p_label text, p_attempt integer) returns internal.factory_failure_cohorts
language sql stable as $$
  select cohort.* from internal.factory_failure_cohorts cohort where cohort.id = (pg_temp.member(p_label, p_attempt)).cohort_id
$$;
create function pg_temp.diagnosis(p_cohort uuid) returns internal.factory_diagnoses language sql stable as $$
  select jsonb_populate_record(null::internal.factory_diagnoses, jsonb_build_object(
    'workspace_id', pg_temp.rid(10), 'factory_id', pg_temp.factory(), 'cohort_id', p_cohort))
$$;
create function pg_temp.grant_for(p_labels text[], p_attempts integer[], p_legacy boolean default false) returns jsonb
language sql stable as $$
  select case when p_legacy then pg_temp.legacy_edit_grant(pg_temp.diagnosis(cohort_id), members)
    else internal.factory_improvement_edit_grant(pg_temp.diagnosis(cohort_id), members) end
  from (
    select min(member.cohort_id::text)::uuid as cohort_id, array_agg(member.id) as members
    from unnest(p_labels, p_attempts) cited(label, attempt)
    join internal.factory_failure_cohort_members member on member.run_id = pg_temp.run(cited.label, cited.attempt)
  ) cited
$$;

-- Session-scope parity, before any stage decision exists ---------------------------------

select pg_temp.add_manifests('session');
set local request.jwt.claim.role = 'authenticated';

select ok(pg_temp.inspect('routed', 11) ? 'decision' and pg_temp.inspect('routed', 11)->'override' <> 'null'::jsonb,
  'the session-scoped canary fixture records a decision and an override');
select ok(pg_temp.inspect('routed-plain', 12) ? 'decision' and pg_temp.inspect('plain', 11) is null,
  'the session-scoped fixtures cover a routed and an unrouted session');
create function pg_temp.assert_inspection_parity(p_phase text) returns setof text language plpgsql as $$
declare fixture record;
begin
  for fixture in select run.label, run.attempt from fixture_runs run join fixture_sessions s using (label)
    where s.scope = 'session' order by 1, 2 loop
    return next is(pg_temp.inspect(fixture.label, fixture.attempt), pg_temp.legacy_inspect(fixture.label, fixture.attempt),
      format('%s: Run Inspector routing for %s attempt %s matches the previous reader', p_phase, fixture.label,
        fixture.attempt));
    return next is(internal.get_run_routing_override(pg_temp.rid(10), pg_temp.run(fixture.label, fixture.attempt),
        fixture.attempt),
      pg_temp.legacy_run_routing_override(pg_temp.rid(10), pg_temp.run(fixture.label, fixture.attempt), fixture.attempt),
      format('%s: the routing override for %s attempt %s matches the previous reader', p_phase, fixture.label,
        fixture.attempt));
    return next is(pg_temp.cohort_snapshot(false, fixture.label, fixture.attempt),
      pg_temp.cohort_snapshot(true, fixture.label, fixture.attempt),
      format('%s: cohort attribution for %s attempt %s matches the previous recorder', p_phase, fixture.label,
        fixture.attempt));
  end loop;
end;
$$;
select * from pg_temp.assert_inspection_parity('before stage decisions');
select ok(pg_temp.cohort_snapshot(false, 'routed', 11)#>>'{cohort,task_class_slug}' = 'plan'
    and pg_temp.cohort_snapshot(false, 'plain', 11)#>>'{cohort,unclassified_scope_id}' = pg_temp.rid(21)::text,
  'the cohort parity fixture covers a classified and an unclassified session');
select is(pg_temp.report_body(pg_temp.report()), pg_temp.report_body(pg_temp.legacy_report()),
  'before stage decisions the canary report matches the previous report');
select is((pg_temp.report()#>>'{candidate,startedAttempts}')::integer, 3,
  'the session-scoped candidate counts the runs of every stage');

-- Stage decisions --------------------------------------------------------------------------

insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
  activation_number, stage_position, stage_slug, decision, execution, canary_id, canary_arm, canary_eligible,
  canary_bucket, canary_baseline_execution)
select pg_temp.sid(d.label), pg_temp.rid(d.stage), pg_temp.rid(10), pg_temp.factory(), 1, d.stage - 20, d.slug,
  d.decision, d.execution, d.canary_id, d.arm, d.eligible, d.bucket, d.baseline
from (values
  ('stage', 21, 'plan', pg_temp.decision(pg_temp.execution('gpt-5.5-plan', 'plan-key'), 901, 911),
    pg_temp.execution('gpt-5.5-plan', 'plan-key'), pg_temp.rid(700), 'candidate', true, 20, null::jsonb),
  ('stage', 22, 'build', pg_temp.decision(pg_temp.execution('gpt-5.5-build', 'build-key'), 902, 912),
    pg_temp.execution('gpt-5.5-build', 'build-key'), null, null, null, null, null),
  ('stage2', 21, 'plan', pg_temp.shadow(), null, pg_temp.rid(700), 'baseline', true, 9100,
    pg_temp.execution('gpt-5.5-base', 'base-key')),
  ('stage-outside', 21, 'plan', pg_temp.shadow(), null, pg_temp.rid(700), 'baseline', false, null, null)
) d(label, stage, slug, decision, execution, canary_id, arm, eligible, bucket, baseline);
select pg_temp.add_manifests('stage');
select is((select count(*) from public.session_attempt_manifests manifest join fixture_runs run on run.id = manifest.run_id
    where run.label like 'stage%' and manifest.routing_decision_stage_id is not null), 5::bigint,
  'stage-scoped attempts link the decision of their own stage only');

-- Run inspection ------------------------------------------------------------------------------

select is(pg_temp.inspect('stage', 11)->'decision',
  pg_temp.decision(pg_temp.execution('gpt-5.5-plan', 'plan-key'), 901, 911), 'a stage A run returns A''s decision');
select is(pg_temp.inspect('stage', 12)->'stage', jsonb_build_object('id', pg_temp.rid(21), 'slug', 'plan'),
  'a stage A run names its stage');
select is(pg_temp.inspect('stage', 11)->>'taskClassName', 'Plan work', 'a stage A run names A''s task class');
select is(pg_temp.inspect('stage', 11)#>>'{override,reason}', 'Plan override', 'a stage A run shows A''s override');
select is(pg_temp.inspect('stage', 11)#>'{override,configuration}',
  pg_temp.execution('gpt-5.5-override', 'override-key')->'configuration', 'the override carries its configuration');
select is(pg_temp.inspect('stage', 13)->'decision',
  pg_temp.decision(pg_temp.execution('gpt-5.5-build', 'build-key'), 902, 912), 'a stage B run returns B''s decision');
select is(pg_temp.inspect('stage', 13)->'stage', jsonb_build_object('id', pg_temp.rid(22), 'slug', 'build'),
  'a stage B run names its stage');
select is(pg_temp.inspect('stage', 13)->>'taskClassName', 'Build work', 'a stage B run names B''s task class');
select is(pg_temp.inspect('stage', 13)->'override', 'null'::jsonb, 'the override of stage A does not apply to B');
select is(pg_temp.inspect('stage', 14), null::jsonb, 'a run on an unrouted stage returns what an unrouted run returns');
select is(pg_temp.inspect('stage2', 11)->'decision', pg_temp.shadow(), 'a baseline stage returns its own decision');
select is(pg_temp.inspect('stage2', 11)->'override', 'null'::jsonb,
  'a session-wide override does not apply under stage scope');
select is(pg_temp.inspect('stage2', 12), null::jsonb, 'a stage without a decision is unrouted in another session too');
set local request.jwt.claim.sub = '59100000-0000-4000-8000-000000000002';
select is(public.get_run_routing_decision(pg_temp.rid(10), pg_temp.run('stage', 11), 11), null::jsonb,
  'a stage decision stays hidden from a reader without session access');
set local request.jwt.claim.sub = '59100000-0000-4000-8000-000000000001';

-- What the run was routed to --------------------------------------------------------------------
--
-- A shadow decision alone does not say whether routing was applied: a canary
-- baseline keeps one while it runs the earlier routing.
create function pg_temp.routed_configuration(p_label text, p_attempt integer) returns jsonb language sql stable as $$
  select public.get_run_routed_configuration(pg_temp.rid(10), pg_temp.run(p_label, p_attempt), p_attempt)
$$;
create temp table expected_routed(label text, attempt integer, mode text, configuration jsonb, description text);
insert into expected_routed values
  ('routed-baseline', 11, 'shadow', pg_temp.execution('gpt-5.5-base', 'base-key')->'configuration',
    'a canary baseline session was routed to the earlier configuration'),
  ('stage2', 11, 'shadow', pg_temp.execution('gpt-5.5-base', 'base-key')->'configuration',
    'a canary baseline stage was routed to the earlier configuration'),
  ('routed-plain', 12, 'active', pg_temp.execution('gpt-5.5-routed', 'routed-key')->'configuration',
    'an applied decision was routed to its own configuration'),
  ('stage', 11, 'active', pg_temp.execution('gpt-5.5-override', 'override-key')->'configuration',
    'an overridden stage was routed to the override'),
  ('stage', 13, 'active', pg_temp.execution('gpt-5.5-build', 'build-key')->'configuration',
    'a stage was routed by its own decision, not by the session''s current stage'),
  ('stage-outside', 11, 'shadow', null, 'a shadow decision without a baseline execution was not routed'),
  ('stage', 14, null, null, 'a stage without a decision was not routed'),
  ('plain', 11, null, null, 'a session without routing was not routed');
select is(pg_temp.inspect(label, attempt)#>>'{decision,mode}', mode, format('%s attempt %s has the expected mode', label, attempt))
from expected_routed order by label, attempt;
select is(pg_temp.routed_configuration(label, attempt), configuration, description)
from expected_routed order by label, attempt;
select is(pg_temp.routed_configuration(label, attempt),
  internal.effective_factory_routing_execution(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(label), run.stage_id)->'configuration',
  format('%s attempt %s reports what the worker is given', label, attempt))
from expected_routed join public.agent_runs run on run.id = pg_temp.run(label, attempt) order by label, attempt;
select is(public.get_run_routed_configuration(pg_temp.rid(10), pg_temp.run('stage2', 11), 12), null::jsonb,
  'another attempt number returns nothing');
select is(public.get_run_routed_configuration(gen_random_uuid(), pg_temp.run('stage2', 11), 11), null::jsonb,
  'another workspace returns nothing');
set local request.jwt.claim.sub = '59100000-0000-4000-8000-000000000002';
select is(pg_temp.routed_configuration('stage2', 11), null::jsonb,
  'the routed configuration stays hidden from a reader without session access');
set local request.jwt.claim.sub = '59100000-0000-4000-8000-000000000001';

-- Canary report ---------------------------------------------------------------------------------

select is(pg_temp.report_body(pg_temp.report((select at from fixture_boundary))),
  pg_temp.report_body(pg_temp.legacy_report((select at from fixture_boundary))),
  'a canary window of session-scoped sessions matches the previous report');
select is(array[(pg_temp.report((select at from fixture_boundary))#>>'{candidate,assignedSessions}')::integer,
    (pg_temp.report((select at from fixture_boundary))#>>'{baseline,assignedSessions}')::integer], array[1, 1],
  'the session-scoped canary window holds a member in each arm');
create temp table stage_report as select pg_temp.report() as value;
select is(array[(value#>>'{candidate,assignedSessions}')::integer, (value#>>'{candidate,startedAttempts}')::integer,
    (value#>>'{candidate,failedAttempts}')::integer, (value#>>'{candidate,overriddenSessions}')::integer],
  array[2, 5, 5, 2],
  'the candidate arm adds stage A of the stage-scoped session, its two A runs only, and A''s override')
from stage_report;
select is(array[(value#>>'{baseline,assignedSessions}')::integer, (value#>>'{baseline,startedAttempts}')::integer,
    (value#>>'{baseline,overriddenSessions}')::integer],
  array[2, 4, 0],
  'the baseline arm counts only the canary stage''s run and ignores a session-wide override under stage scope')
from stage_report;
select is((value->>'outsideClassSessions')::integer, 1,
  'a stage-scoped session with only an ineligible stage assignment is outside the class')
from stage_report;
select is((pg_temp.legacy_report()#>>'{candidate,startedAttempts}')::integer, 3,
  'the previous report did not see stage-scoped members');

-- Failure cohorts and improvement grants ---------------------------------------------------------

select * from pg_temp.assert_inspection_parity('after stage decisions');

select pg_temp.record('stage', 11, 'stage-symptom'), pg_temp.record('stage', 13, 'stage-symptom'),
  pg_temp.record('stage', 14, 'stage-symptom');
select is(array[(pg_temp.cohort('stage', 11)).task_class_slug, (pg_temp.cohort('stage', 13)).task_class_slug,
    (pg_temp.cohort('stage', 14)).task_class_slug], array['plan', 'build', null],
  'cohorts attribute each run to the task class of its own stage');
select is((pg_temp.cohort('stage', 14)).unclassified_scope_id, pg_temp.rid(23),
  'an unclassified stage-scoped run is scoped to its own stage');
select is(array[(pg_temp.member('stage', 11)).execution_revision_id, (pg_temp.member('stage', 13)).execution_revision_id,
    (pg_temp.member('stage', 14)).execution_revision_id], array[pg_temp.rid(601), pg_temp.rid(601), pg_temp.rid(602)],
  'routed stages record the routed execution and an unrouted stage the pinned definition');
select is(pg_temp.grant_for(array['stage'], array[13])->'routingRuleIds', to_jsonb(array[pg_temp.rid(912)::text]),
  'a stage B member grants B''s routing rule');
select is(pg_temp.grant_for(array['stage'], array[11])->'routingRuleIds', '[]'::jsonb,
  'A''s override with another configuration withholds A''s rule');
select is(pg_temp.grant_for(array['stage'], array[14]),
  jsonb_build_object('stageIds', to_jsonb(array[pg_temp.rid(23)::text]),
    'agentIds', to_jsonb(array[(pg_temp.cohort('stage', 14)).agent_id::text]), 'skillRevisionIds', '[]'::jsonb,
    'scorerRevisionIds', '[]'::jsonb, 'routingRuleIds', '[]'::jsonb),
  'an unrouted stage grants no routing rule');

select pg_temp.record('routed', 11, 'session-symptom'), pg_temp.record('routed', 12, 'session-symptom'),
  pg_temp.record('routed-plain', 11, 'session-symptom'), pg_temp.record('routed-plain', 12, 'session-symptom'),
  pg_temp.record('routed-baseline', 11, 'session-symptom'), pg_temp.record('plain', 11, 'session-symptom');
select is(pg_temp.grant_for(array[label], array[attempt]), pg_temp.grant_for(array[label], array[attempt], true),
  format('the improvement grant for %s attempt %s matches the previous grant', label, attempt))
from (values ('routed', 11), ('routed', 12), ('routed-plain', 11), ('routed-plain', 12), ('routed-baseline', 11),
  ('plain', 11)) cited(label, attempt);
select is(pg_temp.grant_for(array['routed-plain', 'routed-plain'], array[11, 12])->'routingRuleIds',
  to_jsonb(array[pg_temp.rid(911)::text]), 'a session-scoped routed member still grants the session rule');
select is(pg_temp.grant_for(array['routed-plain', 'routed-plain'], array[11, 12]),
  pg_temp.grant_for(array['routed-plain', 'routed-plain'], array[11, 12], true),
  'a multi-member session-scoped grant matches the previous grant');

-- Baseline exposure of a stage with its own runtime -----------------------------------------------
--
-- An eligible baseline stage without a baseline execution runs on the stage's
-- own runtime when the definition gives it one, not on the definition agent.
set local session_replication_role = replica;
update public.factory_definition_revisions revision
set definition_json = own.body::text, canonical_digest = pg_temp.digest(own.body)
from (select jsonb_set(definition_json::jsonb, '{stages,0,agent}',
    '{"provider":"codex","model":"gpt-5.5-plan-own","effort":"high"}') as body
  from public.factory_definition_revisions where id = pg_temp.rid(600)) own
where revision.id = pg_temp.rid(600);
update public.session_factory_stage_routing_decisions set canary_baseline_execution = null
where session_id = pg_temp.sid('stage2');
set local session_replication_role = origin;
select is((pg_temp.report()#>>'{baseline,exposureMismatchSessions}')::integer, 2,
  'a baseline stage run on the definition agent deviates once its stage has its own runtime');
set local session_replication_role = replica;
update public.agent_runs set model_name = 'gpt-5.5-plan-own' where id = pg_temp.run('stage2', 11);
set local session_replication_role = origin;
select is((pg_temp.report()#>>'{baseline,exposureMismatchSessions}')::integer, 1,
  'a baseline stage run on its own stage runtime is not an exposure deviation');
select is(pg_temp.report_body(pg_temp.report((select at from fixture_boundary))),
  pg_temp.report_body(pg_temp.legacy_report((select at from fixture_boundary))),
  'session-scoped members still compare with the definition agent');

select * from finish();
rollback;
