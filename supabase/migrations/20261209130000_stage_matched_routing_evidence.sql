-- Stage-matched routing evidence (dark).
--
-- Version 1 routing makes one decision per session, and a candidate's evidence
-- is every trial of it in the qualifying comparison. Version 2 policies (not yet
-- accepted by the app) will decide routing per stage, so evidence for a stage
-- must come from benchmark tasks captured from that same stage. Each task
-- records its source run's stage in source_provenance->>'stageSlug'.
--
-- A trial matches a stage only when its task's stageSlug equals the requested
-- slug exactly (case-sensitive, untrimmed). A task with a null or missing
-- stageSlug never matches. Thresholds then apply to the matching trials only.
--
-- Every change keeps today's behaviour when no stage is given:
-- * internal.factory_model_routing_evidence_reason and
--   internal.check_factory_model_routing_target take a trailing
--   p_stage_slug text default null. Every caller is PL/pgSQL with positional
--   arguments, so each binds to the new signature unchanged and passes null.
-- * public.read_factory_benchmark_frontier keeps its signature, grants and
--   security. Its body moves unchanged into internal.factory_benchmark_frontier
--   with one stage filter on the trial cells; the public reader passes null.
-- * internal.qualify_factory_routing_draft keeps its signature. Only a draft
--   whose modelRouting.version is 2 gets aggregates over the trials matching
--   the rule's task class slug, and its receipt records evidenceStageSlug.
--   Version 1 drafts and receipts are unchanged.

-- The stage a benchmark task revision was captured from, or null.
create function internal.factory_benchmark_task_revision_stage_slug(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_task_revision_id uuid
)
returns text
language sql
stable
set search_path = ''
as $$
  select task.source_provenance->>'stageSlug'
  from public.factory_benchmark_task_revisions revision
  join public.factory_benchmark_tasks task
    on (task.workspace_id, task.factory_id, task.id) = (revision.workspace_id, revision.factory_id, revision.task_id)
  where (revision.workspace_id, revision.factory_id, revision.id) = (p_workspace_id, p_factory_id, p_task_revision_id);
$$;
revoke all on function internal.factory_benchmark_task_revision_stage_slug(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- Evidence reason: the live body; both trial scans add the optional stage
-- filter. No matching trial returns evidence_unavailable, as an empty cohort
-- does today, so no caller can receive a new reason.
drop function internal.factory_model_routing_evidence_reason(uuid, uuid, uuid, text, text, jsonb);
create function internal.factory_model_routing_evidence_reason(workspace_id uuid, factory_id uuid, experiment_id uuid, candidate_key text, scorer_revision_ref text, constraints jsonb,
  p_stage_slug text default null)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  scorer_ids uuid[];
  coverage record;
  latency_coverage record;
  max_cost numeric;
  max_latency integer;
begin
  if jsonb_typeof(constraints) is distinct from 'object'
    or not (constraints ?& array['qualityFloorBps','minResolvedTrials','maxMeanCostUsd','maxLatencyMs','minConfidenceBps'])
    or not coalesce(pg_input_is_valid(constraints->>'qualityFloorBps', 'integer'), false)
    or not coalesce(pg_input_is_valid(constraints->>'minResolvedTrials', 'integer'), false)
    or jsonb_typeof(constraints->'maxMeanCostUsd') not in ('number', 'null')
    or (constraints->>'maxLatencyMs' is not null and not pg_input_is_valid(constraints->>'maxLatencyMs', 'integer')) then
    return 'invalid_policy';
  end if;
  max_cost := (constraints->>'maxMeanCostUsd')::numeric;
  max_latency := (constraints->>'maxLatencyMs')::integer;
  if (constraints->>'qualityFloorBps')::integer not between 0 and 10000
    or (constraints->>'minResolvedTrials')::integer not between 2 and 10000
    or max_cost < 0 or max_latency < 1 then return 'invalid_policy'; end if;
  select array_agg(dimension.scorer_revision_id) into scorer_ids
  from public.factory_benchmark_evaluation_dimensions dimension
  where (dimension.workspace_id, dimension.factory_id, dimension.experiment_id) =
    (factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
     factory_model_routing_evidence_reason.experiment_id)
    and (scorer_revision_ref is null or dimension.scorer_revision_id::text = scorer_revision_ref);
  if cardinality(scorer_ids) is distinct from 1 then return 'evidence_unavailable'; end if;

  select count(*) as eligible,
    count(*) filter (where cell.comparable and (cell.known_nonpass or cell.verdict is not null)) as resolved,
    count(*) filter (where cell.comparable and cell.verdict = 'pass') as passed,
    count(distinct cell.judge_signature) as judge_profiles,
    count(*) filter (where cell.verdict is not null and cell.judge_signature is null) as unverified,
    count(*) filter (where cell.cost_state in ('measured','priced') and cell.cost_usd is not null) as measured,
    avg(cell.cost_usd) filter (where cell.cost_state in ('measured','priced')) as mean_cost,
    coalesce(bool_or(cell.open_work), false) as pending
  into coverage
  from internal.factory_benchmark_frontier_trial_facts(workspace_id, factory_id, experiment_id, scorer_ids[1], candidate_key) cell
  where cell.eligibility = 'eligible' and cell.candidate_key = factory_model_routing_evidence_reason.candidate_key
    and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
      factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
      cell.task_revision_id) = p_stage_slug);
  if coverage.pending or coverage.eligible = 0 or coverage.resolved <> coverage.eligible
    or coverage.unverified > 0 or coverage.judge_profiles > 1 then
    return 'evidence_unavailable';
  end if;
  if coverage.resolved < (constraints->>'minResolvedTrials')::integer
    or coverage.passed * 10000 < coverage.eligible * (constraints->>'qualityFloorBps')::integer then
    return 'threshold_not_met';
  end if;
  if max_cost is not null then
    if coverage.measured <> coverage.eligible then return 'cost_unavailable'; end if;
    if coverage.mean_cost > max_cost then return 'threshold_not_met'; end if;
  end if;
  if max_latency is not null then
    select count(fact.wall_runtime_ms) as measured,
      ceil(percentile_cont(0.95) within group (order by fact.wall_runtime_ms)) as p95
    into latency_coverage
    from internal.factory_benchmark_comparison_trial_facts(workspace_id, factory_id, experiment_id, statement_timestamp(), candidate_key) fact
    where fact.eligibility = 'eligible' and fact.candidate_key = factory_model_routing_evidence_reason.candidate_key
      and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
        factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
        fact.task_revision_id) = p_stage_slug);
    if latency_coverage.measured <> coverage.eligible then return 'latency_unavailable'; end if;
    if latency_coverage.p95 > max_latency then return 'threshold_not_met'; end if;
  end if;
  if constraints->>'minConfidenceBps' is not null then return 'confidence_unavailable'; end if;
  return null;
end;
$function$;
revoke all on function internal.factory_model_routing_evidence_reason(uuid, uuid, uuid, text, text, jsonb, text)
  from public, anon, authenticated, service_role;

-- Routing target check: the live body; passes the optional stage through.
drop function internal.check_factory_model_routing_target(
  public.session_factory_admission_inputs, public.sessions, jsonb, jsonb);
create function internal.check_factory_model_routing_target(admission public.session_factory_admission_inputs, session_row public.sessions, configuration jsonb, constraints jsonb,
  p_stage_slug text default null)
 RETURNS TABLE(benchmark_candidate_key text, reason text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  candidate record;
  current_grant public.factory_execution_grants;
  target_definition jsonb;
  target_agent_id uuid;
  credential_status text;
begin
  if not coalesce(pg_input_is_valid(configuration->>'experimentId', 'uuid'), false)
    or not coalesce(pg_input_is_valid(configuration->>'definitionRevisionId', 'uuid'), false)
    or not coalesce(pg_input_is_valid(configuration->>'qualificationId', 'uuid'), false)
    or not coalesce(pg_input_is_valid(configuration->>'agentId', 'uuid'), false) then
    return query select null::text, 'invalid_policy'::text;
    return;
  end if;

  select stored.*, experiment.suite_revision_id, revision.definition_json::jsonb as definition
  into candidate
  from public.factory_benchmark_experiment_candidates stored
  join public.factory_benchmark_experiments experiment
    on (experiment.workspace_id, experiment.factory_id, experiment.id) =
       (stored.workspace_id, stored.factory_id, stored.experiment_id)
  join public.factory_definition_revisions revision
    on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
       (stored.workspace_id, stored.factory_id, stored.definition_revision_id, stored.definition_digest)
  join public.factory_agents agent
    on (agent.workspace_id, agent.factory_id, agent.id) =
       (stored.workspace_id, stored.factory_id, (configuration->>'agentId')::uuid)
  where (stored.workspace_id, stored.factory_id, stored.experiment_id, stored.definition_revision_id,
         stored.qualification_id, stored.canonical_model_key, stored.harness, stored.worker_runtime) =
        (admission.workspace_id, admission.factory_id, (configuration->>'experimentId')::uuid,
         (configuration->>'definitionRevisionId')::uuid, (configuration->>'qualificationId')::uuid,
         configuration->>'modelKey', configuration->>'harness', configuration->>'workerRuntime')
    and revision.definition_json::jsonb#>>'{implementationAgent,agentId}' = agent.id::text;
  if not found then
    return query select null::text, 'configuration_unavailable'::text;
    return;
  end if;
  target_definition := candidate.definition;
  target_agent_id := (configuration->>'agentId')::uuid;
  if admission.github_repository_id is null
    or target_definition->>'repositoryId' is distinct from admission.github_repository_id::text then
    return query select null::text, 'repository_mismatch'::text;
    return;
  end if;

  -- Fresh routing uses only current qualifications. The established resolver
  -- still explains a missing or ambiguous scorer as unavailable evidence.
  if exists (
    select 1 from unnest(internal.factory_routing_qualification_reasons(
      admission.workspace_id, admission.factory_id, configuration)) drift(reason)
    where drift.reason <> 'scorer_unavailable'
  ) then
    return query select null::text, 'qualification_unavailable'::text;
    return;
  end if;

  if admission.execution_grant_id is null and not (target_definition ? 'executionGrant') then
    credential_status := public.check_session_agent_credential(
      admission.workspace_id, admission.credential_owner_member_id, candidate.harness, candidate.model);
  elsif admission.execution_grant_id is not null
    and target_definition#>>'{executionGrant,id}' = admission.execution_grant_id::text
    and target_definition#>>'{executionGrant,version}' = admission.execution_grant_version::text
    and target_definition->>'executionPolicyRevisionId' = admission.execution_policy_revision_id::text
    and pg_input_is_valid(target_definition->>'credentialBindingId', 'uuid')
    and (session_row.creator_service_principal_id is null or target_agent_id::text =
      internal.pinned_session_execution_definition(session_row)#>>'{implementationAgent,agentId}') then
    begin
      current_grant := internal.resolve_definition_execution_grant(admission.workspace_id, admission.factory_id,
        target_definition, admission.github_repository_id, admission.execution_policy_revision_id);
    exception when sqlstate '42501' or sqlstate 'PT409' or sqlstate 'PT422' then
      return query select null::text, 'authority_unavailable'::text;
      return;
    end;
    if current_grant.service_principal_id is distinct from admission.credential_owner_service_principal_id then
      return query select null::text, 'authority_unavailable'::text;
      return;
    end if;
    credential_status := public.check_factory_credential_binding(admission.workspace_id, admission.factory_id,
      (target_definition->>'credentialBindingId')::uuid, current_grant.id, current_grant.version,
      target_agent_id, candidate.harness, candidate.model);
  else
    return query select null::text, 'authority_unavailable'::text;
    return;
  end if;
  if credential_status is distinct from 'ready' then
    return query select null::text, 'credential_unavailable'::text;
    return;
  end if;

  return query select candidate.candidate_key, internal.factory_model_routing_evidence_reason(
    admission.workspace_id, admission.factory_id, candidate.experiment_id, candidate.candidate_key,
    configuration->>'scorerRevisionId', constraints, p_stage_slug);
exception when data_exception then
  return query select null::text, 'invalid_policy'::text;
end;
$function$;
revoke all on function internal.check_factory_model_routing_target(
  public.session_factory_admission_inputs, public.sessions, jsonb, jsonb, text)
  from public, anon, authenticated, service_role;

-- Frontier: the live public body, unchanged except for the stage filter on its
-- trial cells. It runs as its caller; both callers already run as definers.
create function internal.factory_benchmark_frontier(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid,
  p_actor_user_id uuid, p_scorer_revision_id uuid, p_after_candidate_key text, p_limit integer,
  p_quality_floor_bps integer, p_min_resolved_trials integer, p_stage_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  experiment public.factory_benchmark_experiments;
  scorer_revision uuid;
  cursor_position integer;
  payload jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if internal.factory_benchmark_comparison_manager(p_workspace_id,p_factory_id,p_actor_user_id) is null then
    raise exception 'Benchmark frontier is unavailable.' using errcode = '42501';
  end if;
  if not coalesce(p_limit between 1 and 100,false) or not coalesce(p_quality_floor_bps between 0 and 10000,false)
    or not coalesce(p_min_resolved_trials between 2 and 10000,false)
  then raise exception 'Invalid benchmark frontier policy or page.' using errcode = '22023'; end if;
  select * into experiment from public.factory_benchmark_experiments frozen
  where (frozen.workspace_id,frozen.factory_id,frozen.id) = (p_workspace_id,p_factory_id,p_experiment_id);
  if not found then raise exception 'Benchmark comparison is unavailable.' using errcode = 'P0002'; end if;
  if p_after_candidate_key is not null then
    select candidate.comparison_position into cursor_position from public.factory_benchmark_experiment_candidates candidate
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
      (p_workspace_id,p_factory_id,p_experiment_id,p_after_candidate_key);
    if not found then raise exception 'Invalid benchmark frontier cursor.' using errcode = '22023'; end if;
  end if;
  select selected.scorer_revision_id into scorer_revision from public.factory_benchmark_evaluation_dimensions selected
  where (selected.workspace_id,selected.factory_id,selected.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
    and (p_scorer_revision_id is null or selected.scorer_revision_id = p_scorer_revision_id)
  order by selected.scorer_revision_id limit 1;
  if p_scorer_revision_id is not null and scorer_revision is null then
    raise exception 'The scorer revision does not belong to this comparison.' using errcode = '22023';
  end if;

  with cells as materialized (
    select fact.*,fact.verdict is not null or fact.known_nonpass as resolved
    from internal.factory_benchmark_frontier_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,scorer_revision) fact
    where p_stage_slug is null
      or internal.factory_benchmark_task_revision_stage_slug(p_workspace_id,p_factory_id,fact.task_revision_id) = p_stage_slug
  ), scope_slots as materialized (
    select distinct cell.task_revision_id,cell.repetition,cell.seed,cell.timeout_ms from cells cell where cell.eligibility = 'eligible'
  ), scope_counts as (
    select count(*) as slot_count,count(distinct task_revision_id) as tasks from scope_slots
  ), repetition_scope as (
    -- Freeze gives each repetition the same task revisions and timeout. An
    -- asymmetric historical repetition cannot sample a smaller or different set.
    select slot.repetition,count(*) as slot_count from scope_slots slot cross join scope_counts frozen
    group by slot.repetition,frozen.tasks
    having count(*) = frozen.tasks and count(distinct slot.task_revision_id) = frozen.tasks
      and min(slot.timeout_ms) = experiment.timeout_ms and max(slot.timeout_ms) = experiment.timeout_ms
  ), repetitions as (
    select cell.candidate_key,cell.repetition,
      count(*) filter (where cell.verdict = 'pass') as passes,
      count(*) filter (where cell.resolved) as resolved,
      count(*) filter (where cell.comparable and cell.cost_state in ('measured','priced')) as measured,
      sum(cell.cost_usd) as measured_usd
    from cells cell where cell.eligibility = 'eligible' group by cell.candidate_key,cell.repetition
  ), repeated as (
    select observed.candidate_key,
      count(*) filter (where observed.resolved = frozen.slot_count) as quality_repetitions,
      count(*) filter (where observed.measured = frozen.slot_count) as cost_repetitions,
      min(observed.passes::numeric * 10000 / frozen.slot_count) filter (where observed.resolved = frozen.slot_count) as min_pass_rate,
      max(observed.passes::numeric * 10000 / frozen.slot_count) filter (where observed.resolved = frozen.slot_count) as max_pass_rate,
      min(observed.measured_usd / frozen.slot_count) filter (where observed.measured = frozen.slot_count) as min_mean_usd,
      max(observed.measured_usd / frozen.slot_count) filter (where observed.measured = frozen.slot_count) as max_mean_usd
    from repetitions observed join repetition_scope frozen using (repetition) group by observed.candidate_key
  ), counts as (
    select cell.candidate_key,count(*) as planned,count(*) filter (where cell.eligibility = 'eligible') as eligible,
      count(*) filter (where cell.eligibility <> 'eligible') as excluded,count(*) filter (where cell.started) as started,
      count(*) filter (where cell.disposition in ('succeeded','failed','timed_out','canceled','unavailable')) as terminal,
      count(*) filter (where cell.comparable) as comparable,count(*) filter (where cell.resolved) as resolved,
      count(*) filter (where cell.verdict is not null) as scored,count(*) filter (where cell.verdict = 'pass') as pass,
      count(*) filter (where cell.verdict = 'fail') as fail,count(*) filter (where cell.known_nonpass) as nonpass,
      count(*) filter (where cell.verdict is not null and cell.judge_signature is null) as unverified_profiles,
      count(distinct cell.judge_signature) as profile_count,max(cell.judge_signature) as judge_signature,
      sum(cell.measured_usd) as measured_usd,sum(cell.estimated_usd) as estimated_usd,
      sum(cell.priced_usd) as priced_usd,sum(cell.cost_usd) as known_usd,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'measured') as measured_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'priced') as priced_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'estimated') as estimated_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'unavailable') as unavailable_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'pending') as pending_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'never_started') as never_started_trials
    from cells cell group by cell.candidate_key
  ), candidates as materialized (
    select candidate.comparison_position as position,candidate.harness,candidate.model,candidate.worker_runtime,
      candidate.canonical_model_key,candidate.price_revision_id,observed.*,frozen.slot_count,
      frozen.slot_count > 0 and observed.comparable = frozen.slot_count and observed.resolved = frozen.slot_count
        and observed.unverified_profiles = 0 as judge_coverage_complete,
      case when frozen.slot_count > 0 and observed.comparable = frozen.slot_count and observed.resolved = frozen.slot_count
        and observed.measured_trials + observed.priced_trials = frozen.slot_count
        then observed.known_usd / frozen.slot_count end as mean_usd,
      coalesce(spread.quality_repetitions,0) as quality_repetitions,coalesce(spread.cost_repetitions,0) as cost_repetitions,
      spread.min_pass_rate,spread.max_pass_rate,spread.min_mean_usd,spread.max_mean_usd,
      array_remove(array[
        case when scorer_revision is null then 'no_scorer' end,
        case when frozen.slot_count = 0 then 'no_eligible_trials' end,
        case when observed.comparable <> frozen.slot_count then 'incomplete_execution' end,
        case when observed.resolved <> frozen.slot_count then 'incomplete_quality' end,
        case when observed.unverified_profiles > 0 then 'unverified_judge_profile' end,
        case when observed.profile_count > 1 then 'mixed_judge_profile' end,
        case when observed.resolved < p_min_resolved_trials then 'insufficient_samples' end,
        case when frozen.slot_count > 0 and (observed.unavailable_trials + observed.pending_trials + observed.never_started_trials > 0
          or (observed.measured_trials + observed.priced_trials = frozen.slot_count and observed.known_usd is null))
          then 'unavailable_cost' end,
        case when observed.estimated_trials > 0 then 'estimated_cost' end,
        case when observed.resolved = frozen.slot_count and observed.resolved > 0
          and observed.pass * 10000 < frozen.slot_count * p_quality_floor_bps then 'below_quality_floor' end
      ],null) as reasons
    from public.factory_benchmark_experiment_candidates candidate
    join counts observed on observed.candidate_key = candidate.candidate_key
    left join repeated spread on spread.candidate_key = candidate.candidate_key
    cross join scope_counts frozen
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
  ), judge_scope as (
    -- A user's floor or missing price cannot change whether complete results used comparable judges.
    select coalesce(bool_or(candidate.profile_count > 1),false)
      or count(distinct candidate.judge_signature) > 1 as mixed
    from candidates candidate where candidate.judge_coverage_complete
  ), decisions as materialized (
    select candidate.*,case when calibration.mixed and candidate.judge_coverage_complete
        and not ('mixed_judge_profile' = any(candidate.reasons))
      then candidate.reasons || array['mixed_judge_profile'] else candidate.reasons end as exclusions
    from candidates candidate cross join judge_scope calibration
  ), rankable as materialized (
    select candidate.* from decisions candidate where cardinality(candidate.exclusions) = 0 and candidate.mean_usd is not null
  ), price_groups as (
    select known_usd,max(pass) as best_here from rankable group by known_usd
  ), earlier_prices as (
    select known_usd,best_here,max(best_here) over (order by known_usd
      rows between unbounded preceding and 1 preceding) as best_cheaper
    from price_groups
  ), best_by_quality as (
    select distinct on (pass) pass,candidate_key as best_candidate_key from rankable
    order by pass,known_usd,position nulls last,candidate_key
  ), classifications as materialized (
    select candidate.*,
      case when cardinality(candidate.exclusions) > 0 then 'excluded'
        when dominator.best_candidate_key is not null then 'dominated' else 'frontier' end as standing,
      dominator.best_candidate_key as dominator_key
    from decisions candidate left join earlier_prices price
      on cardinality(candidate.exclusions) = 0 and candidate.known_usd = price.known_usd
    left join best_by_quality dominator on dominator.pass = case
      when price.best_cheaper >= candidate.pass then price.best_cheaper
      when price.best_here > candidate.pass then price.best_here end
  ), winner_group as (
    select standing.known_usd,standing.pass from classifications standing where standing.standing = 'frontier'
    order by standing.known_usd,standing.pass desc limit 1
  ), winners as materialized (
    select standing.* from classifications standing join winner_group cheapest using (known_usd,pass)
    where standing.standing = 'frontier'
  ), winner_counts as (
    select count(*) as total,min(mean_usd) as mean_usd,min(pass) as pass,
      coalesce(bool_or(priced_trials > 0),false) as priced from winners
  ), decision as (
    select case
      when scorer_revision is null then 'no_scorer'
      when frozen.slot_count = 0 then 'no_eligible_trials'
      when exists (select 1 from public.factory_benchmark_schedules schedule
        where (schedule.workspace_id,schedule.factory_id,schedule.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
          and schedule.state in ('active','paused'))
        and exists (select 1 from cells cell where cell.eligibility = 'eligible' and cell.open_work) then 'comparison_in_progress'
      when calibration.mixed then 'mixed_judge_profile'
      when best.total = 0 then 'no_eligible_candidate'
      when best.total > 1 then 'equal_measured_cost_quality'
      else 'lowest_measured_cost' end as reason,best.total,best.mean_usd,best.pass,best.priced,frozen.slot_count
    from winner_counts best cross join scope_counts frozen cross join judge_scope calibration
  ), page as materialized (
    select * from classifications candidate
    where p_after_candidate_key is null or (coalesce(candidate.position,2147483647),candidate.candidate_key) >
      (coalesce(cursor_position,2147483647),p_after_candidate_key)
    order by candidate.position nulls last,candidate.candidate_key limit p_limit + 1
  ), visible as materialized (
    select * from page order by position nulls last,candidate_key limit p_limit
  ), boundary as (
    select candidate_key from visible where (select count(*) from page) > p_limit
    order by position desc nulls first,candidate_key desc limit 1
  ), scorer_rows as materialized (
    select revision.id,jsonb_build_object('id',revision.id,'scorerId',scorer.id,'name',scorer.name,'revisionNumber',revision.revision_number) as value
    from public.factory_benchmark_evaluation_dimensions selected
    join public.factory_scorer_revisions revision on (revision.workspace_id,revision.factory_id,revision.id) =
      (selected.workspace_id,selected.factory_id,selected.scorer_revision_id)
    join public.factory_scorers scorer on (scorer.workspace_id,scorer.factory_id,scorer.id) =
      (revision.workspace_id,revision.factory_id,revision.scorer_id)
    where (selected.workspace_id,selected.factory_id,selected.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
  )
  select jsonb_build_object('experimentId',p_experiment_id,'snapshotAt',statement_timestamp(),
    'suite',jsonb_build_object('id',suite.suite_id,'revisionId',suite.id,'revisionNumber',suite.revision_number,'name',suite.name),
    'policy',jsonb_build_object('revision','measured-or-priced-usd-v2','qualityFloorBps',p_quality_floor_bps,
      'minimumResolved',p_min_resolved_trials,'costBasis','execution_plus_selected_judge'),
    'scorer',(select value from scorer_rows where id = scorer_revision),
    'scorers',coalesce((select jsonb_agg(value order by id) from scorer_rows),'[]'::jsonb),
    'cohort',jsonb_build_object('plannedTrialCount',experiment.expected_trial_count,'eligibleTrialCount',experiment.eligible_trial_count,
      'excludedTrialCount',experiment.ineligible_trial_count,'eligibleSlotCount',frozen.slot_count,'taskRevisionCount',frozen.tasks,
      'repetitions',experiment.repetitions),
    'candidateCount',experiment.candidate_count,'frontierCount',(select count(*) from classifications where standing = 'frontier'),
    'recommendation',jsonb_build_object('status',case outcome.reason when 'lowest_measured_cost' then 'recommended'
        when 'equal_measured_cost_quality' then 'tied' else 'unavailable' end,'reason',outcome.reason,
      'candidates',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then coalesce((
        select jsonb_agg(jsonb_build_object('candidateKey',preview.candidate_key,'position',preview.position,
          'plannedHarness',preview.harness,'plannedModel',preview.model) order by preview.position nulls last,preview.candidate_key)
        from (select * from winners order by position nulls last,candidate_key limit 8) preview
      ),'[]'::jsonb) else '[]'::jsonb end,
      'candidateCount',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then outcome.total else 0 end,
      'meanCostUsd',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then trim_scale(outcome.mean_usd)::text end,
      'passRateBps',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality')
        then floor(outcome.pass::numeric * 10000 / nullif(outcome.slot_count,0))::integer end,
      'costProvenance',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality')
        then case when outcome.priced then 'priced' else 'measured' end end),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'candidateKey',item.candidate_key,'position',item.position,'plannedHarness',item.harness,'plannedModel',item.model,
      'plannedRuntime',item.worker_runtime,'canonicalModelKey',item.canonical_model_key,
      'priceRevision',(select jsonb_build_object('id',price.id,'revision',price.revision,'createdAt',price.created_at)
        from public.benchmark_model_price_revisions price
        where (price.workspace_id,price.id) = (p_workspace_id,item.price_revision_id)),
      'counts',jsonb_build_object('planned',item.planned,'eligible',item.eligible,'excluded',item.excluded,
        'started',item.started,'terminal',item.terminal,'comparable',item.comparable,'resolved',item.resolved,
        'scored',item.scored,'pass',item.pass,'fail',item.fail,'nonPassFailure',item.nonpass,'unresolved',item.slot_count-item.resolved),
      'quality',jsonb_build_object('passRateBps',case when item.resolved = item.slot_count
          then floor(item.pass::numeric * 10000 / nullif(item.slot_count,0))::integer end,
        'scoredPassRateBps',floor(item.pass::numeric * 10000 / nullif(item.scored,0))::integer),
      'cost',jsonb_build_object('measuredUsd',trim_scale(item.measured_usd)::text,'estimatedUsd',trim_scale(item.estimated_usd)::text,
        'meanCostUsd',trim_scale(item.mean_usd)::text,'measuredTrials',item.measured_trials,'estimatedTrials',item.estimated_trials,
        'unavailableTrials',item.unavailable_trials,'pendingTrials',item.pending_trials,'neverStartedTrials',item.never_started_trials,
        'pricedUsd',trim_scale(item.priced_usd)::text,'pricedTrials',item.priced_trials,
        'provenance',case when item.mean_usd is null then null when item.priced_trials > 0 then 'priced' else 'measured' end),
      'spread',jsonb_build_object('qualityRepetitions',item.quality_repetitions,'costRepetitions',item.cost_repetitions,
        'minPassRateBps',case when item.quality_repetitions >= 2 then floor(item.min_pass_rate)::integer end,
        'maxPassRateBps',case when item.quality_repetitions >= 2 then floor(item.max_pass_rate)::integer end,
        'minMeanCostUsd',case when item.cost_repetitions >= 2 then trim_scale(item.min_mean_usd)::text end,
        'maxMeanCostUsd',case when item.cost_repetitions >= 2 then trim_scale(item.max_mean_usd)::text end),
      'status',item.standing,'exclusions',item.exclusions,
      'isRecommended',outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') and winner.candidate_key is not null,
      'dominatedBy',case when rival.candidate_key is not null
        then jsonb_build_object('candidateKey',rival.candidate_key,'position',rival.position,
          'plannedHarness',rival.harness,'plannedModel',rival.model) end) order by item.position nulls last,item.candidate_key)
      from visible item left join classifications rival on rival.candidate_key = item.dominator_key
      left join winners winner on winner.candidate_key = item.candidate_key),'[]'::jsonb),
    'nextCursor',(select jsonb_build_object('candidateKey',candidate_key) from boundary)) into payload
  from public.factory_benchmark_suite_revisions suite cross join scope_counts frozen cross join decision outcome
  where (suite.workspace_id,suite.factory_id,suite.id) = (p_workspace_id,p_factory_id,experiment.suite_revision_id);
  return payload;
end;
$function$;
revoke all on function internal.factory_benchmark_frontier(
  uuid, uuid, uuid, uuid, uuid, text, integer, integer, integer, text)
  from public, anon, authenticated, service_role;

create or replace function public.read_factory_benchmark_frontier(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_experiment_id uuid,
  p_actor_user_id uuid,
  p_scorer_revision_id uuid default null,
  p_after_candidate_key text default null,
  p_limit integer default 50,
  p_quality_floor_bps integer default 8000,
  p_min_resolved_trials integer default 2
)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
set "TimeZone" = 'UTC'
as $$
begin
  return internal.factory_benchmark_frontier(p_workspace_id, p_factory_id, p_experiment_id, p_actor_user_id,
    p_scorer_revision_id, p_after_candidate_key, p_limit, p_quality_floor_bps, p_min_resolved_trials, null);
end;
$$;

-- Draft qualification: the live body. A version 2 draft reads stage-matched
-- frontier and latency facts and records evidenceStageSlug in its receipt.
create or replace function internal.qualify_factory_routing_draft(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_id uuid, p_candidate_key text, p_suite_revision_id uuid, p_scorer_revision_id uuid, p_definition jsonb, p_rule_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  experiment public.factory_benchmark_experiments;
  suite public.factory_benchmark_suite_revisions;
  candidate public.factory_benchmark_experiment_candidates;
  scorer public.factory_scorer_revisions;
  candidate_definition jsonb;
  rule jsonb;
  task_class_name text;
  task_class_slug text;
  stage_matched boolean;
  stage_slug text;
  limits jsonb;
  frontier jsonb;
  observed jsonb;
  resolved integer;
  observed_cost numeric;
  latency_ms bigint;
  priced boolean;
begin
  select * into experiment from public.factory_benchmark_experiments row
    where (row.workspace_id, row.factory_id, row.id) = (p_workspace_id, p_factory_id, p_experiment_id);
  select * into candidate from public.factory_benchmark_experiment_candidates row
    where (row.workspace_id, row.factory_id, row.experiment_id, row.candidate_key) =
      (p_workspace_id, p_factory_id, p_experiment_id, p_candidate_key);
  if candidate.candidate_key is null or candidate.qualification_id is null then
    raise exception 'This candidate has no exact benchmark qualification.' using errcode = 'PT422';
  end if;
  if exists (
    select 1 from public.workspace_sandbox_connection_mutations mutation
    where (mutation.workspace_id, mutation.provider) = (p_workspace_id, candidate.sandbox_provider)
      and mutation.expires_at > clock_timestamp()
  ) then
    raise exception 'The sandbox connection is being updated. Retry after the change finishes.' using errcode = 'PT409';
  end if;

  select * into suite from public.factory_benchmark_suite_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.id) =
      (p_workspace_id, p_factory_id, experiment.suite_revision_id);
  select revision.* into scorer from public.factory_benchmark_evaluation_dimensions dimension
    join public.factory_scorer_revisions revision on (revision.workspace_id, revision.factory_id, revision.id) =
      (dimension.workspace_id, dimension.factory_id, dimension.scorer_revision_id)
    where (dimension.workspace_id, dimension.factory_id, dimension.experiment_id, dimension.scorer_revision_id) =
      (p_workspace_id, p_factory_id, p_experiment_id, p_scorer_revision_id);
  if suite.id is distinct from p_suite_revision_id or exists (
    select 1 from public.factory_benchmark_suite_revisions newer
    where (newer.workspace_id, newer.factory_id, newer.suite_id) = (p_workspace_id, p_factory_id, suite.suite_id)
      and newer.revision_number > suite.revision_number
  ) then
    raise exception 'The suite revision changed. Run a new comparison before applying it.' using errcode = 'PT409';
  end if;
  if scorer.id is null or exists (
    select 1 from public.factory_scorer_revisions newer
    where (newer.workspace_id, newer.factory_id, newer.scorer_id) = (p_workspace_id, p_factory_id, scorer.scorer_id)
      and newer.revision_number > scorer.revision_number
  ) then
    raise exception 'The selected scorer is unavailable or has a newer revision. Run a new comparison.' using errcode = 'PT409';
  end if;
  if exists (
    select 1 from internal.factory_benchmark_replay_revocations revocation
    where revocation.policy_revision_id = experiment.policy_revision_id
    union all
    select 1 from internal.factory_benchmark_replay_policy_fixtures fixture
    join internal.factory_benchmark_replay_revocations revocation using (fixture_revision_id)
    where fixture.policy_revision_id = experiment.policy_revision_id
  ) or not exists (
    select 1 from internal.factory_benchmark_axis_profiles(
      p_workspace_id, p_factory_id, suite.id, array[candidate.definition_revision_id]
    ) profile
    where (profile.id, profile.definition_id, profile.definition_digest, profile.model_key,
      profile.harness, profile.worker_runtime, profile.sandbox_connection_revision, profile.toolchain_digest) =
      (candidate.qualification_id, candidate.definition_revision_id, candidate.definition_digest,
      candidate.canonical_model_key, candidate.harness, candidate.worker_runtime,
      candidate.sandbox_connection_revision, candidate.toolchain_digest)
      and profile.unavailable_reason is null
  ) then
    raise exception 'The replay policy or execution qualification changed. Run a new comparison.' using errcode = 'PT409';
  end if;

  select definition.definition_json::jsonb into candidate_definition
    from public.factory_definition_revisions definition
    where (definition.workspace_id, definition.factory_id, definition.id, definition.canonical_digest) =
      (p_workspace_id, p_factory_id, candidate.definition_revision_id, candidate.definition_digest);
  select entry.value into rule from jsonb_array_elements(p_definition#>'{modelRouting,rules}') entry
    where entry.value->>'id' = p_rule_id::text;
  select entry.value->>'name', entry.value->>'slug' into task_class_name, task_class_slug
    from jsonb_array_elements(p_definition#>'{modelRouting,taskClasses}') entry
    where entry.value->>'id' = rule->>'taskClassId';
  -- A version 2 policy decides routing per stage, so its evidence comes only
  -- from tasks captured from the stage whose slug equals the task class slug.
  -- Version 1 keeps the whole comparison.
  stage_matched := coalesce(p_definition#>'{modelRouting,version}' = '2'::jsonb, false);
  stage_slug := case when stage_matched then task_class_slug end;
  if candidate_definition is null or
    task_class_name is null or (stage_matched and task_class_slug is null) or
    (candidate_definition->>'repositoryId', candidate_definition->>'pipelineId') is distinct from
    (p_definition->>'repositoryId', p_definition->>'pipelineId') or
    rule->'configuration' is distinct from jsonb_build_object(
      'agentId', candidate_definition#>>'{implementationAgent,agentId}',
      'definitionRevisionId', candidate.definition_revision_id, 'experimentId', p_experiment_id,
      'qualificationId', candidate.qualification_id, 'scorerRevisionId', scorer.id, 'modelKey', candidate.canonical_model_key,
      'harness', candidate.harness, 'workerRuntime', candidate.worker_runtime
    ) then
    raise exception 'The benchmark configuration does not match this routing draft.' using errcode = 'PT422';
  end if;

  limits := rule->'constraints';
  if limits->>'minConfidenceBps' is not null then
    raise exception 'The comparison does not have a measured confidence value for this limit.' using errcode = 'PT422';
  end if;
  frontier := internal.factory_benchmark_frontier(p_workspace_id, p_factory_id,
    p_experiment_id, p_actor_user_id, scorer.id, null, 100,
    (limits->>'qualityFloorBps')::integer, (limits->>'minResolvedTrials')::integer, stage_slug);
  select item.value into observed from jsonb_array_elements(frontier->'items') item
    where item.value->>'candidateKey' = candidate.candidate_key;
  if frontier#>>'{recommendation,reason}' = 'comparison_in_progress' then
    raise exception 'The comparison is still in progress.' using errcode = 'PT422';
  end if;
  if observed#>'{exclusions}' ? 'below_quality_floor' then
    raise exception 'The measured pass rate is below the selected quality floor.' using errcode = 'PT422';
  end if;
  if observed#>'{exclusions}' ? 'insufficient_samples' then
    raise exception 'The candidate has fewer resolved trials than the selected minimum.' using errcode = 'PT422';
  end if;
  observed_cost := (observed#>>'{cost,meanCostUsd}')::numeric;
  if observed#>'{exclusions}' ?| array['unavailable_cost', 'estimated_cost'] then
    raise exception 'The candidate needs measured or priced cost for all comparable trials.' using errcode = 'PT422';
  end if;
  if observed#>>'{status}' is null or observed#>>'{status}' = 'excluded' or observed_cost is null then
    raise exception 'The candidate does not have complete comparable quality and cost evidence.' using errcode = 'PT422';
  end if;
  resolved := (observed#>>'{counts,resolved}')::integer;
  priced := observed#>>'{cost,provenance}' = 'priced';
  if coalesce((observed#>>'{cost,measuredUsd}')::numeric, 0) + coalesce((observed#>>'{cost,pricedUsd}')::numeric, 0)
    > resolved * (limits->>'maxMeanCostUsd')::numeric then
    raise exception '% mean cost exceeds the selected ceiling.', case when priced then 'The priced' else 'The measured' end
      using errcode = 'PT422';
  end if;
  select ceil(percentile_cont(0.95) within group (order by trial.wall_runtime_ms))::bigint into latency_ms
    from internal.factory_benchmark_comparison_trial_facts(
      p_workspace_id, p_factory_id, p_experiment_id, statement_timestamp()
    ) trial
    where trial.candidate_key = candidate.candidate_key and trial.eligibility = 'eligible'
      and (stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
        p_workspace_id, p_factory_id, trial.task_revision_id) = stage_slug)
    having count(*) = resolved and count(trial.wall_runtime_ms) = resolved;
  if limits->>'maxLatencyMs' is not null and latency_ms is null then
    raise exception 'Wall latency is unavailable for one or more comparable trials.' using errcode = 'PT422';
  end if;
  if latency_ms > (limits->>'maxLatencyMs')::integer then
    raise exception 'The measured p95 wall latency exceeds the selected ceiling.' using errcode = 'PT422';
  end if;

  -- Measured evidence keeps the original receipt. Priced evidence names its
  -- provenance and the exact pinned price revision instead of a measured mean.
  return jsonb_build_object(
    'version', case when priced then 2 else 1 end, 'experimentId', experiment.id, 'candidateKey', candidate.candidate_key,
    'suite', jsonb_build_object('id', suite.suite_id, 'revisionId', suite.id, 'purpose', suite.purpose, 'name', suite.name),
    'scorerRevisionId', scorer.id, 'scorerName', frontier#>>'{scorer,name}',
    'taskClassName', task_class_name, 'constraints', limits,
    'definitionDigest', candidate.definition_digest, 'replayPolicyRevisionId', experiment.policy_revision_id,
    'replayPolicyDigest', experiment.policy_digest, 'ruleId', p_rule_id, 'capturedAt', statement_timestamp(),
    'qualityPassRateBps', observed#>'{quality,passRateBps}', 'resolvedTrials', resolved,
    'p95WallLatencyMs', latency_ms, 'isRecommended', observed->'isRecommended'
  ) || case when priced then jsonb_build_object('meanCostUsd', observed#>>'{cost,meanCostUsd}',
      'costProvenance', 'priced', 'priceRevisionIds', jsonb_build_array(candidate.price_revision_id))
    else jsonb_build_object('measuredMeanCostUsd', observed#>>'{cost,meanCostUsd}') end
    -- Only stage-matched receipts name the stage their evidence came from.
    || case when stage_matched then jsonb_build_object('evidenceStageSlug', stage_slug)
      else '{}'::jsonb end;
end;
$function$;
