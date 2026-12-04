begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql
\ir fixtures/stage_routing.psql
\ir fixtures/stage_routing_lifecycle_legacy.psql

-- The reviewed lifecycle of a version 2 (stage-scoped) routing policy:
-- evidence parity, draft qualification, activation, canary designation,
-- rollback, improvement adoption, stage-id matching and the decision receipt.
-- Evidence (fixtures/stage_routing.psql): plan tasks pass for both candidates,
-- build tasks pass, stageless tasks fail, and no task belongs to ship.

create function pg_temp.scorer() returns uuid language sql stable as $$ select id from frontier_scorer $$;

-- Evidence parity ------------------------------------------------------------------------------
--
-- Callers written before stage evidence pass the original argument counts.
-- They get the whole-comparison answer, the same as an explicit null stage.

create temp table evidence_cases(label text, position integer, limits jsonb, expected text);
insert into evidence_cases values
  ('qualified', 1, pg_temp.limits(6000, 3, null), null),
  ('priced cost', 1, pg_temp.limits(6000, 3, 0.25), null),
  ('measured cost', 2, pg_temp.limits(6000, 3, 0.25), null),
  ('below the floor', 1, pg_temp.limits(8000, 3, null), 'threshold_not_met'),
  ('too few trials', 1, pg_temp.limits(6000, 20, null), 'threshold_not_met'),
  ('over the cost ceiling', 2, pg_temp.limits(6000, 3, 0.01), 'threshold_not_met'),
  ('latency', 1, pg_temp.limits(6000, 3, null, 1), 'threshold_not_met'),
  ('confidence', 1, pg_temp.limits(6000, 3, null, null, 5000), 'confidence_unavailable'),
  ('invalid', 1, '{}'::jsonb, 'invalid_policy');
select is_empty($$select label from evidence_cases
    where internal.factory_model_routing_evidence_reason(pg_temp.live_id(11), (select factory_id from live_scope),
        pg_temp.live_id(690), pg_temp.key(position), pg_temp.scorer()::text, limits)
      is distinct from expected$$,
  'the six-argument evidence reason returns the whole-comparison answer for every case');
select is_empty($$select label from evidence_cases
    where internal.factory_model_routing_evidence_reason(pg_temp.live_id(11), (select factory_id from live_scope),
        pg_temp.live_id(690), pg_temp.key(position), pg_temp.scorer()::text, limits)
      is distinct from internal.factory_model_routing_evidence_reason(pg_temp.live_id(11), (select factory_id from live_scope),
        pg_temp.live_id(690), pg_temp.key(position), pg_temp.scorer()::text, limits, null)$$,
  'the six-argument evidence reason equals an explicit null stage');
select is(internal.factory_model_routing_evidence_reason(pg_temp.live_id(11), (select factory_id from live_scope),
    pg_temp.live_id(690), pg_temp.key(1), pg_temp.scorer()::text, pg_temp.limits(8000, 3, null), 'plan'), null,
  'the same floor passes on plan evidence alone');

create temp table target_cases(label text, configuration jsonb, limits jsonb, expected text);
insert into target_cases values
  ('qualified', pg_temp.configuration(1), pg_temp.limits(6000, 3, null), null),
  ('below the floor', pg_temp.configuration(1), pg_temp.limits(8000, 3, null), 'threshold_not_met'),
  ('wrong runtime', jsonb_set(pg_temp.configuration(1), '{workerRuntime}', '"node"'), pg_temp.limits(6000, 3, null),
    'configuration_unavailable'),
  ('invalid', '{}'::jsonb, pg_temp.limits(6000, 3, null), 'invalid_policy');
select is_empty($$select label from target_cases
    where (select reason from internal.check_factory_model_routing_target(pg_temp.admission(), null::public.sessions,
      configuration, limits)) is distinct from expected$$,
  'the four-argument target check returns the whole-comparison answer for every case');
select is_empty($$select label from target_cases
    where (select row(benchmark_candidate_key, reason) from internal.check_factory_model_routing_target(pg_temp.admission(),
        null::public.sessions, configuration, limits))
      is distinct from (select row(benchmark_candidate_key, reason) from internal.check_factory_model_routing_target(
        pg_temp.admission(), null::public.sessions, configuration, limits, null))$$,
  'the four-argument target check equals an explicit null stage');
select is((select benchmark_candidate_key from internal.check_factory_model_routing_target(pg_temp.admission(),
    null::public.sessions, pg_temp.configuration(1), pg_temp.limits(6000, 3, null))), pg_temp.key(1),
  'the four-argument target check names the qualified candidate');

-- The evidence stage of a routing target -----------------------------------------------------------

select is(internal.factory_routing_evidence_stage_slug(pg_temp.policy(2, pg_temp.stage_rules()), pg_temp.live_id(712)::text),
  'build', 'a version 2 target uses the evidence of its class slug');
select is(internal.factory_routing_evidence_stage_slug(pg_temp.policy(1, pg_temp.stage_rules()), pg_temp.live_id(712)::text),
  null, 'a version 1 target uses the whole comparison');
select is(internal.factory_routing_evidence_stage_slug(pg_temp.policy(2, pg_temp.stage_rules()), null), null,
  'a version 2 target without a class (an unmatched fallback) has no stage');
select is(internal.factory_routing_evidence_stage_slug(jsonb_set(pg_temp.policy(2, pg_temp.stage_rules()),
    '{taskClasses,1,id}', to_jsonb(pg_temp.live_id(711))), pg_temp.live_id(711)::text), null,
  'a version 2 class id held by two classes has no stage');

-- Draft qualification: open work --------------------------------------------------------------------
--
-- A comparison is in progress while it is scheduled and an eligible trial has
-- open work. Under version 2 only open work on the rule's own stage counts.

create function pg_temp.qualify(p_version integer, p_rule integer, p_position integer, p_limits jsonb) returns text
language plpgsql as $$
declare
  definition jsonb;
  rule jsonb;
begin
  rule := pg_temp.rule(p_rule, case p_rule when 721 then 711 else 712 end, p_position, p_limits);
  select revision.definition_json::jsonb || jsonb_build_object('stages', pg_temp.stages(),
      'modelRouting', pg_temp.policy(p_version, jsonb_build_array(rule)))
    into strict definition from public.factory_definition_revisions revision where revision.id = pg_temp.live_id(43);
  perform internal.qualify_factory_routing_draft(scope.workspace_id, scope.factory_id, scope.owner_id,
    pg_temp.live_id(690), pg_temp.key(p_position), suite.id, pg_temp.scorer(), definition, pg_temp.live_id(p_rule))
  from live_scope scope cross join stage_suite suite;
  return 'qualified';
exception when others then return sqlstate || ' ' || sqlerrm;
end;
$$;
-- Reopen every trial of one stage, as if its comparison were still running.
create function pg_temp.reopen_stage(p_slug text) returns void language plpgsql as $$
begin
  alter table public.factory_benchmark_trials disable trigger user;
  update public.factory_benchmark_trials trial set status = 'running', finished_at = null
  where trial.id in (select fact.trial_id from live_scope scope
    cross join lateral internal.factory_benchmark_frontier_trial_facts(scope.workspace_id, scope.factory_id,
      pg_temp.live_id(690), pg_temp.scorer()) fact
    where internal.factory_benchmark_task_revision_stage_slug(scope.workspace_id, scope.factory_id,
      fact.task_revision_id) = p_slug);
  alter table public.factory_benchmark_trials enable trigger user;
  alter table public.factory_benchmark_schedules disable trigger user;
  update public.factory_benchmark_schedules set state = 'active' where experiment_id = pg_temp.live_id(690);
  alter table public.factory_benchmark_schedules enable trigger user;
end;
$$;

select is(pg_temp.qualify(2, 721, 1, pg_temp.limits(8000, 3, 0.011)), 'qualified',
  'a version 2 plan rule qualifies on plan evidence');
select is(pg_temp.qualify(2, 722, 2, pg_temp.limits(6000, 2, null)), 'qualified',
  'a version 2 build rule qualifies on build evidence');
savepoint open_build_work;
select pg_temp.reopen_stage('build');
select is(pg_temp.qualify(2, 721, 1, pg_temp.limits(8000, 3, 0.011)), 'qualified',
  'open build work does not block a version 2 plan draft');
select is(pg_temp.qualify(2, 722, 2, pg_temp.limits(6000, 2, null)), 'PT422 The comparison is still in progress.',
  'open build work blocks a version 2 build draft');
select is(pg_temp.qualify(1, 721, 1, pg_temp.limits(6000, 3, null)), 'PT422 The comparison is still in progress.',
  'open build work blocks a version 1 draft, which reads the whole comparison');
rollback to savepoint open_build_work;
savepoint open_plan_work;
select pg_temp.reopen_stage('plan');
select is(pg_temp.qualify(2, 721, 1, pg_temp.limits(8000, 3, 0.011)), 'PT422 The comparison is still in progress.',
  'open plan work blocks a version 2 plan draft');
select is(pg_temp.qualify(2, 722, 2, pg_temp.limits(6000, 2, null)), 'qualified',
  'open plan work does not block a version 2 build draft');
rollback to savepoint open_plan_work;

-- Frontier cohort ------------------------------------------------------------------------------------
--
-- Five tasks (two plan, one build, two stageless), two candidates, two
-- repetitions: 20 planned trials. A stage's cohort counts only its trials.

create function pg_temp.cohort(p_stage text) returns jsonb language sql as $$
  select internal.factory_benchmark_frontier(scope.workspace_id, scope.factory_id, pg_temp.live_id(690), scope.owner_id,
    pg_temp.scorer(), null, 100, 6000, 2, p_stage)->'cohort' from live_scope scope
$$;
select is(pg_temp.cohort(null) - array['eligibleSlotCount', 'taskRevisionCount', 'repetitions'],
  '{"plannedTrialCount":20,"eligibleTrialCount":20,"excludedTrialCount":0}'::jsonb,
  'without a stage the cohort keeps the frozen comparison counts');
select is(pg_temp.cohort('plan'),
  '{"plannedTrialCount":8,"eligibleTrialCount":8,"excludedTrialCount":0,"eligibleSlotCount":4,"taskRevisionCount":2,"repetitions":2}'::jsonb,
  'the plan cohort counts only the plan trials');
select is(pg_temp.cohort('build') - array['eligibleSlotCount', 'taskRevisionCount', 'repetitions'],
  '{"plannedTrialCount":4,"eligibleTrialCount":4,"excludedTrialCount":0}'::jsonb,
  'the build cohort counts only the build trials');
select is(pg_temp.cohort('ship') - array['eligibleSlotCount', 'taskRevisionCount', 'repetitions'],
  '{"plannedTrialCount":0,"eligibleTrialCount":0,"excludedTrialCount":0}'::jsonb,
  'a stage without trials has an empty cohort');

-- Reviewed activation ---------------------------------------------------------------------------------
--
-- Drafts are saved through the benchmark-backed draft writer and activated by
-- the real publisher. Each draft is the fixture definition with the four
-- stages and a routing policy.

create temp table lifecycle_drafts(label text primary key, id uuid not null, digest text not null);
create function pg_temp.body(p_policy jsonb, p_stages jsonb default pg_temp.stages()) returns text language sql stable as $$
  select (revision.definition_json::jsonb || jsonb_build_object('stages', p_stages, 'modelRouting', p_policy))::text
  from public.factory_definition_revisions revision where revision.id = pg_temp.live_id(43)
$$;
-- Saves p_body as the next draft with the evidence of p_rule's candidate and
-- seeds the capability check and smoke test the publisher requires.
create function pg_temp.save_draft(p_label text, p_head bigint, p_body text, p_rule integer, p_position integer,
  p_request integer) returns uuid language plpgsql as $$
declare saved public.factory_definition_drafts;
begin
  select draft.* into strict saved from live_scope scope cross join stage_suite suite
  cross join lateral public.save_factory_routing_draft(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    p_body, encode(sha256(convert_to(p_body, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb,
    pg_temp.live_id(690), pg_temp.key(p_position), suite.id, pg_temp.scorer(), pg_temp.live_id(p_rule),
    pg_temp.live_id(p_request), repeat(lpad(p_request::text, 4, '0'), 16),
    internal.latest_factory_draft_id(scope.workspace_id, scope.factory_id, p_head)) draft;
  insert into public.sandbox_capability_checks(workspace_id, github_repository_id, agent_provider, agent_model,
    sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status,
    capabilities, factory_definition_digest)
  select capability.workspace_id, capability.github_repository_id, capability.agent_provider, capability.agent_model,
    capability.sandbox_provider, capability.sandbox_id, capability.sandbox_connection_revision,
    capability.sandbox_vercel_team_id, capability.sandbox_vercel_project_id, capability.status,
    capability.capabilities, saved.canonical_digest
  from public.sandbox_capability_checks capability where capability.id = pg_temp.live_id(51);
  insert into public.factory_definition_smoke_tests(workspace_id, factory_id, target_kind, target_id, definition_digest,
    base_activation_number, sandbox_connection_revision, created_by, lease_expires_at, finished_at, status, evidence)
  values (saved.workspace_id, saved.factory_id, 'draft', saved.id, saved.canonical_digest, p_head, pg_temp.live_id(50),
    saved.created_by, clock_timestamp() + interval '5 minutes', clock_timestamp(), 'passed', '{"runtimeProfile":"vercel"}');
  insert into lifecycle_drafts values (p_label, saved.id, saved.canonical_digest);
  return saved.id;
end;
$$;
create function pg_temp.draft(p_label text) returns uuid language sql stable as $$
  select id from lifecycle_drafts where label = p_label
$$;
create function pg_temp.activate_reviewed(p_head bigint, p_label text) returns jsonb language sql as $$
  select public.activate_reviewed_factory_routing(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    pg_temp.draft(p_label), array['vercel'], array['agentCli']) from live_scope scope
$$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.reviewed_targets(p_number bigint) returns text[] language sql stable as $$
  select array_agg(format('%s:%s:%s', target->>'ruleId', target->>'target',
      (select candidate.comparison_position from public.factory_benchmark_experiment_candidates candidate
       where candidate.experiment_id = pg_temp.live_id(690)
         and candidate.definition_revision_id::text = target#>>'{configuration,definitionRevisionId}'))
    order by target->>'ruleId', target->>'target')
  from public.factory_routing_activations review cross join jsonb_array_elements(review.reviewed_targets) target
  where review.workspace_id = pg_temp.live_id(11) and review.activation_number = p_number
$$;

-- Plan routes candidate 1 on plan evidence; build routes candidate 2 on build
-- evidence and falls back to candidate 1.
create function pg_temp.plan_build_rules() returns jsonb language sql as $$
  select jsonb_build_array(pg_temp.rule(721, 711, 1, pg_temp.limits(8000, 3, 0.011)),
    pg_temp.rule(722, 712, 2, pg_temp.limits(6000, 2, null), 1));
$$;
-- Ship has a rule whose target passes on the whole comparison but has no ship
-- evidence.
create function pg_temp.ship_rule() returns jsonb language sql as $$
  select jsonb_build_array(pg_temp.rule(723, 713, 1, pg_temp.limits(6000, 2, null)))
$$;

select pg_temp.save_draft('ship', 0, pg_temp.body(pg_temp.policy(2, pg_temp.plan_build_rules() || pg_temp.ship_rule())),
  721, 1, 1001);
select is(pg_temp.try($$select pg_temp.activate_reviewed(0, 'ship')$$),
  'PT422 A reviewed routing target is unavailable (evidence_unavailable)',
  'version 2 activation checks each target against its own stage''s evidence');
select is((select reason from internal.check_factory_model_routing_target(pg_temp.admission(), null::public.sessions,
    pg_temp.configuration(1), pg_temp.limits(6000, 2, null))), null,
  'the refused ship target would pass on the whole comparison');
select pg_temp.save_draft('unmatched-fallback', 0, pg_temp.body(pg_temp.policy(2, pg_temp.plan_build_rules(),
    jsonb_build_object('kind', 'fallback', 'configuration', pg_temp.configuration(2),
      'constraints', pg_temp.limits(6000, 2, null)))), 721, 1, 1002);
select is(pg_temp.try($$select pg_temp.activate_reviewed(0, 'unmatched-fallback')$$),
  'PT422 A version 2 routing policy must escalate unmatched stages.',
  'version 2 activation refuses an unmatched fallback');
select pg_temp.save_draft('missing-class', 0, pg_temp.body(pg_temp.policy(2, pg_temp.plan_build_rules()
    || jsonb_build_array(pg_temp.rule(724, 719, 1, pg_temp.limits(6000, 2, null))))), 721, 1, 1003);
select is(pg_temp.try($$select pg_temp.activate_reviewed(0, 'missing-class')$$),
  'PT422 A reviewed routing target is unavailable (invalid_policy)',
  'version 2 activation refuses a rule whose class names no stage');
select pg_temp.save_draft('version-3', 0, jsonb_set(pg_temp.body(pg_temp.policy(2, pg_temp.plan_build_rules()))::jsonb,
  '{modelRouting,version}', '3')::text, 722, 2, 1004);
select is(pg_temp.try($$select pg_temp.activate_reviewed(0, 'version-3')$$),
  'PT422 The reviewed draft does not contain a valid routing policy.', 'other versions stay invalid');
select is((select count(*) from public.factory_definition_activations where workspace_id = pg_temp.live_id(11)), 0::bigint,
  'a refused activation publishes nothing');

select pg_temp.save_draft('v2', 0, pg_temp.body(pg_temp.policy(2, pg_temp.plan_build_rules())), 721, 1, 1005);
create temp table v2_activation as select pg_temp.activate_reviewed(0, 'v2') as result;
select is((select (result->>'activationNumber')::bigint from v2_activation), 1::bigint,
  'a version 2 policy whose targets pass on their stages'' evidence activates');
select is(pg_temp.reviewed_targets(1), array[format('%s:primary:1', pg_temp.live_id(721)),
    format('%s:primary:2', pg_temp.live_id(722)), format('%s:rule_fallback:1', pg_temp.live_id(722))],
  'the activation records every reviewed target of the version 2 policy');
-- A version 1 policy with the same plan rule is judged on the whole
-- comparison, where the plan floor fails.
select is(pg_temp.try(format($$select pg_temp.save_draft('v1-plan', 1, %L, 721, 1, 1006)$$,
    pg_temp.body(pg_temp.policy(1, pg_temp.plan_build_rules())))),
  'PT422 The measured pass rate is below the selected quality floor.',
  'the same rules in a version 1 policy read the whole comparison');

-- Admission under the activated version 2 policy routes plan and build.
select pg_temp.admit('activated');
select pg_temp.park('activated');
select is(pg_temp.routed_stages('activated'), array['1:plan:selected', '2:build:selected'],
  'an admission under the activated version 2 policy writes a decision per routed stage');
select is(array[(pg_temp.decision('activated', 901)).execution->>'benchmarkCandidateKey',
    (pg_temp.decision('activated', 902)).execution->>'benchmarkCandidateKey'], array[pg_temp.key(1), pg_temp.key(2)],
  'each routed stage runs its reviewed target');

-- Runs p_sql with one function's body before the stage routing lifecycle
-- change, rolls everything back, and returns 'ok' or the error.
create function pg_temp.with_legacy(p_name text, p_sql text) returns text language plpgsql as $$
declare outcome text;
begin
  begin
    execute (select body from stage_routing_legacy_bodies where name = p_name);
    outcome := pg_temp.try(p_sql);
    raise exception using errcode = 'P7777', message = 'Roll back the previous body.';
  exception when sqlstate 'P7777' then
    null;
  end;
  return outcome;
end;
$$;
-- Runs p_sql, rolls it back, and returns 'ok' or the error.
create function pg_temp.probe(p_sql text) returns text language plpgsql as $$
declare outcome text;
begin
  begin
    outcome := pg_temp.try(p_sql);
    raise exception using errcode = 'P7777', message = 'Roll back the probe.';
  exception when sqlstate 'P7777' then
    null;
  end;
  return outcome;
end;
$$;

select is(pg_temp.with_legacy('public.activate_reviewed_factory_routing', $$select pg_temp.activate_reviewed(1, 'v2-again')$$),
  'PT422 The reviewed draft does not contain a valid routing policy.',
  'the previous activation body refused every version 2 policy')
from (select pg_temp.save_draft('v2-again', 1, pg_temp.body(pg_temp.policy(2, jsonb_build_array(
  pg_temp.rule(721, 711, 1, pg_temp.limits(7000, 3, 0.011)),
  pg_temp.rule(722, 712, 2, pg_temp.limits(6000, 2, null), 1)))), 721, 1, 1007)) saved;

-- Canary designation ---------------------------------------------------------------------------------
--
-- The canary class may name any one stage. Build is the second stage.

create function pg_temp.activate_canary(p_head bigint, p_label text, p_class integer, p_bps integer default 5000)
returns jsonb language sql as $$
  select public.activate_factory_routing_canary(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    pg_temp.draft(p_label), array['vercel'], array['agentCli'], pg_temp.live_id(p_class), p_bps) from live_scope scope
$$;
-- The candidate keeps the reviewed workflow and changes only the build floor;
-- its evidence is the build rule's.
select pg_temp.save_draft('canary', 1, pg_temp.body(pg_temp.policy(2, jsonb_build_array(
  pg_temp.rule(721, 711, 1, pg_temp.limits(8000, 3, 0.011)),
  pg_temp.rule(722, 712, 2, pg_temp.limits(5000, 2, null), 1)))), 722, 2, 1008);
select is(pg_temp.probe($$select pg_temp.activate_canary(1, 'canary', 713)$$),
  'PT422 Select a workflow stage’s task class with exact reviewed benchmark evidence.',
  'a version 2 canary needs the reviewed evidence of its class');
select is(pg_temp.probe($$select pg_temp.activate_canary(1, 'canary', 799)$$),
  'PT422 Select a workflow stage’s task class with exact reviewed benchmark evidence.',
  'a version 2 canary needs a class of the policy');
select is(pg_temp.with_legacy('public.activate_factory_routing_canary', $$select pg_temp.activate_canary(1, 'canary', 712)$$),
  'PT422 Select the workflow’s first task class with exact reviewed benchmark evidence.',
  'the previous designation body allowed only the first stage''s class');
create temp table build_canary as select pg_temp.activate_canary(1, 'canary', 712) as result;
select is((select format('%s:%s:%s', canary.activation_number, canary.task_class_slug, canary.baseline_activation_number)
    from public.factory_routing_canaries canary where canary.workspace_id = pg_temp.live_id(11)), '2:build:1',
  'a version 2 canary can designate the class of a later stage');
select pg_temp.admit('build-canary');
select pg_temp.park('build-canary');
select is((select array_agg(format('%s:%s:%s', stage_slug, canary_eligible, canary_arm is not null) order by stage_position)
    from public.session_factory_stage_routing_decisions where session_id = pg_temp.sid('build-canary')),
  array['plan:f:t', 'build:t:t'],
  'only the build stage of an admitted session is canary-eligible');

-- Rollback --------------------------------------------------------------------------------------------

create function pg_temp.revision_of(p_number bigint) returns public.factory_definition_revisions language sql stable as $$
  select revision.* from public.factory_definition_activations activation
  join public.factory_definition_revisions revision on revision.id = activation.revision_id
  where (activation.workspace_id, activation.activation_number) = (pg_temp.live_id(11), p_number)
$$;
create function pg_temp.seed_revision_smoke(p_revision uuid, p_head bigint) returns void language sql as $$
  insert into public.sandbox_capability_checks(workspace_id, github_repository_id, agent_provider, agent_model,
    sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status,
    capabilities, factory_definition_digest)
  select capability.workspace_id, capability.github_repository_id, capability.agent_provider, capability.agent_model,
    capability.sandbox_provider, capability.sandbox_id, capability.sandbox_connection_revision,
    capability.sandbox_vercel_team_id, capability.sandbox_vercel_project_id, capability.status,
    capability.capabilities, revision.canonical_digest
  from public.sandbox_capability_checks capability cross join public.factory_definition_revisions revision
  where capability.id = pg_temp.live_id(51) and revision.id = p_revision;
  insert into public.factory_definition_smoke_tests(workspace_id, factory_id, target_kind, target_id, definition_digest,
    base_activation_number, sandbox_connection_revision, created_by, lease_expires_at, finished_at, status, evidence)
  select revision.workspace_id, revision.factory_id, 'revision', revision.id, revision.canonical_digest, p_head,
    pg_temp.live_id(50), revision.created_by, clock_timestamp() + interval '5 minutes', clock_timestamp(), 'passed',
    '{"runtimeProfile":"vercel"}'
  from public.factory_definition_revisions revision where revision.id = p_revision;
$$;
create function pg_temp.restore(p_head bigint, p_target bigint) returns public.factory_definition_activations
language sql as $$
  select public.rollback_factory_routing_activation(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    p_target, (pg_temp.revision_of(p_target)).id, array['vercel'], array['agentCli']) from live_scope scope
$$;

select pg_temp.seed_revision_smoke((pg_temp.revision_of(1)).id, 2);
create function pg_temp.activate_revision(p_number bigint, p_revision uuid) returns void language sql as $$
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  select workspace_id, factory_id, p_revision, p_number, owner_id from live_scope;
$$;
select is(pg_temp.with_legacy('public.rollback_factory_routing_activation', $$select pg_temp.restore(2, 1)$$),
  'PT422 The prior reviewed routing target is unavailable (threshold_not_met)',
  'the previous rollback body judged the plan target on the whole comparison');
create temp table restored_v2 as select * from pg_temp.restore(2, 1);
select is((select format('%s:%s', activation_number, revision_id = (pg_temp.revision_of(1)).id) from restored_v2), '3:t',
  'a version 2 reviewed activation can be restored');
select is(pg_temp.reviewed_targets(3), pg_temp.reviewed_targets(1),
  'the restored activation keeps the version 2 reviewed targets, rechecked on stage evidence');

-- A reviewed version 2 activation written directly (as an older writer could
-- have) with targets that have no stage evidence or no stage.
create function pg_temp.direct_review(p_number bigint, p_slot integer, p_policy jsonb) returns void language plpgsql as $$
declare body text;
begin
  body := pg_temp.body(p_policy);
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.live_id(p_slot), workspace_id, factory_id, 1, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), owner_id
  from live_scope;
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  select workspace_id, factory_id, pg_temp.live_id(p_slot), p_number, owner_id from live_scope;
  insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id,
    previous_activation_number, previous_revision_id, draft_id, draft_digest, benchmark_evidence_draft_id,
    reviewed_by_member_id, reviewed_targets)
  select scope.workspace_id, scope.factory_id, p_number, pg_temp.live_id(p_slot), p_number - 1,
    (pg_temp.revision_of(p_number - 1)).id, pg_temp.draft('v2'), encode(sha256(convert_to(body, 'UTF8')), 'hex'),
    pg_temp.draft('v2'), pg_temp.live_id(21),
    (select jsonb_agg(jsonb_build_object('ruleId', target.rule_id, 'target', target.target,
      'configuration', target.configuration)) from internal.factory_routing_policy_targets(p_policy) target)
  from live_scope scope;
end;
$$;
select pg_temp.direct_review(4, 811, pg_temp.policy(2, pg_temp.plan_build_rules() || pg_temp.ship_rule()));
select pg_temp.activate_revision(5, (pg_temp.revision_of(1)).id);
select pg_temp.seed_revision_smoke(pg_temp.live_id(811), 5);
select is(pg_temp.probe($$select pg_temp.restore(5, 4)$$),
  'PT422 The prior reviewed routing target is unavailable (evidence_unavailable)',
  'rollback checks a version 2 target against its own stage''s evidence');
select is(pg_temp.with_legacy('public.rollback_factory_routing_activation', $$select pg_temp.restore(5, 4)$$),
  'PT422 The prior reviewed routing target is unavailable (threshold_not_met)',
  'the previous rollback body judged every target, plan included, on the whole comparison');
select pg_temp.direct_review(6, 812, pg_temp.policy(2, pg_temp.plan_build_rules(), jsonb_build_object('kind', 'fallback',
  'configuration', pg_temp.configuration(1), 'constraints', pg_temp.limits(6000, 2, null))));
select pg_temp.activate_revision(7, pg_temp.live_id(811));
select pg_temp.seed_revision_smoke(pg_temp.live_id(812), 7);
select is(pg_temp.probe($$select pg_temp.restore(7, 6)$$),
  'PT422 The prior reviewed routing target is unavailable (invalid_policy)',
  'rollback refuses a version 2 unmatched fallback, which has no stage');

-- Improvement adoption ------------------------------------------------------------------------------
--
-- The adoption hook is called directly with an adoption of reviewed activation
-- the head into a new activation of the candidate body, then rolled back. The
-- head is a restore of the reviewed version 2 activation 1.
select pg_temp.seed_revision_smoke((pg_temp.revision_of(1)).id, 7);
select is((pg_temp.restore(7, 3)).activation_number, 8::bigint, 'the reviewed version 2 activation is restored again');

create function pg_temp.adopt(p_candidate jsonb, p_edits jsonb default '[]') returns text language plpgsql as $$
declare
  baseline public.factory_definition_revisions := pg_temp.revision_of(8);
  adopted uuid := gen_random_uuid();
  adoption internal.factory_improvement_adoptions;
  next_number bigint;
begin
  select max(activation_number) + 1 into next_number from public.factory_definition_activations
  where workspace_id = pg_temp.live_id(11);
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  values (adopted, baseline.workspace_id, baseline.factory_id, 1, p_candidate::text,
    encode(sha256(convert_to(p_candidate::text, 'UTF8')), 'hex'), baseline.created_by);
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  values (baseline.workspace_id, baseline.factory_id, adopted, next_number, baseline.created_by);
  adoption := jsonb_populate_record(null::internal.factory_improvement_adoptions, jsonb_build_object(
    'id', gen_random_uuid(), 'workspace_id', baseline.workspace_id, 'factory_id', baseline.factory_id,
    'actor_member_id', pg_temp.live_id(21), 'baseline_activation_number', 8, 'baseline_revision_id', baseline.id,
    'baseline_digest', baseline.canonical_digest, 'activation_number', next_number, 'adopted_revision_id', adopted,
    'adopted_digest', encode(sha256(convert_to(p_candidate::text, 'UTF8')), 'hex')));
  perform internal.record_factory_improvement_routing(adoption, pg_temp.live_id(1),
    baseline.definition_json::jsonb, p_candidate, p_edits);
  return 'ok';
end;
$$;
create function pg_temp.baseline_body() returns jsonb language sql stable as $$
  select (pg_temp.revision_of(1)).definition_json::jsonb
$$;
select is(pg_temp.probe($$select pg_temp.adopt(jsonb_set(pg_temp.baseline_body(), '{operatingRulesMd}', '"Adopted rules"'))$$),
  'ok', 'an adoption of a version 2 policy rechecks its targets on stage evidence');
select is(pg_temp.with_legacy('internal.record_factory_improvement_routing',
    $$select pg_temp.adopt(jsonb_set(pg_temp.baseline_body(), '{operatingRulesMd}', '"Adopted rules"'))$$),
  'PT422 The reviewed routing target is unavailable (threshold_not_met)',
  'the previous adoption body judged the plan target on the whole comparison');
select is(pg_temp.probe($$select pg_temp.adopt(jsonb_set(pg_temp.baseline_body(), '{modelRouting,version}', '1'))$$),
  'PT422 Adoption must preserve the reviewed routing policy scope.', 'an adoption cannot change the policy version');
select is(pg_temp.probe($$select pg_temp.adopt(jsonb_set(pg_temp.baseline_body(), '{modelRouting,taskClasses,1,slug}', '"ship"'))$$),
  'PT422 Adoption must preserve the reviewed routing policy scope.',
  'a version 2 adoption cannot move a rule to another stage by renaming its class slug');
select is(pg_temp.probe($$select pg_temp.adopt(jsonb_set(pg_temp.baseline_body(), '{modelRouting,taskClasses,1,name}', '"Building"'))$$),
  'ok', 'a version 2 adoption can rename a class');

-- Improvement target checks use the stage of each changed target's class.
create function pg_temp.assert_targets_sql(p_candidate jsonb) returns text language sql stable as $$
  select format('select internal.assert_factory_improvement_routing_targets(%L, %L, %L::jsonb, %L::jsonb)',
    scope.workspace_id, scope.factory_id, p_candidate,
    jsonb_build_array(jsonb_build_object('kind', 'routing_target', 'ruleId', pg_temp.live_id(721))))
  from live_scope scope
$$;
create function pg_temp.assert_targets(p_candidate jsonb) returns text language sql as $$
  select pg_temp.try(pg_temp.assert_targets_sql(p_candidate))
$$;
select is(pg_temp.assert_targets(pg_temp.baseline_body()), 'ok',
  'a version 2 improvement target passes on its stage''s evidence');
select is(pg_temp.with_legacy('internal.assert_factory_improvement_routing_targets',
    pg_temp.assert_targets_sql(pg_temp.baseline_body())),
  'PT422 Routing target must preserve execution scope and meet current evidence constraints.',
  'the previous target check judged the plan target on the whole comparison');
select is(pg_temp.assert_targets(jsonb_set(pg_temp.baseline_body(), '{modelRouting,taskClasses,0,id}',
    to_jsonb(pg_temp.live_id(719)))),
  'PT422 Routing target must preserve execution scope and meet current evidence constraints.',
  'a version 2 improvement target whose class names no stage fails');


-- Stage ids --------------------------------------------------------------------------------------------
--
-- A pinned definition can spell a stage id in any form uuid input accepts.
-- The decision writer and its validation compare stage ids as uuids.

-- The fixture ids are all digits, so the spelling braces them and drops the
-- hyphens; uuid input reads it as the same id.
create function pg_temp.spelled_id(p_id uuid) returns text language sql immutable as $$
  select '{' || replace(p_id::text, '-', '') || '}'
$$;
create function pg_temp.spelled_stages() returns jsonb language sql stable as $$
  select jsonb_agg(stage.value || jsonb_build_object('id', pg_temp.spelled_id((stage.value->>'id')::uuid))
    order by stage.position)
  from jsonb_array_elements(pg_temp.stages()) with ordinality stage(value, position)
$$;
select pg_temp.pin(813, pg_temp.policy(2, pg_temp.plan_build_rules()), pg_temp.spelled_stages());
select pg_temp.review(9, 813);
select is((select definition_json::jsonb#>>'{stages,0,id}' from public.factory_definition_revisions
    where id = pg_temp.live_id(813)), pg_temp.spelled_id(pg_temp.live_id(901)), 'the pinned definition spells stage ids in another uuid form');
select pg_temp.admit('spelled-ids');
select pg_temp.park('spelled-ids');
select is(pg_temp.routed_stages('spelled-ids'), array['1:plan:selected', '2:build:selected'],
  'a stage id in another uuid form still gets its stage routing decision');
select is((pg_temp.decision('spelled-ids', 902)).execution->>'benchmarkCandidateKey', pg_temp.key(2),
  'the decision of a stage id in another uuid form runs its reviewed target');

-- Execution identity ------------------------------------------------------------------------------------

-- Decisions are immutable; the check is read with triggers off (replica role).
create function pg_temp.rekey(p_key text) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.session_factory_stage_routing_decisions set execution = jsonb_set(execution, '{benchmarkCandidateKey}',
    to_jsonb(p_key)), decision = jsonb_set(decision, '{benchmarkCandidateKey}', to_jsonb(p_key)) where (session_id, stage_id) = (pg_temp.sid('activated'), pg_temp.live_id(902));
  set local session_replication_role = origin;
end;
$$;
select is(pg_temp.probe($$select pg_temp.rekey(E'\t')$$),
  '23514 new row for relation "session_factory_stage_routing_decisions" violates check constraint "session_stage_routing_execution_identity"',
  'a routed execution needs a benchmark candidate key with visible text');
select is(pg_temp.probe($$select pg_temp.rekey(E'\tkey')$$), 'ok',
  'a benchmark candidate key with visible text passes the identity check');

select * from finish();
rollback;
