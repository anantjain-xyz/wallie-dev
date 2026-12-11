-- invariant-oracle: allow NoStrandedInProgress -- cancels routed jobs and runs by direct writes between cases
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql
\ir fixtures/stage_routing.psql

-- A routing draft retains one benchmark receipt per rule. The user flow:
-- "Draft routing change" for plan, then for build, on the same version 2
-- policy; activate; inspect each stage's run; canary either rule.
-- Evidence (fixtures/stage_routing.psql): plan passes for candidates 1 and 2,
-- build passes; rule 721 routes plan (class 711), rule 722 routes build (712).

create function pg_temp.scorer() returns uuid language sql stable as $$ select id from frontier_scorer $$;
create temp table receipt_drafts(label text primary key, id uuid not null);
create function pg_temp.draft(p_label text) returns uuid language sql stable as $$
  select id from receipt_drafts where label = p_label
$$;
create function pg_temp.body(p_policy jsonb) returns text language sql stable as $$
  select (revision.definition_json::jsonb || jsonb_build_object('stages', pg_temp.stages(), 'modelRouting', p_policy))::text
  from public.factory_definition_revisions revision where revision.id = pg_temp.live_id(43)
$$;
create function pg_temp.plan_build(p_build_floor integer default 6000, p_version integer default 2) returns jsonb
language sql as $$
  select pg_temp.policy(p_version, jsonb_build_array(
    pg_temp.rule(721, 711, 1, case when p_version = 2 then pg_temp.limits(8000, 3, 0.011) else pg_temp.limits(6000, 3, null) end),
    pg_temp.rule(722, 712, 2, case when p_version = 2 then pg_temp.limits(p_build_floor, 2, null)
      else pg_temp.limits(p_build_floor, 3, 0.25) end, 1)))
$$;
-- A "Draft routing change" for p_rule with p_position's candidate, plus the
-- capability check and smoke test the publisher requires.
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
  insert into receipt_drafts values (p_label, saved.id);
  return saved.id;
end;
$$;
-- A manual editor save of the latest draft with one value changed.
create function pg_temp.edit(p_label text, p_from text, p_head bigint, p_path text[], p_value jsonb) returns uuid
language sql as $$
  insert into receipt_drafts
  select p_label, (public.save_settings_factory_definition_draft(source.workspace_id, source.factory_id, source.created_by,
    p_head, edited.body, encode(sha256(convert_to(edited.body, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb,
    internal.latest_factory_draft_id(source.workspace_id, source.factory_id, p_head))).id
  from public.factory_definition_drafts source
  cross join lateral (select jsonb_set(source.definition_json::jsonb, p_path, p_value)::text as body) edited
  where source.id = pg_temp.draft(p_from)
  returning id
$$;
-- The receipts a draft retains, as rule:origin, where origin is the label of
-- the draft whose request wrote the receipt.
create function pg_temp.receipts(p_label text) returns text[] language sql stable as $$
  select coalesce(array_agg(format('%s:%s', case receipt.rule_id when pg_temp.live_id(721) then 'plan'
      when pg_temp.live_id(722) then 'build' end,
      (select label from receipt_drafts where id = coalesce(receipt.carried_from_draft_id, receipt.draft_id)))
    order by receipt.rule_id), '{}')
  from live_scope scope join public.factory_routing_draft_evidence receipt
    on (receipt.workspace_id, receipt.factory_id, receipt.draft_id) = (scope.workspace_id, scope.factory_id,
      internal.factory_routing_draft_receipt_holder(scope.workspace_id, scope.factory_id, pg_temp.draft(p_label)))
$$;
create function pg_temp.link(p_label text) returns text language sql stable as $$
  select (select label from receipt_drafts where id = draft.routing_evidence_source_draft_id)
  from public.factory_definition_drafts draft where draft.id = pg_temp.draft(p_label)
$$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then return sqlstate || ' ' || sqlerrm;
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

-- Two receipts on one draft ---------------------------------------------------------------------------

select pg_temp.save_draft('plan', 0, pg_temp.body(pg_temp.plan_build()), 721, 1, 2001);
select is(pg_temp.receipts('plan'), array['plan:plan'], 'the plan request writes the plan receipt');
select pg_temp.save_draft('build', 0, pg_temp.body(pg_temp.plan_build()), 722, 2, 2002);
select is(pg_temp.receipts('build'), array['plan:plan', 'build:build'],
  'the build request keeps the unchanged plan rule''s receipt beside its own');
select is((select count(*) from public.factory_routing_draft_evidence where draft_id = pg_temp.draft('build')), 2::bigint,
  'the derived draft stores both receipts itself');
select is((select draft.id from live_scope scope cross join stage_suite suite
    cross join lateral public.save_factory_routing_draft(scope.workspace_id, scope.factory_id, scope.owner_id, 0,
      pg_temp.body(pg_temp.plan_build()), encode(sha256(convert_to(pg_temp.body(pg_temp.plan_build()), 'UTF8')), 'hex'),
      '{"newStageIds":[]}'::jsonb, pg_temp.live_id(690), pg_temp.key(1), suite.id, pg_temp.scorer(), pg_temp.live_id(721),
      pg_temp.live_id(2001), repeat('2001', 16), null) draft), pg_temp.draft('plan'),
  'replaying the plan request returns its own draft, not the draft its receipt was carried to');
select throws_ok($$insert into public.factory_routing_draft_evidence(workspace_id, factory_id, draft_id, request_id,
    request_digest, created_by, experiment_id, candidate_key, evidence)
  select workspace_id, factory_id, draft_id, gen_random_uuid(), request_digest, created_by, experiment_id, candidate_key, evidence
  from public.factory_routing_draft_evidence where draft_id = pg_temp.draft('build') and carried_from_draft_id is null$$,
  '23505', null, 'a draft keeps at most one receipt per rule');

-- Activation and Run Inspector read every rule's receipt ------------------------------------------------

select is(pg_temp.probe(format($$select public.activate_reviewed_factory_routing(%L, %L, %L, 0, %L, array['vercel'],
    array['agentCli']) from live_scope$$, pg_temp.live_id(11), (select factory_id from live_scope), pg_temp.live_id(1),
    pg_temp.draft('build'))), 'ok', 'a draft with both receipts activates');
-- Reopen every plan trial, as if the plan comparison were still running. Only
-- the plan receipt then fails qualification.
savepoint stale_plan_receipt;
alter table public.factory_benchmark_trials disable trigger user;
update public.factory_benchmark_trials trial set status = 'running', finished_at = null
where trial.id in (select fact.trial_id from live_scope scope
  cross join lateral internal.factory_benchmark_frontier_trial_facts(scope.workspace_id, scope.factory_id,
    pg_temp.live_id(690), pg_temp.scorer()) fact
  where internal.factory_benchmark_task_revision_stage_slug(scope.workspace_id, scope.factory_id,
    fact.task_revision_id) = 'plan');
alter table public.factory_benchmark_trials enable trigger user;
alter table public.factory_benchmark_schedules disable trigger user;
update public.factory_benchmark_schedules set state = 'active' where experiment_id = pg_temp.live_id(690);
alter table public.factory_benchmark_schedules enable trigger user;
select is(pg_temp.try($$select public.activate_reviewed_factory_routing(scope.workspace_id, scope.factory_id,
    scope.owner_id, 0, pg_temp.draft('build'), array['vercel'], array['agentCli']) from live_scope scope$$),
  'PT422 The comparison is still in progress.',
  'activation requalifies the carried plan receipt, not only the latest one');
rollback to savepoint stale_plan_receipt;
create temp table reviewed as
select public.activate_reviewed_factory_routing(scope.workspace_id, scope.factory_id, scope.owner_id, 0,
  pg_temp.draft('build'), array['vercel'], array['agentCli']) as result from live_scope scope;
select is((select benchmark_evidence_draft_id from public.factory_routing_activations
    where workspace_id = pg_temp.live_id(11) and activation_number = 1), pg_temp.draft('build'),
  'the activation names the draft holding both receipts');

create function pg_temp.attempt(p_session uuid, p_stage integer) returns uuid language plpgsql as $$
declare queued record; started uuid; owner public.sessions; routing jsonb;
begin
  update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
  where session_id = p_session and status = 'queued';
  update public.agent_jobs set status = 'canceled' where session_id = p_session and status = 'queued';
  update public.sessions set current_stage_id = pg_temp.live_id(p_stage) where id = p_session;
  select * into strict owner from public.sessions where id = p_session;
  select * into strict queued from public.enqueue_session_job_with_run(owner.id, owner.workspace_id,
    owner.current_stage_id, pg_temp.live_id(21), 'manual_run', 'codex', 'ignored-by-pinned-definition', 'code');
  routing := internal.effective_factory_routing_execution(owner.workspace_id, owner.factory_id, owner.id, owner.current_stage_id);
  update public.agent_jobs set status = 'running', attempt_count = 1,
    claimed_worker_runtime = coalesce(routing#>>'{configuration,workerRuntime}', 'workerd'),
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
  where id = queued.job_id;
  started := public.start_session_job_attempt(queued.job_id, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', 'gpt-4.1-2025-04-14', 'code', 'wallie/rule-receipts-' || queued.job_id::text);
  perform public.pin_session_job_git_input(queued.job_id, 1, started, pg_temp.live_id(42), 'main', repeat('a', 40));
  update public.agent_runs set sandbox_provider = 'vercel', sandbox_connection_revision = pg_temp.live_id(50),
    sandbox_vercel_team_id = 'team_live', sandbox_vercel_project_id = 'prj_live', sandbox_id = 'sbx_rule_receipts'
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
select pg_temp.admit('reviewed');
create temp table inspected as
select stage, pg_temp.attempt(pg_temp.sid('reviewed'), stage) as run_id from unnest(array[901, 902]) stage;
grant select on inspected to authenticated;
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '62300000-0000-4000-9000-000000000001';
select is((select array_agg(format('%s:%s:%s', receipt#>>'{stage,slug}',
      receipt#>>'{benchmarkEvidence,ruleId}' = receipt#>>'{decision,ruleId}', receipt#>>'{benchmarkEvidence,evidenceStageSlug}')
      order by stage)
    from inspected cross join lateral (select public.get_run_routing_decision(pg_temp.live_id(11), run_id, 1) receipt) run),
  array['plan:t:plan', 'build:t:build'],
  'Run Inspector shows the retained receipt of each stage''s own rule');
reset role;
set local request.jwt.claim.role = 'service_role';

-- Canary on either rule -----------------------------------------------------------------------------------

select pg_temp.save_draft('canary', 1, pg_temp.body(pg_temp.plan_build(5000)), 722, 2, 2003);
select is(pg_temp.receipts('canary'), array['plan:plan', 'build:canary'],
  'a routing request on the published draft carries its plan receipt');
create function pg_temp.activate_canary(p_class integer, p_bps integer default 5000) returns jsonb language sql as $$
  select public.activate_factory_routing_canary(scope.workspace_id, scope.factory_id, scope.owner_id, 1,
    pg_temp.draft('canary'), array['vercel'], array['agentCli'], pg_temp.live_id(p_class), p_bps) from live_scope scope
$$;
select is(array[pg_temp.probe('select pg_temp.activate_canary(711)'), pg_temp.probe('select pg_temp.activate_canary(712)')],
  array['ok', 'ok'], 'either rule''s class can be canaried');
select pg_temp.activate_canary(711, 9999);
select pg_temp.admit('plan-canary');
select pg_temp.park('plan-canary');
select is((select format('%s/%s', report#>>'{candidate,assignedSessions}', report#>>'{candidate,fallbackSessions}')
    from live_scope scope cross join lateral internal.build_factory_routing_canary_report(scope.workspace_id,
      scope.factory_id, null, null, null) report),
  '1/0', 'the canary report compares the candidate with the plan rule''s receipt');

-- Carry-forward and changed rules -------------------------------------------------------------------------
--
-- Editor saves after activation 2 derive from its source draft ("canary").

select pg_temp.edit('renamed', 'canary', 2, '{modelRouting,taskClasses,1,name}', '"Build output"');
select is(array[pg_temp.link('renamed')] || pg_temp.receipts('renamed'), array['canary', 'plan:plan', 'build:canary'],
  'a save that keeps every rule links to every receipt, as before');
select pg_temp.edit('changed-build', 'renamed', 2, '{modelRouting,rules,1,constraints,minResolvedTrials}', '3');
select is(array[coalesce(pg_temp.link('changed-build'), 'none')] || pg_temp.receipts('changed-build'),
  array['none', 'plan:plan'], 'changing the build rule drops only the build receipt');
select pg_temp.edit('changed-fallback', 'changed-build', 2, '{modelRouting,rules,0,onUnavailable}',
  jsonb_build_object('kind', 'fallback', 'configuration', pg_temp.configuration(2)));
select is(pg_temp.receipts('changed-fallback'), array['plan:plan'],
  'the response to an unavailable primary can change without dropping the receipt, as before');
select pg_temp.edit('changed-class', 'changed-fallback', 2, '{modelRouting,taskClasses,0,slug}', '"ship"');
select is(pg_temp.receipts('changed-class'), '{}'::text[], 'changing the rule''s class slug drops its receipt');

-- Existing receipts and version 1 -------------------------------------------------------------------------

select ok((select bool_and(rule_id::text = evidence->>'ruleId') from public.factory_routing_draft_evidence),
  'every receipt belongs to the rule its evidence names');
select throws_ok($$insert into public.factory_routing_draft_evidence(workspace_id, factory_id, draft_id, rule_id,
    request_id, request_digest, created_by, experiment_id, candidate_key, evidence)
  select workspace_id, factory_id, draft_id, gen_random_uuid(), gen_random_uuid(), request_digest, created_by,
    experiment_id, candidate_key, evidence from public.factory_routing_draft_evidence limit 1$$,
  '428C9', null, 'a receipt''s rule cannot be set apart from its evidence');
-- A draft written before this change: its own receipt and a link to an earlier
-- one. Its own receipt wins, as it did.
savepoint legacy_shape;
set local session_replication_role = replica;
insert into public.factory_definition_drafts(id, workspace_id, factory_id, base_activation_number, schema_version,
  definition_json, canonical_digest, created_by, settings_metadata, routing_evidence_source_draft_id)
select pg_temp.live_id(2990), workspace_id, factory_id, base_activation_number, schema_version, definition_json,
  canonical_digest, created_by, settings_metadata, pg_temp.draft('plan')
from public.factory_definition_drafts where id = pg_temp.draft('canary');
insert into public.factory_routing_draft_evidence(workspace_id, factory_id, draft_id, request_id, request_digest,
  created_by, experiment_id, candidate_key, evidence)
select workspace_id, factory_id, pg_temp.live_id(2990), pg_temp.live_id(2991), request_digest, created_by,
  experiment_id, candidate_key, evidence
from public.factory_routing_draft_evidence where draft_id = pg_temp.draft('canary') and carried_from_draft_id is null;
set local session_replication_role = origin;
insert into receipt_drafts values ('legacy', pg_temp.live_id(2990));
select is(pg_temp.receipts('legacy'), array['build:legacy'], 'a legacy draft reads its own receipt over its link');
rollback to savepoint legacy_shape;

-- Version 1 with several classes keeps a receipt per rule too.
select pg_temp.edit('v1-start', 'changed-class', 2, '{modelRouting}', pg_temp.plan_build(6000, 1));
select pg_temp.save_draft('v1-plan', 2, pg_temp.body(pg_temp.plan_build(6000, 1)), 721, 1, 2004);
select pg_temp.save_draft('v1-build', 2, pg_temp.body(pg_temp.plan_build(6000, 1)), 722, 2, 2005);
select is(pg_temp.receipts('v1-build'), array['plan:v1-plan', 'build:v1-build'],
  'a version 1 policy with two classes keeps both rules'' receipts');
select pg_temp.save_draft('v1-plan-again', 2, pg_temp.body(pg_temp.plan_build(6000, 1)), 721, 1, 2006);
select is(array[pg_temp.link('v1-plan-again')] || pg_temp.receipts('v1-plan-again'),
  array['v1-build', 'plan:v1-plan-again', 'build:v1-build'],
  'redrafting one rule replaces only its receipt and records the link as before');

select * from finish();
rollback;
