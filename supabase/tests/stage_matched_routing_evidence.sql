begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- Exact copies of the bodies before stage-matched evidence, for parity. The
-- previous draft qualification reads the previous frontier, and the previous
-- target check reads the previous evidence reason.
create function pg_temp.legacy_evidence_reason(workspace_id uuid, factory_id uuid, experiment_id uuid, candidate_key text, scorer_revision_ref text, constraints jsonb)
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
    (legacy_evidence_reason.workspace_id, legacy_evidence_reason.factory_id,
     legacy_evidence_reason.experiment_id)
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
  where cell.eligibility = 'eligible' and cell.candidate_key = legacy_evidence_reason.candidate_key;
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
    where fact.eligibility = 'eligible' and fact.candidate_key = legacy_evidence_reason.candidate_key;
    if latency_coverage.measured <> coverage.eligible then return 'latency_unavailable'; end if;
    if latency_coverage.p95 > max_latency then return 'threshold_not_met'; end if;
  end if;
  if constraints->>'minConfidenceBps' is not null then return 'confidence_unavailable'; end if;
  return null;
end;
$function$;

create function pg_temp.legacy_frontier(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_actor_user_id uuid, p_scorer_revision_id uuid DEFAULT NULL::uuid, p_after_candidate_key text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_quality_floor_bps integer DEFAULT 8000, p_min_resolved_trials integer DEFAULT 2)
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

create function pg_temp.legacy_qualify_draft(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_id uuid, p_candidate_key text, p_suite_revision_id uuid, p_scorer_revision_id uuid, p_definition jsonb, p_rule_id uuid)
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
  select entry.value->>'name' into task_class_name
    from jsonb_array_elements(p_definition#>'{modelRouting,taskClasses}') entry
    where entry.value->>'id' = rule->>'taskClassId';
  if candidate_definition is null or
    task_class_name is null or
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
  frontier := pg_temp.legacy_frontier(p_workspace_id, p_factory_id,
    p_experiment_id, p_actor_user_id, scorer.id, null, 100,
    (limits->>'qualityFloorBps')::integer, (limits->>'minResolvedTrials')::integer);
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
    else jsonb_build_object('measuredMeanCostUsd', observed#>>'{cost,meanCostUsd}') end;
end;
$function$;

create function pg_temp.legacy_check_target(admission public.session_factory_admission_inputs, session_row public.sessions, configuration jsonb, constraints jsonb)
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

  return query select candidate.candidate_key, pg_temp.legacy_evidence_reason(
    admission.workspace_id, admission.factory_id, candidate.experiment_id, candidate.candidate_key,
    configuration->>'scorerRevisionId', constraints);
exception when data_exception then
  return query select null::text, 'invalid_policy'::text;
end;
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

select is((select array_agg(task.source_provenance->'stageSlug' order by stage.slot)
    from stage_tasks stage join public.factory_benchmark_tasks task on task.id = stage.task_id),
  array['"plan"'::jsonb, '"plan"', '"build"', 'null', null],
  'captured tasks record their run stage, a stageless run records null, and a provenance can lack the key');
select is((select array_agg(internal.factory_benchmark_task_revision_stage_slug(pg_temp.live_id(11), scope.factory_id,
    stage.revision_id) order by stage.slot) from stage_tasks stage cross join live_scope scope),
  array['plan', 'plan', 'build', null, null], 'a null or missing stageSlug reads as no stage');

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
create function pg_temp.reason(p_position integer, p_limits jsonb, p_stage text default null) returns text language sql as $$
  select internal.factory_model_routing_evidence_reason(scope.workspace_id, scope.factory_id, pg_temp.live_id(690),
    (pg_temp.candidate(p_position)).candidate_key, null, p_limits, p_stage)
  from live_scope scope;
$$;
create function pg_temp.legacy_reason(p_position integer, p_limits jsonb) returns text language sql as $$
  select pg_temp.legacy_evidence_reason(scope.workspace_id, scope.factory_id, pg_temp.live_id(690),
    (pg_temp.candidate(p_position)).candidate_key, null, p_limits)
  from live_scope scope;
$$;
create function pg_temp.frontier(p_stage text, p_floor integer default 8000, p_minimum integer default 2) returns jsonb
language sql as $$
  select internal.factory_benchmark_frontier(workspace_id, factory_id, pg_temp.live_id(690), owner_id, null, null, 50,
    p_floor, p_minimum, p_stage)
  from live_scope;
$$;
create function pg_temp.item(p_frontier jsonb, p_position integer) returns jsonb language sql as $$
  select item from jsonb_array_elements(p_frontier->'items') item where (item->>'position')::integer = p_position;
$$;

-- With no stage, every reader is exactly the previous one.
create temp table parity_limits(label text, value jsonb);
insert into parity_limits values
  ('quality floor above the cohort', pg_temp.limits(8000, 2, null)),
  ('whole cohort qualifies', pg_temp.limits(6000, 3, 0.25, 600000)),
  ('cost ceiling below the mean', pg_temp.limits(6000, 3, 0.02)),
  ('too few trials', pg_temp.limits(6000, 11, null)),
  ('latency ceiling below p95', pg_temp.limits(6000, 3, null, 1)),
  ('confidence floor', pg_temp.limits(6000, 3, null, null, 5000)),
  ('invalid policy', pg_temp.limits(6000, 1, null));
select is_empty($$select label, position from parity_limits cross join generate_series(1, 2) position
    where pg_temp.reason(position, value) is distinct from pg_temp.legacy_reason(position, value)
      or pg_temp.reason(position, value, null) is distinct from pg_temp.legacy_reason(position, value)$$,
  'a null stage returns the previous evidence reason for measured and priced candidates');
select is(array(select pg_temp.reason(position, value) from parity_limits cross join generate_series(1, 2) position
    order by label, position),
  array['confidence_unavailable', 'confidence_unavailable', 'threshold_not_met', 'threshold_not_met',
    'invalid_policy', 'invalid_policy', 'threshold_not_met', 'threshold_not_met', 'threshold_not_met',
    'threshold_not_met', 'threshold_not_met', 'threshold_not_met', null, null]::text[],
  'the parity cases cover each evidence outcome');
select is_empty($$select floor_bps, minimum from (values (8000, 2), (6000, 3), (0, 10)) policy(floor_bps, minimum)
    cross join live_scope
    where (public.read_factory_benchmark_frontier(workspace_id, factory_id, pg_temp.live_id(690), owner_id, null, null,
        50, floor_bps, minimum) - 'snapshotAt')
      is distinct from (pg_temp.legacy_frontier(workspace_id, factory_id, pg_temp.live_id(690), owner_id, null, null,
        50, floor_bps, minimum) - 'snapshotAt')
      or (pg_temp.frontier(null, floor_bps, minimum) - 'snapshotAt')
      is distinct from (pg_temp.legacy_frontier(workspace_id, factory_id, pg_temp.live_id(690), owner_id, null, null,
        50, floor_bps, minimum) - 'snapshotAt')
    $$, 'the public frontier and the unscoped internal frontier equal the previous frontier');

-- Hand-computed whole-comparison numbers: 6 of 10 trials pass per candidate.
-- Priced mean = (4 x 0.01022 + 2 x 0.02022 + 4 x 0.03022) / 10 = 0.02022.
-- Measured mean = (4 x 0.15 + 2 x 0.16 + 4 x 0.17) / 10 = 0.16.
select is(pg_temp.item(pg_temp.frontier(null), 1)#>'{counts,resolved}', '10'::jsonb, 'the whole comparison resolves ten trials');
select is(pg_temp.item(pg_temp.frontier(null, 6000), 1)#>>'{quality,passRateBps}', '6000', 'the whole comparison passes 60%');
select is(pg_temp.item(pg_temp.frontier(null, 6000), 1)#>>'{cost,meanCostUsd}', '0.02022', 'the whole priced mean');
select is(pg_temp.item(pg_temp.frontier(null, 6000), 2)#>>'{cost,meanCostUsd}', '0.16', 'the whole measured mean');

-- Stage plan: only its four trials per candidate count, all passing.
select is(pg_temp.frontier('plan')#>'{cohort,eligibleSlotCount}', '4'::jsonb, 'plan scopes the cohort to its four slots');
select is(pg_temp.item(pg_temp.frontier('plan'), 1)->'counts', jsonb_build_object('planned', 4, 'eligible', 4,
    'excluded', 0, 'started', 4, 'terminal', 4, 'comparable', 4, 'resolved', 4, 'scored', 4, 'pass', 4, 'fail', 0,
    'nonPassFailure', 0, 'unresolved', 0), 'plan counts only plan trials');
select is(pg_temp.item(pg_temp.frontier('plan'), 1)#>>'{quality,passRateBps}', '10000', 'plan passes every trial');
select is((pg_temp.item(pg_temp.frontier('plan'), 1)->'cost') - array['measuredUsd', 'estimatedUsd'],
  jsonb_build_object('meanCostUsd', '0.01022', 'measuredTrials', 0, 'estimatedTrials', 0, 'unavailableTrials', 0,
    'pendingTrials', 0, 'neverStartedTrials', 0, 'pricedUsd', '0.00088', 'pricedTrials', 4, 'provenance', 'priced'),
  'plan priced cost is 0.00022 execution plus 0.01 judge per trial');
select is(pg_temp.item(pg_temp.frontier('plan'), 2)#>>'{cost,meanCostUsd}', '0.15', 'plan measured cost is 0.14 plus 0.01');
select is(pg_temp.item(pg_temp.frontier('plan'), 2)#>>'{cost,provenance}', 'measured', 'measured cost stays measured');
select is(pg_temp.item(pg_temp.frontier('plan'), 1)->'isRecommended', 'true'::jsonb, 'the cheaper plan candidate is recommended');
select is(pg_temp.item(pg_temp.frontier('build'), 1)#>>'{counts,resolved}', '2', 'build counts its two trials');
select is(pg_temp.item(pg_temp.frontier('build'), 1)#>>'{cost,meanCostUsd}', '0.02022', 'build priced mean');
select is(pg_temp.frontier('deploy')#>'{cohort,eligibleSlotCount}', '0'::jsonb, 'a stage without tasks has no trials');
select is(pg_temp.frontier('Plan')#>'{cohort,eligibleSlotCount}', '0'::jsonb, 'matching is case-sensitive');
select is(pg_temp.frontier(' plan')#>'{cohort,eligibleSlotCount}', '0'::jsonb, 'matching is not trimmed');
select is(pg_temp.frontier('')#>'{cohort,eligibleSlotCount}', '0'::jsonb, 'an empty stage matches no stageless task');
select is((pg_temp.frontier('plan')#>>'{cohort,eligibleSlotCount}')::integer
    + (pg_temp.frontier('build')#>>'{cohort,eligibleSlotCount}')::integer, 6,
  'stageless tasks belong to no stage, so the stages cover six of ten slots');

-- Evidence reason with a stage.
select is(pg_temp.reason(1, pg_temp.limits(8000, 3, 0.011, 600000)), 'threshold_not_met',
  'the whole comparison misses an 80% floor');
select is(pg_temp.reason(1, pg_temp.limits(8000, 3, 0.011, 600000), 'plan'), null,
  'plan evidence clears the floor, sample, priced cost and latency limits from plan trials alone');
select is(pg_temp.reason(1, pg_temp.limits(8000, 3, 0.0102), 'plan'), 'threshold_not_met',
  'the plan priced mean 0.01022 is compared with the exact ceiling');
select is(pg_temp.reason(2, pg_temp.limits(8000, 3, 0.15), 'plan'), null, 'plan measured mean 0.15 meets its ceiling');
select is(pg_temp.reason(2, pg_temp.limits(8000, 3, 0.1499), 'plan'), 'threshold_not_met', 'plan measured mean above the ceiling');
select is(pg_temp.reason(1, pg_temp.limits(8000, 5, null), 'plan'), 'threshold_not_met', 'plan has four trials, not five');
select is(pg_temp.reason(1, pg_temp.limits(6000, 3, null, 1), 'plan'), 'threshold_not_met',
  'plan latency is measured from plan trials and checked against the ceiling');
select is(pg_temp.reason(1, pg_temp.limits(6000, 3, null)), null, 'the whole comparison qualifies with three trials at 60%');
select is(pg_temp.reason(1, pg_temp.limits(6000, 3, null), 'build'), 'threshold_not_met',
  'build has only two trials, so it is insufficient even though the whole comparison qualifies');
select is(pg_temp.reason(1, pg_temp.limits(6000, 2, null), 'build'), null, 'build qualifies at its own sample size');
select is(pg_temp.reason(1, pg_temp.limits(6000, 2, null), 'deploy'), 'evidence_unavailable',
  'a stage that matches no task has no evidence');
select is(pg_temp.reason(1, pg_temp.limits(6000, 2, null), 'Plan'), 'evidence_unavailable', 'Plan does not match plan');
select is(pg_temp.reason(1, pg_temp.limits(6000, 2, null), ''), 'evidence_unavailable', 'stageless tasks never match');
select is(pg_temp.reason(1, pg_temp.limits(6000, 2, null, null, 5000), 'plan'), 'confidence_unavailable',
  'a confidence floor stays unavailable for a stage');
select is(pg_temp.reason(1, pg_temp.limits(6000, 1, null), 'plan'), 'invalid_policy', 'policy validation runs first');

-- The routing target check passes its stage to the evidence reason.
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
values (pg_temp.live_id(1), 'platform_api_key', 'stage-evidence-ciphertext');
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
create function pg_temp.target(p_position integer, p_limits jsonb, p_stage text default null) returns text language sql as $$
  select coalesce(checked.reason, 'qualified:' || (checked.benchmark_candidate_key = (pg_temp.candidate(p_position)).candidate_key))
  from internal.check_factory_model_routing_target(pg_temp.admission(), null::public.sessions,
    pg_temp.configuration(p_position), p_limits, p_stage) checked;
$$;
create function pg_temp.legacy_target(p_position integer, p_limits jsonb) returns text language sql as $$
  select coalesce(checked.reason, 'qualified:' || (checked.benchmark_candidate_key = (pg_temp.candidate(p_position)).candidate_key))
  from pg_temp.legacy_check_target(pg_temp.admission(), null::public.sessions,
    pg_temp.configuration(p_position), p_limits) checked;
$$;
select is_empty($$select label, position from parity_limits cross join generate_series(1, 2) position
    where pg_temp.target(position, value) is distinct from pg_temp.legacy_target(position, value)$$,
  'a null stage returns the previous target check');
select is(pg_temp.target(1, pg_temp.limits(6000, 3, null)), 'qualified:true', 'the whole comparison qualifies the target');
select is(pg_temp.target(1, pg_temp.limits(6000, 3, null), 'build'), 'threshold_not_met', 'build evidence is too small for the target');
select is(pg_temp.target(1, pg_temp.limits(8000, 3, null), 'plan'), 'qualified:true', 'plan evidence qualifies the target');
select is(pg_temp.target(1, pg_temp.limits(8000, 3, null), 'deploy'), 'evidence_unavailable', 'no matching task, no target');

-- Draft qualification: version 1 is the previous computation; version 2
-- scopes each rule to trials of the stage named by its task class slug.
create function pg_temp.draft(p_version integer, p_position integer, p_slug text, p_limits jsonb) returns jsonb
language sql as $$
  select revision.definition_json::jsonb || jsonb_build_object('modelRouting', jsonb_build_object('version', p_version,
    'taskClasses', jsonb_build_array(jsonb_build_object('id', pg_temp.live_id(701), 'slug', p_slug, 'name', 'Stage class')),
    'rules', jsonb_build_array(jsonb_build_object('id', pg_temp.live_id(702), 'taskClassId', pg_temp.live_id(701),
      'configuration', pg_temp.configuration(p_position),
      'constraints', p_limits, 'onUnavailable', '{"kind":"escalate"}'::jsonb)),
    'onUnmatched', '{"kind":"escalate"}'::jsonb))
  from public.factory_definition_revisions revision
  where revision.id = (pg_temp.candidate(p_position)).definition_revision_id;
$$;
create function pg_temp.qualify(p_version integer, p_position integer, p_slug text, p_limits jsonb) returns jsonb
language sql as $$
  select internal.qualify_factory_routing_draft(scope.workspace_id, scope.factory_id, scope.owner_id, pg_temp.live_id(690),
    (pg_temp.candidate(p_position)).candidate_key, (select id from stage_suite), (select id from frontier_scorer),
    pg_temp.draft(p_version, p_position, p_slug, p_limits), pg_temp.live_id(702)) - 'capturedAt'
  from live_scope scope;
$$;
create function pg_temp.legacy_qualify(p_version integer, p_position integer, p_slug text, p_limits jsonb) returns jsonb
language sql as $$
  select pg_temp.legacy_qualify_draft(scope.workspace_id, scope.factory_id, scope.owner_id, pg_temp.live_id(690),
    (pg_temp.candidate(p_position)).candidate_key, (select id from stage_suite), (select id from frontier_scorer),
    pg_temp.draft(p_version, p_position, p_slug, p_limits), pg_temp.live_id(702)) - 'capturedAt'
  from live_scope scope;
$$;

select is(pg_temp.qualify(1, position, 'plan', pg_temp.limits(6000, 3, 0.25, 600000)),
    pg_temp.legacy_qualify(1, position, 'plan', pg_temp.limits(6000, 3, 0.25, 600000)),
    'a version 1 receipt equals the previous receipt for candidate ' || position)
from generate_series(1, 2) position;
select is(pg_temp.qualify(1, 1, 'plan', pg_temp.limits(6000, 3, 0.25, 600000))
    - array['suite', 'constraints', 'scorerName', 'taskClassName', 'definitionDigest', 'replayPolicyRevisionId',
      'replayPolicyDigest', 'scorerRevisionId', 'experimentId', 'ruleId', 'candidateKey', 'p95WallLatencyMs', 'priceRevisionIds'],
  jsonb_build_object('version', 2, 'qualityPassRateBps', 6000, 'resolvedTrials', 10, 'isRecommended', true,
    'meanCostUsd', '0.02022', 'costProvenance', 'priced'),
  'a version 1 draft uses the whole comparison and names no stage');
select throws_ok($$select pg_temp.qualify(1, 1, 'plan', pg_temp.limits(8000, 3, 0.25))$$, 'PT422',
  'The measured pass rate is below the selected quality floor.', 'version 1 keeps the whole-comparison floor');
select throws_ok($$select pg_temp.legacy_qualify(1, 1, 'plan', pg_temp.limits(8000, 3, 0.25))$$, 'PT422',
  'The measured pass rate is below the selected quality floor.', 'the previous computation raised the same error');

select is(pg_temp.qualify(2, 1, 'plan', pg_temp.limits(8000, 3, 0.011, 600000))
    - array['suite', 'constraints', 'scorerName', 'taskClassName', 'definitionDigest', 'replayPolicyRevisionId',
      'replayPolicyDigest', 'scorerRevisionId', 'experimentId', 'ruleId', 'candidateKey', 'p95WallLatencyMs', 'priceRevisionIds'],
  jsonb_build_object('version', 2, 'qualityPassRateBps', 10000, 'resolvedTrials', 4, 'isRecommended', true,
    'meanCostUsd', '0.01022', 'costProvenance', 'priced', 'evidenceStageSlug', 'plan'),
  'a version 2 priced receipt uses plan trials only and names the stage');
select ok((pg_temp.qualify(2, 1, 'plan', pg_temp.limits(8000, 3, 0.011, 600000))->>'p95WallLatencyMs')::bigint >= 50,
  'version 2 latency comes from the plan trials');
select is(pg_temp.qualify(2, 2, 'plan', pg_temp.limits(8000, 3, 0.15))
    - array['suite', 'constraints', 'scorerName', 'taskClassName', 'definitionDigest', 'replayPolicyRevisionId',
      'replayPolicyDigest', 'scorerRevisionId', 'experimentId', 'ruleId', 'candidateKey', 'p95WallLatencyMs'],
  jsonb_build_object('version', 1, 'qualityPassRateBps', 10000, 'resolvedTrials', 4, 'isRecommended', false,
    'measuredMeanCostUsd', '0.15', 'evidenceStageSlug', 'plan'),
  'a version 2 measured receipt keeps its receipt version and names the stage');
select throws_ok($$select pg_temp.qualify(2, 1, 'plan', pg_temp.limits(8000, 3, 0.0102))$$, 'PT422',
  'The priced mean cost exceeds the selected ceiling.', 'the plan priced total is checked against the ceiling');
select throws_ok($$select pg_temp.qualify(2, 1, 'build', pg_temp.limits(6000, 3, 0.25))$$, 'PT422',
  'The candidate has fewer resolved trials than the selected minimum.',
  'build has too few trials even though the whole comparison qualifies');
select is(pg_temp.qualify(2, 1, 'build', pg_temp.limits(6000, 2, 0.25))->'resolvedTrials', '2'::jsonb,
  'build qualifies at its own sample size');
select throws_ok($$select pg_temp.qualify(2, 1, 'deploy', pg_temp.limits(6000, 2, 0.25))$$, 'PT422',
  'The candidate does not have complete comparable quality and cost evidence.', 'a stage without tasks has no evidence');
select throws_ok($$select pg_temp.qualify(2, 1, 'Plan', pg_temp.limits(6000, 2, 0.25))$$, 'PT422',
  'The candidate does not have complete comparable quality and cost evidence.', 'a draft class slug matches exactly');
select throws_ok($$select pg_temp.qualify(2, 1, null, pg_temp.limits(6000, 2, 0.25))$$, 'PT422',
  'The benchmark configuration does not match this routing draft.', 'a version 2 class needs a slug');

select * from finish();
rollback;
