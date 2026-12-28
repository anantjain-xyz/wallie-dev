-- invariant-oracle: allow NoStrandedInProgress -- cancels fixture jobs by a direct write before inspecting their history
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\set stage_routing_namespace 59100000
\ir fixtures/stage_routing_session.psql

-- Fixture --------------------------------------------------------------------------
--
-- The routed pin, the admission scopes, stage decisions, overrides, runs and
-- attempt manifests are fixture rows written as the table owner.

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
-- foreign-key checks bypassed.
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
create function pg_temp.report(p_to timestamptz default null) returns jsonb language sql stable as $$
  select internal.build_factory_routing_canary_report(pg_temp.rid(10), pg_temp.factory(), pg_temp.rid(700),
    clock_timestamp() - interval '1 hour', p_to)
$$;
-- What the report says about the enrolled sessions, without the counters that are zero or null.
create function pg_temp.report_summary(p_report jsonb) returns jsonb language sql immutable as $$
  select p_report - array['window', 'canary'] || (select jsonb_object_agg(arm, (select jsonb_object_agg(key, value)
      from jsonb_each(p_report->arm) where value not in ('0', 'null'))) from unnest(array['baseline', 'candidate']) arm)
$$;

-- What the cohort recorder derives for a run, rolled back afterwards.
-- Members reference validation evidence the fixture does not hold, so
-- recording bypasses foreign-key checks.
create function pg_temp.cohort_snapshot(p_label text, p_attempt integer) returns jsonb
language plpgsql as $$
declare result jsonb;
begin
  begin
    set local session_replication_role = replica;
    perform internal.record_factory_failure_cohort_member(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label),
      pg_temp.run(p_label, p_attempt), p_attempt, 'validation', 'snapshot', '2026-12-01T00:00:00Z',
      repeat('d', 40), null, null, null, 'snapshot-key', repeat('e', 40));
    select jsonb_build_object('taskClass', cohort.task_class_slug, 'unclassifiedScope', cohort.unclassified_scope_id,
      'definition', jsonb_build_array(member.definition_revision_id, member.definition_digest),
      'execution', jsonb_build_array(member.execution_revision_id, member.execution_digest))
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
create function pg_temp.grant_for(p_labels text[], p_attempts integer[]) returns jsonb
language sql stable as $$
  select internal.factory_improvement_edit_grant(pg_temp.diagnosis(cohort_id), members)
  from (
    select min(member.cohort_id::text)::uuid as cohort_id, array_agg(member.id) as members
    from unnest(p_labels, p_attempts) cited(label, attempt)
    join internal.factory_failure_cohort_members member on member.run_id = pg_temp.run(cited.label, cited.attempt)
  ) cited
$$;

-- Session scope, before and after stage decisions exist ---------------------------------

select pg_temp.add_manifests('session');
set local request.jwt.claim.role = 'authenticated';

-- Every run of a session-scoped session carries the decision, override and task class of its session.
create function pg_temp.revision_pin(p_slot integer) returns jsonb language sql stable as $$
  select jsonb_build_array(id, canonical_digest) from public.factory_definition_revisions where id = pg_temp.rid(p_slot)
$$;
create function pg_temp.assert_session_scope(p_phase text) returns setof text language plpgsql as $$
declare fixture record; routed boolean; report jsonb; arm jsonb;
begin
  for fixture in select run.label, run.attempt from fixture_runs run join fixture_sessions s using (label)
    where s.scope = 'session' order by 1, 2 loop
    routed := fixture.label in ('routed', 'routed-plain');
    return next is(pg_temp.inspect(fixture.label, fixture.attempt), case when fixture.label <> 'plain' then
      jsonb_build_object('factoryId', pg_temp.factory(), 'canManageFactory', true, 'benchmarkEvidence', null,
        'decision', case when routed then pg_temp.decision(pg_temp.execution('gpt-5.5-routed', 'routed-key'), 901, 911)
          else pg_temp.shadow() end,
        'taskClassName', case when routed then 'Plan work' end,
        'override', (select jsonb_build_object('actorMemberId', pg_temp.rid(11), 'reason', 'Session override',
            'target', 'primary', 'createdAt', saved.created_at,
            'configuration', pg_temp.execution('gpt-5.5-override', 'override-key')->'configuration',
            'benchmarkCandidateKey', pg_temp.execution('gpt-5.5-override', 'override-key')->'benchmarkCandidateKey')
          from public.session_factory_routing_overrides saved
          where fixture.label = 'routed' and saved.session_id = pg_temp.sid('routed'))) end,
      format('%s: the Run Inspector shows the session routing of %s attempt %s', p_phase, fixture.label, fixture.attempt));
    return next is(pg_temp.cohort_snapshot(fixture.label, fixture.attempt), jsonb_build_object(
        'taskClass', case when routed then 'plan' end,
        'unclassifiedScope', case when not routed then pg_temp.rid(21) end, 'definition', pg_temp.revision_pin(602),
        'execution', pg_temp.revision_pin(case fixture.label when 'plain' then 602 else 601 end)),
      format('%s: cohort attribution of %s attempt %s follows its session', p_phase, fixture.label, fixture.attempt));
  end loop;
  -- One session in each arm. Its runs on every stage count, and none ran the pinned execution.
  arm := '{"assignedSessions":1,"startedSessions":1,"startedAttempts":3,"failedAttempts":3,"fallbackSessions":1,
    "exposureMismatchSessions":1,"unavailableScoreSessions":1,"unavailableCostAttempts":3}';
  report := pg_temp.report_summary(pg_temp.report((select at from fixture_boundary)));
  return next is(report, jsonb_build_object('status', 'inconclusive', 'outsideClassSessions', 0,
      'reasons', '["insufficient_enrollment","insufficient_quality","insufficient_spend","insufficient_latency",
        "incomplete_usage","exposure_deviations"]'::jsonb,
      'baseline', arm, 'candidate', arm || '{"overriddenSessions":1}'),
    format('%s: the canary report counts every run of its session-scoped members', p_phase));
end;
$$;
select * from pg_temp.assert_session_scope('before stage decisions');
select is(pg_temp.report()->'canary', jsonb_build_object('id', pg_temp.rid(700), 'activationNumber', 1,
    'baselineActivationNumber', 0, 'candidateRevisionId', pg_temp.rid(601), 'baselineRevisionId', pg_temp.rid(600),
    'taskClassId', pg_temp.rid(901), 'taskClassSlug', 'plan', 'candidateBps', 5000, 'minimumSupport', 5,
    'createdAt', (select created_at from public.factory_routing_canaries where id = pg_temp.rid(700)),
    'scorerRevisionId', null), 'the canary report names its designation, both revisions and its support limit');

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
-- Failure cohorts and improvement grants ---------------------------------------------------------

select * from pg_temp.assert_session_scope('after stage decisions');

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
create function pg_temp.session_grant(p_label text, p_stages integer[], p_rules integer[]) returns jsonb
language sql stable as $$
  select jsonb_build_object('stageIds', (select jsonb_agg(pg_temp.rid(slot)) from unnest(p_stages) slot),
    'agentIds', jsonb_build_array((pg_temp.cohort(p_label, 11)).agent_id), 'skillRevisionIds', '[]'::jsonb,
    'scorerRevisionIds', '[]'::jsonb,
    'routingRuleIds', coalesce((select jsonb_agg(pg_temp.rid(slot)) from unnest(p_rules) slot), '[]'))
$$;
select is(pg_temp.grant_for(array_fill(label, array[cardinality(attempts)]), attempts),
  pg_temp.session_grant(label, stages, rules), title)
from (values
  ('routed', array[11], array[21], '{}'::integer[], 'a session override with another configuration withholds the session rule'),
  ('routed', array[12], array[22], '{}', 'the session override withholds the rule on every stage'),
  ('routed-plain', array[11], array[21], array[911], 'a session-scoped routed member grants the session rule'),
  ('routed-plain', array[12], array[22], array[911], 'the session rule is granted from any stage'),
  ('routed-plain', array[11, 12], array[21, 22], array[911], 'members on two stages grant both stages and the rule once'),
  ('routed-baseline', array[11], array[21], '{}', 'a session-scoped canary baseline grants no routing rule'),
  ('plain', array[11], array[21], '{}', 'an unrouted session grants no routing rule')
) cited(label, attempts, stages, rules, title);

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
select * from pg_temp.assert_session_scope('after a stage has its own runtime');

select * from finish();
rollback;
