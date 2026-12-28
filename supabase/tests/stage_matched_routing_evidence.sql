begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql
\ir fixtures/stage_routing.psql

select is((select array_agg(task.source_provenance->'stageSlug' order by stage.slot)
    from stage_tasks stage join public.factory_benchmark_tasks task on task.id = stage.task_id),
  array['"plan"'::jsonb, '"plan"', '"build"', 'null', null],
  'captured tasks record their run stage, a stageless run records null, and a provenance can lack the key');
select is((select array_agg(internal.factory_benchmark_task_revision_stage_slug(pg_temp.live_id(11), scope.factory_id,
    stage.revision_id) order by stage.slot) from stage_tasks stage cross join live_scope scope),
  array['plan', 'plan', 'build', null, null], 'a null or missing stageSlug reads as no stage');

select isnt((pg_temp.candidate(1)).price_revision_id, null, 'the comparison pins the saved price');
create function pg_temp.reason(p_position integer, p_limits jsonb, p_stage text default null) returns text language sql as $$
  select internal.factory_model_routing_evidence_reason(scope.workspace_id, scope.factory_id, pg_temp.live_id(690),
    (pg_temp.candidate(p_position)).candidate_key, null, p_limits, p_stage)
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

-- With no stage, every reader uses the whole comparison.
create temp table whole_limits(label text, value jsonb);
insert into whole_limits values
  ('quality floor above the cohort', pg_temp.limits(8000, 2, null)),
  ('whole cohort qualifies', pg_temp.limits(6000, 3, 0.25, 600000)),
  ('cost ceiling below the mean', pg_temp.limits(6000, 3, 0.02)),
  ('too few trials', pg_temp.limits(6000, 11, null)),
  ('latency ceiling below p95', pg_temp.limits(6000, 3, null, 1)),
  ('confidence floor', pg_temp.limits(6000, 3, null, null, 5000)),
  ('invalid policy', pg_temp.limits(6000, 1, null));
select is(array(select pg_temp.reason(position, value) from whole_limits cross join generate_series(1, 2) position
    order by label, position),
  array['confidence_unavailable', 'confidence_unavailable', 'threshold_not_met', 'threshold_not_met',
    'invalid_policy', 'invalid_policy', 'threshold_not_met', 'threshold_not_met', 'threshold_not_met',
    'threshold_not_met', 'threshold_not_met', 'threshold_not_met', null, null]::text[],
  'without a stage each limit is checked against the whole comparison');
select is(pg_temp.reason(1, '{}'), 'invalid_policy', 'limits without the required keys are an invalid policy');
select is_empty($$select floor_bps, minimum from (values (8000, 2), (6000, 3), (0, 10)) policy(floor_bps, minimum)
    cross join live_scope
    where (public.read_factory_benchmark_frontier(workspace_id, factory_id, pg_temp.live_id(690), owner_id, null, null,
        50, floor_bps, minimum) - 'snapshotAt')
      is distinct from (pg_temp.frontier(null, floor_bps, minimum) - 'snapshotAt')$$,
  'the public frontier is the internal frontier without a stage');

-- Hand-computed whole-comparison numbers: 6 of 10 trials pass per candidate.
-- Priced mean = (4 x 0.01022 + 2 x 0.02022 + 4 x 0.03022) / 10 = 0.02022.
-- Measured mean = (4 x 0.15 + 2 x 0.16 + 4 x 0.17) / 10 = 0.16.
select is(pg_temp.item(pg_temp.frontier(null), 1)#>'{counts,resolved}', '10'::jsonb, 'the whole comparison resolves ten trials');
select is(pg_temp.item(pg_temp.frontier(null, 6000), 1)#>>'{quality,passRateBps}', '6000', 'the whole comparison passes 60%');
select is(pg_temp.item(pg_temp.frontier(null, 6000), 1)#>>'{cost,meanCostUsd}', '0.02022', 'the whole priced mean');
select is(pg_temp.item(pg_temp.frontier(null, 6000), 2)#>>'{cost,meanCostUsd}', '0.16', 'the whole measured mean');

select ok((select frontier->'suite' = jsonb_build_object('id', suite.suite_id, 'revisionId', suite.id,
      'revisionNumber', suite.revision_number, 'name', suite.name)
    and pg_temp.item(frontier, 1) @> jsonb_build_object('plannedHarness', candidate.harness, 'plannedModel', candidate.model,
      'plannedRuntime', candidate.worker_runtime, 'canonicalModelKey', candidate.canonical_model_key,
      'priceRevision', jsonb_build_object('id', price.id, 'revision', price.revision, 'createdAt', price.created_at))
  from pg_temp.frontier(null) frontier cross join stage_suite suite cross join pg_temp.candidate(1) candidate
  join public.benchmark_model_price_revisions price on price.id = candidate.price_revision_id),
  'the frontier names its suite, and each candidate by its model, runtime and pinned price revision');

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
create function pg_temp.target(p_position integer, p_limits jsonb, p_stage text default null) returns text language sql as $$
  select coalesce(checked.reason, 'qualified:' || (checked.benchmark_candidate_key = (pg_temp.candidate(p_position)).candidate_key))
  from internal.check_factory_model_routing_target(pg_temp.admission(), null::public.sessions,
    pg_temp.configuration(p_position), p_limits, p_stage) checked;
$$;
select is(array(select pg_temp.target(position, value) from whole_limits cross join generate_series(1, 2) position
    order by label, position),
  array['confidence_unavailable', 'confidence_unavailable', 'threshold_not_met', 'threshold_not_met',
    'invalid_policy', 'invalid_policy', 'threshold_not_met', 'threshold_not_met', 'threshold_not_met',
    'threshold_not_met', 'threshold_not_met', 'threshold_not_met', 'qualified:true', 'qualified:true'],
  'without a stage the target check gives the whole-comparison reason');
select is(pg_temp.target(1, pg_temp.limits(6000, 3, null)), 'qualified:true', 'the whole comparison qualifies the target');
select is(pg_temp.target(1, pg_temp.limits(6000, 3, null), 'build'), 'threshold_not_met', 'build evidence is too small for the target');
select is(pg_temp.target(1, pg_temp.limits(8000, 3, null), 'plan'), 'qualified:true', 'plan evidence qualifies the target');
select is(pg_temp.target(1, pg_temp.limits(8000, 3, null), 'deploy'), 'evidence_unavailable', 'no matching task, no target');

-- Draft qualification: version 1 uses the whole comparison; version 2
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
-- What every receipt copies from the comparison, the draft and its limits.
create function pg_temp.receipt(p_position integer, p_limits jsonb, p_measured jsonb) returns jsonb language sql as $$
  select jsonb_build_object('experimentId', pg_temp.live_id(690), 'candidateKey', (pg_temp.candidate(p_position)).candidate_key,
    'suite', jsonb_build_object('id', suite.suite_id, 'revisionId', suite.id, 'purpose', 'regression', 'name', 'Stage suite'),
    'scorerRevisionId', scorer.id, 'scorerName', 'Exact quality', 'taskClassName', 'Stage class', 'constraints', p_limits,
    'definitionDigest', definition.canonical_digest, 'replayPolicyRevisionId', policy.id,
    'replayPolicyDigest', policy.policy_digest, 'ruleId', pg_temp.live_id(702)) || p_measured
  from stage_suite suite cross join frontier_scorer scorer cross join live_policy policy
  join public.factory_definition_revisions definition on definition.id = pg_temp.live_id(110 + p_position)
$$;
create function pg_temp.price() returns jsonb language sql as $$
  select jsonb_agg(id) from public.benchmark_model_price_revisions where workspace_id = pg_temp.live_id(11)
$$;

select is(pg_temp.qualify(1, 1, 'plan', pg_temp.limits(6000, 3, 0.25, 600000)) - 'p95WallLatencyMs',
  pg_temp.receipt(1, pg_temp.limits(6000, 3, 0.25, 600000), jsonb_build_object('version', 2, 'qualityPassRateBps', 6000,
    'resolvedTrials', 10, 'isRecommended', true, 'meanCostUsd', '0.02022', 'costProvenance', 'priced',
    'priceRevisionIds', pg_temp.price())),
  'a version 1 draft uses the whole comparison and names no stage');
select is(pg_temp.qualify(1, 2, 'plan', pg_temp.limits(6000, 3, 0.25, 600000)) - 'p95WallLatencyMs',
  pg_temp.receipt(2, pg_temp.limits(6000, 3, 0.25, 600000), jsonb_build_object('version', 1, 'qualityPassRateBps', 6000,
    'resolvedTrials', 10, 'isRecommended', false, 'measuredMeanCostUsd', '0.16')),
  'a version 1 measured receipt uses the whole comparison');
select is(array(select (pg_temp.qualify(1, position, 'plan', pg_temp.limits(6000, 3, 0.25, 600000))->>'p95WallLatencyMs')::bigint
    from generate_series(1, 2) position order by position),
  array(select ceil(percentile_cont(0.95) within group (order by trial.wall_runtime_ms))::bigint from live_scope scope
    cross join lateral internal.factory_benchmark_comparison_trial_facts(scope.workspace_id, scope.factory_id,
      pg_temp.live_id(690), statement_timestamp()) trial
    cross join generate_series(1, 2) position where trial.candidate_key = (pg_temp.candidate(position)).candidate_key
    group by position order by position),
  'version 1 latency is the 95th percentile of all ten trials');
select throws_ok($$select pg_temp.qualify(1, 1, 'plan', pg_temp.limits(8000, 3, 0.25))$$, 'PT422',
  'The measured pass rate is below the selected quality floor.', 'version 1 keeps the whole-comparison floor');

select is(pg_temp.qualify(2, 1, 'plan', pg_temp.limits(8000, 3, 0.011, 600000)) - 'p95WallLatencyMs',
  pg_temp.receipt(1, pg_temp.limits(8000, 3, 0.011, 600000), jsonb_build_object('version', 2, 'qualityPassRateBps', 10000,
    'resolvedTrials', 4, 'isRecommended', true, 'meanCostUsd', '0.01022', 'costProvenance', 'priced',
    'priceRevisionIds', pg_temp.price(), 'evidenceStageSlug', 'plan')),
  'a version 2 priced receipt uses plan trials only and names the stage');
select ok((pg_temp.qualify(2, 1, 'plan', pg_temp.limits(8000, 3, 0.011, 600000))->>'p95WallLatencyMs')::bigint >= 50,
  'version 2 latency comes from the plan trials');
select is(pg_temp.qualify(2, 2, 'plan', pg_temp.limits(8000, 3, 0.15)) - 'p95WallLatencyMs',
  pg_temp.receipt(2, pg_temp.limits(8000, 3, 0.15), jsonb_build_object('version', 1, 'qualityPassRateBps', 10000,
    'resolvedTrials', 4, 'isRecommended', false, 'measuredMeanCostUsd', '0.15', 'evidenceStageSlug', 'plan')),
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
