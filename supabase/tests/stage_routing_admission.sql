-- invariant-oracle: allow NoStrandedInProgress -- cancels jobs by direct writes between admission cases
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- Version 2 routing policies decide per stage. These tests admit sessions
-- through the real write path. Version 1 still decides once per session.

\ir fixtures/stage_routing.psql

select pg_temp.pin(801, pg_temp.policy(2, pg_temp.stage_rules()));

-- Policy resolution -------------------------------------------------------------------------

create function pg_temp.resolve(p_policy jsonb, p_slug text) returns jsonb language sql as $$
  select internal.resolve_factory_model_routing_policy(p_policy, pg_temp.admission(), null::public.sessions, p_slug)
$$;
-- Version 1 policies over every outcome: whole-comparison evidence selects,
-- misses a floor, falls back, falls back to an unavailable target, has no rule,
-- has no class, falls back for an unmatched class, is ambiguous or invalid.
create temp table version_1_policies(label text, policy jsonb);
insert into version_1_policies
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
insert into version_1_policies
select 'ambiguous class', jsonb_set(policy, '{taskClasses,1,slug}', '"plan"') from version_1_policies where label = 'selected primary';

-- One line per decision: the rule, the source, the candidate it runs or why it escalated, and
-- why an earlier target was skipped.
create function pg_temp.candidate_position(p_key text) returns integer language sql as $$
  select position from generate_series(1, 2) position where pg_temp.key(position) = p_key
$$;
create function pg_temp.summary(p_decision jsonb) returns text language sql as $$
  select concat_ws(' ', 'rule ' || right(p_decision->>'ruleId', 3), p_decision->>'source',
    'candidate ' || (select position from generate_series(1, 2) position
      where pg_temp.configuration(position) = p_decision->'configuration'
        and position = pg_temp.candidate_position(p_decision->>'benchmarkCandidateKey')),
    nullif(p_decision->>'reason', 'qualified'), 'after ' || (p_decision->>'initialReason'))
$$;
select results_eq($$select label, slug, pg_temp.summary(pg_temp.resolve(policy, nullif(slug, 'none')))
    from version_1_policies cross join unnest(array['plan', 'build', 'ship', 'review', 'none']) with ordinality slugs(slug, place)
    order by label collate "C", place$$,
  $$select label, slug, decision from (values
    ('ambiguous class', array['ambiguous_class', 'unmatched_class', 'no_rule', 'unmatched_class', 'unmatched_class']),
    ('ambiguous rule', array['ambiguous_rule', 'no_rule', 'no_rule', 'unmatched_class', 'unmatched_class']),
    ('below the floor', array['rule 731 threshold_not_met', 'no_rule', 'no_rule', 'unmatched_class', 'unmatched_class']),
    ('fallback selected', array['rule 731 rule_fallback candidate 2 after configuration_unavailable', 'no_rule', 'no_rule',
      'unmatched_class', 'unmatched_class']),
    ('fallback unavailable', array['rule 731 threshold_not_met after threshold_not_met', 'no_rule', 'no_rule',
      'unmatched_class', 'unmatched_class']),
    ('invalid', array['invalid_policy', 'invalid_policy', 'invalid_policy', 'invalid_policy', 'invalid_policy']),
    ('measured selected', array['no_rule', 'rule 732 primary candidate 2', 'no_rule', 'unmatched_class', 'unmatched_class']),
    ('selected primary', array['rule 731 primary candidate 1', 'no_rule', 'no_rule', 'unmatched_class', 'unmatched_class']),
    ('stage rules', array['rule 721 threshold_not_met', 'rule 722 primary candidate 2', 'rule 723 primary candidate 1',
      'unmatched_class', 'unmatched_class']),
    ('unmatched fallback', array['rule 731 primary candidate 1', 'unmatched_fallback candidate 2 after no_rule',
      'unmatched_fallback candidate 2 after no_rule', 'unmatched_fallback candidate 2 after unmatched_class',
      'unmatched_fallback candidate 2 after unmatched_class'])
  ) expected(label, decisions)
  cross join unnest(decisions, array['plan', 'build', 'ship', 'review', 'none']) with ordinality cells(decision, slug, place)
  order by label collate "C", place$$,
  'version 1: every policy selects, falls back or escalates for each slug on the whole comparison');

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
  array[pg_temp.live_id(111)::text, pg_temp.live_id(112)::text], 'each stage pins its own configuration');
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
select is(pg_temp.effective('canary-baseline', 901),
  case when (pg_temp.decision('canary-baseline', 901)).canary_arm = 'baseline'
    then (pg_temp.decision('canary-baseline', 901)).canary_baseline_execution
    else (pg_temp.decision('canary-baseline', 901)).execution end,
  'the canary stage reads the execution of its recorded arm');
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
  'The reviewed routing policy escalated this task (evidence_unavailable)',
  'an override cannot route an escalated stage, which is refused like an escalated version 1 task');
select throws_ok($$select * from pg_temp.override(1001, 723, 'primary', 41)$$, 'PT422',
  'The reviewed routing rule does not apply to the admitted task class.',
  'an override cannot route a stage that has no decision');
select throws_ok($$select * from pg_temp.override(1001, 721, 'primary', 902)$$, 'PT422',
  'The reviewed routing rule does not apply to the admitted task class.',
  'an override names the rule of its own stage');
-- Both candidates run the same model, so the stamped identity alone cannot
-- show whether the writer restamped the first run. Record every write of the
-- run identity columns instead.
create temp table run_restamps(run_id uuid, session_id uuid, provider text, model text);
create function pg_temp.record_restamp() returns trigger language plpgsql as $$
begin
  insert into run_restamps values (new.id, new.session_id, new.model_provider, new.model_name);
  return new;
end;
$$;
create trigger record_restamp after update of model_provider, model_name on public.agent_runs
  for each row execute function pg_temp.record_restamp();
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
select is((select count(*) from run_restamps where session_id = pg_temp.sid('override-build')), 0::bigint,
  'an override of a later stage does not restamp the first run');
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
select is((select array_agg(format('%s:%s/%s', restamp.run_id = run.id, restamp.provider, restamp.model))
    from run_restamps restamp cross join lateral (select id from public.agent_runs
      where session_id = pg_temp.sid('override-plan') order by created_at limit 1) run
    where restamp.session_id = pg_temp.sid('override-plan')),
  array[format('t:%s/%s', pg_temp.configuration(1)->>'harness',
    pg_temp.effective('override-plan', 901)->>'modelName')],
  'a first-stage override restamps the queued first run once with the override execution');
drop trigger record_restamp on public.agent_runs;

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

-- Version 1 admission -------------------------------------------------------------------------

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
  return (select jsonb_strip_nulls(jsonb_build_object(
      'scope', admission.routing_scope,
      'mode', admission.routing_decision->>'mode',
      'decision', pg_temp.summary(admission.routing_decision),
      'execution', pg_temp.candidate_position(admission.routing_execution->>'benchmarkCandidateKey'),
      'arm', admission.routing_canary_arm,
      'eligible', admission.routing_canary_eligible,
      'baseline', pg_temp.candidate_position(admission.routing_canary_baseline_execution->>'benchmarkCandidateKey'),
      'override', (select format('rule %s %s candidate %s activation %s by %s: %s', right(override.rule_id::text, 3),
          override.target, pg_temp.candidate_position(override.routing_execution->>'benchmarkCandidateKey'),
          override.activation_number, right(override.actor_member_id::text, 2), override.reason)
        from public.session_factory_routing_overrides override
        where override.session_id = created and override.stage_id is null),
      -- The candidate that runs the session, then each stage in order.
      'effective', (select string_agg(coalesce(pg_temp.candidate_position(internal.effective_factory_routing_execution(
          admission.workspace_id, admission.factory_id, created, stage.id)->>'benchmarkCandidateKey')::text, '-'), ''
          order by stage.position nulls first)
        from (select null::uuid as id, null::integer as position union all
          select id, position from public.pipeline_stages where pipeline_id = pg_temp.live_id(40)) stage),
      'firstRun', pg_temp.first_run(p_label))) || jsonb_build_object(
      'stageDecisions', (select count(*) from public.session_factory_stage_routing_decisions decision
        where decision.session_id = created))
    from public.session_factory_admission_inputs admission where admission.session_id = created);
exception when others then
  return jsonb_build_object('error', sqlstate || ' ' || sqlerrm);
end;
$$;
create temp table version_1_outcomes(label text primary key, outcome jsonb);
-- Each session draws its own canary bucket from its random id. A canary scenario names the arm it
-- covers and admits a fresh session (new label and request) until one lands on that arm. Every
-- admitted session's arm is checked against its own bucket below.
create function pg_temp.parity(p_label text, p_override integer default null, p_activation bigint default null,
  p_arm text default null)
returns void language plpgsql as $$
declare found jsonb; attempt integer := 0;
begin
  loop
    found := pg_temp.outcome(p_label || case when attempt = 0 then '' else '#' || attempt end, p_override + attempt, p_activation);
    exit when p_arm is null or attempt >= 5 or found->>'arm' = p_arm;
    attempt := attempt + 1;
  end loop;
  insert into version_1_outcomes values (p_label, found);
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
select pg_temp.parity('v1-shadow');
select pg_temp.activate(9, 807);
select pg_temp.parity('v1-shadow-no-rule');
select pg_temp.review(10, 804);
select pg_temp.parity('v1-active');
select pg_temp.review(11, 806);
select pg_temp.parity('v1-fallback');
select pg_temp.review(12, 805);
select pg_temp.parity('v1-unavailable');
select pg_temp.review(13, 807);
select pg_temp.parity('v1-active-no-rule');
select pg_temp.review(14, 804);
select pg_temp.canary(14, 804, 9999);
select pg_temp.parity('v1-canary-candidate', p_arm => 'candidate');
select pg_temp.review(15, 804);
select pg_temp.canary(15, 804, 1);
select pg_temp.parity('v1-canary-baseline', p_arm => 'baseline');
select pg_temp.parity('v1-canary-override', 1101, 15, 'baseline');
select pg_temp.review(16, 804);
select pg_temp.parity('v1-override', 1111, 16);

select is_empty($$select admission.session_id from public.session_factory_admission_inputs admission
    join public.factory_routing_canaries canary on canary.id = admission.routing_canary_id
    where admission.routing_canary_arm is distinct from
      case when admission.routing_canary_bucket < canary.candidate_bps then 'candidate' else 'baseline' end
      and admission.routing_canary_eligible$$,
  'version 1: every eligible canary session''s arm follows its own bucket');
select results_eq('select label, outcome from version_1_outcomes order by label collate "C"',
  $$select 'v1-' || label, expected || case when expected ? 'error' then '{}'
      else '{"scope": "session", "firstRun": "codex/gpt-4.1-2025-04-14/t", "stageDecisions": 0}' end::jsonb
    from (values
    ('active', '{"mode": "active", "decision": "rule 731 primary candidate 1", "execution": 1, "effective": "11111"}'::jsonb),
    ('active-no-rule', '{"error": "PT422 The reviewed routing policy escalated this task (no_rule)"}'),
    ('canary-baseline', '{"mode": "shadow", "decision": "rule 731 primary candidate 1", "arm": "baseline", "eligible": true,
      "baseline": 1, "effective": "11111"}'),
    ('canary-candidate', '{"mode": "active", "decision": "rule 731 primary candidate 1", "arm": "candidate", "eligible": true,
      "execution": 1, "effective": "11111"}'),
    ('canary-override', '{"mode": "shadow", "decision": "rule 731 primary candidate 1", "arm": "baseline", "eligible": true,
      "override": "rule 731 rule_fallback candidate 2 activation 15 by 21: Reviewed stage override", "effective": "22222"}'),
    ('fallback', '{"mode": "active", "decision": "rule 731 rule_fallback candidate 2 after configuration_unavailable",
      "execution": 2, "effective": "22222"}'),
    ('override', '{"mode": "active", "decision": "rule 731 primary candidate 1", "execution": 1,
      "override": "rule 731 rule_fallback candidate 2 activation 16 by 21: Reviewed stage override", "effective": "22222"}'),
    ('shadow', '{"mode": "shadow", "decision": "rule 731 primary candidate 1", "effective": "-----"}'),
    ('shadow-no-rule', '{"mode": "shadow", "decision": "no_rule", "effective": "-----"}'),
    ('unavailable', '{"error": "PT422 The reviewed routing policy escalated this task (threshold_not_met)"}')
  ) scenario(label, expected) order by label collate "C"$$,
  'version 1: shadow, active, fallback, escalated, canary and overridden sessions keep one decision for every stage');
select throws_ok($$select * from pg_temp.override(1105, 731, 'rule_fallback', 901, 16, 804)$$, '22023',
  'A session-wide routing override cannot select a stage.', 'a version 1 override cannot select a stage');

-- A stage outside the canary that the baseline does not route ----------------------------------
--
-- The baseline activation routes only plan, the canary class. The candidate
-- also routes build. Almost every session is a baseline session.

select pg_temp.pin(808, pg_temp.policy(2, jsonb_build_array(pg_temp.rule(721, 711, 1, pg_temp.limits(8000, 3, 0.011)))));
select pg_temp.review(17, 808);
select pg_temp.review(18, 801);
select pg_temp.canary(18, 801, 1);
select lives_ok($$select pg_temp.admit('canary-unrouted-baseline-stage')$$,
  'a stage outside the canary that the baseline activation does not route does not refuse the session');
select pg_temp.park('canary-unrouted-baseline-stage');
select is(pg_temp.routed_stages('canary-unrouted-baseline-stage'), array['1:plan:selected'],
  'that stage gets no decision row');
select is(pg_temp.effective('canary-unrouted-baseline-stage', 902), null, 'and runs unrouted');
select is(pg_temp.assignment('canary-unrouted-baseline-stage', 901),
  case when (pg_temp.decision('canary-unrouted-baseline-stage', 901)).canary_bucket < 1
    then format('t:t:candidate:%s:', pg_temp.key(1)) else format('t:t:baseline::%s', pg_temp.key(1)) end,
  'while the canary stage keeps its assignment');
-- The canary stage's own baseline still refuses: here the baseline routes only build.
select pg_temp.pin(809, pg_temp.policy(2, jsonb_build_array(pg_temp.rule(722, 712, 2, pg_temp.limits(6000, 2, null), 1))));
select pg_temp.review(19, 809);
select pg_temp.review(20, 801);
select pg_temp.canary(20, 801, 1);
create function pg_temp.admit_outcome(p_label text) returns text language plpgsql as $$
begin
  perform pg_temp.admit(p_label);
  return (pg_temp.decision(p_label, 901)).canary_arm;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- One session in ten thousand is a candidate session, which has no baseline.
select ok(outcome = 'candidate' or outcome like 'PT422 The reviewed routing baseline escalated this task (%',
  'a baseline that does not route the canary stage still refuses a baseline session: ' || outcome)
from pg_temp.admit_outcome('canary-unrouted-baseline') outcome;

select * from finish();
rollback;
