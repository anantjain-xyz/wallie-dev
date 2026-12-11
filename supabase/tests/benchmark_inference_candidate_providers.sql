begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Every benchmark pin site selects the inference provider of the candidate it
-- pins, from the candidate's canonical model key. With only `openai`
-- registered each lookup returns what the qualified runner returned. A second
-- provider, visible only inside this transaction, runs its candidates on its
-- own runner and connection, and never borrows another provider's key.
create function pg_temp.bcp_id(slot integer) returns uuid language sql immutable as $$
  select ('73900000-0000-4000-9000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values (pg_temp.bcp_id(1), 'benchmark-candidate-providers@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.bcp_id(11), 'benchmark-candidate-providers', 'Benchmark candidate providers test');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.bcp_id(21), pg_temp.bcp_id(11), pg_temp.bcp_id(1), 'human', 'owner');

create temp table bcp_scope as
select workspace_id, id as factory_id, pg_temp.bcp_id(1) as owner_id
from public.factories where workspace_id = pg_temp.bcp_id(11) and is_default;

insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.bcp_id(40), workspace_id, factory_id, 'Connection provider pipeline' from bcp_scope;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, prompt_template_md)
values (pg_temp.bcp_id(41), pg_temp.bcp_id(11), pg_temp.bcp_id(40), 1, 'review', 'Review', 'Review the task.');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.bcp_id(35), pg_temp.bcp_id(11), 73900001, 'https://example.test/install', 7390,
  'Organization', 'Connection provider fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name,
  private, html_url, default_branch)
select pg_temp.bcp_id(42), workspace_id, factory_id, pg_temp.bcp_id(35), 73900002,
  'connection-provider-fixture', 'fixture/connection-provider', true, 'https://example.test/connection-provider', 'main'
from bcp_scope;
with definition as (
  select scope.*, jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.bcp_id(40), 'repositoryId', pg_temp.bcp_id(42),
    'sandboxProvider', 'vercel', 'agent', jsonb_build_object(
      'provider','codex','model','gpt-4.1-2025-04-14','concurrencyLimit',2),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.bcp_id(41), 'slug','review'))
  )::text as body from bcp_scope scope
)
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select pg_temp.bcp_id(43), workspace_id, factory_id, 1, body,
  encode(sha256(convert_to(body, 'UTF8')), 'hex'), owner_id from definition;

-- The source session finished its run and was approved.
insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id,
  factory_definition_provenance, factory_definition_revision_id, phase_status)
select pg_temp.bcp_id(44), workspace_id, factory_id, 1, 'Synthetic replay source', pg_temp.bcp_id(40),
  pg_temp.bcp_id(41), 'pinned', pg_temp.bcp_id(43), 'approved' from bcp_scope;
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type, status, attempt_count, finished_at)
values (pg_temp.bcp_id(45), pg_temp.bcp_id(11), pg_temp.bcp_id(44), pg_temp.bcp_id(41),
  'review', 'manual_run', 'success', 1, clock_timestamp());
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, run_type,
  model_provider, model_name, status, attempt_count, finished_at)
values (pg_temp.bcp_id(46), pg_temp.bcp_id(11), pg_temp.bcp_id(44), pg_temp.bcp_id(45), pg_temp.bcp_id(41),
  'review', 'project', 'codex', 'gpt-4.1-2025-04-14', 'success', 1, clock_timestamp());
create temp table bcp_task as
select revision.* from bcp_scope scope
cross join lateral public.create_factory_benchmark_task(scope.workspace_id, scope.factory_id, scope.owner_id,
  pg_temp.bcp_id(46), 'Synthetic connection provider replay', 'Keep the frozen acceptance criteria.', '{}', 'eligible') revision;
insert into public.factory_benchmark_task_inputs(task_id, workspace_id, factory_id, source_run_id, source_session_id,
  source_job_id, source_attempt_count, definition_revision_id, repository_id, checkout_sha)
select task_id, workspace_id, factory_id, pg_temp.bcp_id(46), pg_temp.bcp_id(44), pg_temp.bcp_id(45), 1,
  pg_temp.bcp_id(43), pg_temp.bcp_id(42), repeat('a', 40) from bcp_task;
create temp table bcp_suite as
select suite.* from bcp_scope scope cross join bcp_task task
cross join lateral public.save_factory_benchmark_suite_revision(scope.workspace_id, scope.factory_id,
  scope.owner_id, 'Connection provider suite', 'regression', p_task_revision_ids => array[task.id]) suite;
create temp table bcp_policy as
select policy.* from bcp_scope scope
cross join lateral public.publish_factory_benchmark_replay_policy(scope.workspace_id, scope.factory_id,
  scope.owner_id, 'blocked') policy;

insert into public.workspace_vercel_sandbox_connections(workspace_id, connection_revision, encrypted_token, team_id, project_id)
values (pg_temp.bcp_id(11), pg_temp.bcp_id(50), 'synthetic-encrypted-token', 'team_bcp', 'prj_bcp');

-- With only openai registered, each candidate lookup equals the qualified runner.
select is_empty(
  $$select model_key from (values ('openai/gpt-4.1-2025-04-14'), ('openai/gpt-5-mini-2025-08-07'), ('openai/x'))
      input(model_key)
    where internal.benchmark_inference_runner_for_model_key(model_key)
        is distinct from internal.qualified_benchmark_runner_revision()
      or internal.benchmark_inference_provider_for_model_key(model_key)
        is distinct from internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())$$,
  'every openai/ model key resolves to the qualified runner and its provider');
select results_eq(
  $$select internal.benchmark_inference_runner_for_model_key(model_key)
    from (values (1, 'openai'), (2, '/openai'), (3, 'unregistered/model-1'), (4, 'OpenAI/gpt-4.1-2025-04-14'),
      (5, ''), (6, null)) input(seq, model_key) order by seq$$,
  $$values (null::text), (null), (null), (null), (null), (null)$$,
  'a model key of no registered provider has no runner');
select results_eq(
  $$select internal.benchmark_inference_runner_for_provider(provider)
    from (values (1, 'openai'), (2, 'unregistered'), (3, ''), (4, null)) input(seq, provider) order by seq$$,
  $$values ('openai-responses-v1'::text), (null), (null), (null)$$,
  'a provider resolves to its registry runner');
select ok(not has_function_privilege(role_name, function_name, 'EXECUTE'),
  format('%s cannot execute %s', role_name, function_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['internal.benchmark_inference_runner_for_provider(text)',
  'internal.benchmark_inference_runner_for_model_key(text)']) function_name;
select hasnt_function('public', 'configure_factory_benchmark_live_schedule',
  array['uuid','uuid','uuid','uuid','uuid','numeric','numeric','numeric','integer','integer'],
  'the runner-less live schedule overload is replaced');
select ok(has_function_privilege('service_role',
  'public.configure_factory_benchmark_live_schedule(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,integer,integer,text)',
  'EXECUTE'), 'service_role can configure a live schedule');
select ok(not has_function_privilege(role_name,
  'public.configure_factory_benchmark_live_schedule(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,integer,integer,text)',
  'EXECUTE'), format('%s cannot configure a live schedule', role_name))
from unnest(array['public', 'anon', 'authenticated']) role_name;

-- A second provider, visible only inside this transaction, as the table owner.
insert into internal.benchmark_inference_providers(provider_id, runner_revision, model_id_pattern)
values ('fixture-provider', 'fixture-provider-v1', '^fixture-[0-9]+$');

-- Slots 51 and 52 qualify OpenAI models; 53 and 54 qualify fixture-provider models.
insert into public.sandbox_capability_checks(id, workspace_id, github_repository_id, agent_provider, agent_model,
  sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status, capabilities)
select pg_temp.bcp_id(config.slot), pg_temp.bcp_id(11), pg_temp.bcp_id(42), config.harness, config.model,
  'vercel', 'sbx_bcp_capability', pg_temp.bcp_id(50), 'team_bcp', 'prj_bcp', 'success',
  (select jsonb_object_agg(key, jsonb_build_object('ok', true, 'detail', config.cli))
    from unnest(array['agentCli','git','node','packageManager','playwrightPackage','chromium',
      'screenshotSmoke','codexExternalSandbox']) capability(key))
from (values (51, 'codex', 'gpt-4.1-2025-04-14', 'codex-cli 0.88.0'),
  (52, 'opencode', 'openai/gpt-4.1-2025-04-14', '1.2.27'),
  (53, 'opencode', 'fixture-provider/fixture-1', '1.2.27'),
  (54, 'opencode', 'fixture-provider/fixture-2', '1.2.27')) config(slot, harness, model, cli);

create function pg_temp.bcp_profile() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'image', 'vcr.vercel.com/example/managed@sha256:' || repeat('d', 64),
    'codex', jsonb_build_object('cliVersion','0.88.0','cliDigest',repeat('c',64)),
    'opencode', jsonb_build_object('cliVersion','1.2.27','cliDigest',repeat('e',64)))
$$;
create function pg_temp.bcp_connect(provider text) returns jsonb language sql as $$
  select public.configure_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
    'synthetic-encrypted-key-' || provider, pg_temp.bcp_profile(), p_provider_id => provider)
  from bcp_scope scope
$$;
create function pg_temp.bcp_workerd() returns table(qualification uuid, model_key text, digest text) language sql as $$
  select profile.id, profile.model_key, profile.toolchain_digest from bcp_scope scope cross join bcp_suite suite
  cross join lateral internal.factory_benchmark_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) profile
  where profile.worker_runtime = 'workerd'
$$;
create function pg_temp.bcp_freeze(slot integer, qualifications integer[]) returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment_axes(scope.workspace_id, scope.factory_id, scope.owner_id,
    pg_temp.bcp_id(slot), suite.id, policy.id,
    (select jsonb_agg(jsonb_build_object('definitionRevisionId', pg_temp.bcp_id(43),
      'qualificationId', pg_temp.bcp_id(qualification), 'workerRuntime', 'workerd') order by qualification)
     from unnest(qualifications) checked(qualification)), 1, 411, 120000)
  from bcp_scope scope cross join bcp_suite suite cross join bcp_policy policy
$$;
create function pg_temp.bcp_schedule(slot integer, connection_id uuid, runner text default null) returns jsonb
language sql as $$
  select public.configure_factory_benchmark_live_schedule(scope.workspace_id, scope.factory_id, pg_temp.bcp_id(slot),
    scope.owner_id, connection_id, 0.50, 0, 1.00, 3, 4, runner)
  from bcp_scope scope
$$;

create temp table bcp_openai as select pg_temp.bcp_connect('openai') as receipt;

-- Without a current connection of its own provider, a candidate has no
-- Workerd profile, so it cannot freeze, even beside another provider's key.
select set_eq($$select model_key from pg_temp.bcp_workerd()$$,
  $$values ('openai/gpt-4.1-2025-04-14')$$,
  'only candidates whose provider has a current connection get a Workerd profile');
select throws_ok($$select pg_temp.bcp_freeze(80, array[53, 54])$$, 'PT422',
  'A candidate lacks a current compatible capability check.',
  'a candidate whose provider has no current connection cannot freeze');

create temp table bcp_fixture as select pg_temp.bcp_connect('fixture-provider') as receipt;
select set_eq($$select model_key, digest from pg_temp.bcp_workerd() where model_key like 'fixture-provider/%'$$,
  $$select node.model_key, encode(sha256(convert_to(jsonb_build_array('fixture-provider-v1', node.toolchain_digest,
      (fixture.receipt->>'id')::uuid, fixture.receipt#>>'{profile,image}', fixture.receipt#>'{profile,opencode}')::text,
      'UTF8')), 'hex')
    from bcp_scope scope cross join bcp_suite suite cross join bcp_fixture fixture
    cross join lateral internal.factory_benchmark_node_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) node
    where node.model_key like 'fixture-provider/%'$$,
  'a candidate''s Workerd digest binds its own provider''s runner and connection');
select set_eq($$select model_key, digest from pg_temp.bcp_workerd() where model_key like 'openai/%'$$,
  $$select node.model_key, encode(sha256(convert_to(jsonb_build_array('openai-responses-v1', node.toolchain_digest,
      (openai.receipt->>'id')::uuid, openai.receipt#>>'{profile,image}', openai.receipt#>(array['profile', node.harness]))::text,
      'UTF8')), 'hex')
    from bcp_scope scope cross join bcp_suite suite cross join bcp_openai openai
    cross join lateral internal.factory_benchmark_node_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) node
    where node.model_key like 'openai/%'$$,
  'an OpenAI candidate''s Workerd digest is unchanged beside another provider');

select is(pg_temp.bcp_freeze(80, array[53, 54])->>'expectedTrialCount', '2', 'a fixture-provider matrix freezes');
select is(pg_temp.bcp_freeze(81, array[51, 52])->>'expectedTrialCount', '2', 'an OpenAI matrix freezes');
select is(pg_temp.bcp_freeze(83, array[51, 53])->>'expectedTrialCount', '2', 'a mixed-provider matrix freezes');
select set_eq(
  $$select candidate.experiment_id, candidate.canonical_model_key, candidate.live_inference_connection_revision
    from public.factory_benchmark_experiment_candidates candidate
    where candidate.workspace_id = pg_temp.bcp_id(11)$$,
  $$select pg_temp.bcp_id(80), 'fixture-provider/fixture-' || n, (fixture.receipt->>'id')::uuid
      from bcp_fixture fixture cross join generate_series(1, 2) n
    union all select pg_temp.bcp_id(81), 'openai/gpt-4.1-2025-04-14', (openai.receipt->>'id')::uuid
      from bcp_openai openai cross join generate_series(1, 2)
    union all select pg_temp.bcp_id(83), 'openai/gpt-4.1-2025-04-14', (openai.receipt->>'id')::uuid from bcp_openai openai
    union all select pg_temp.bcp_id(83), 'fixture-provider/fixture-1', (fixture.receipt->>'id')::uuid
      from bcp_fixture fixture$$,
  'each frozen candidate pins the current connection of its own provider');

-- Schedules pin the runner and connection of their candidates' provider.
select throws_ok($$select pg_temp.bcp_schedule(80, (select (receipt->>'id')::uuid from bcp_openai))$$, 'PT422',
  'The pinned inference connection is unavailable.',
  'a fixture-provider schedule cannot pin the OpenAI connection');
select throws_ok($$select pg_temp.bcp_schedule(81, (select (receipt->>'id')::uuid from bcp_fixture))$$, 'PT422',
  'The pinned inference connection is unavailable.',
  'an OpenAI schedule cannot pin the fixture-provider connection');
select throws_ok($$select pg_temp.bcp_schedule(80, (select (receipt->>'id')::uuid from bcp_fixture), 'openai-responses-v1')$$,
  'PT422', 'The pinned inference connection is unavailable.',
  'a schedule cannot name one provider''s runner with another provider''s connection');
select throws_ok($$select pg_temp.bcp_schedule(81, (select (receipt->>'id')::uuid from bcp_fixture), 'fixture-provider-v1')$$,
  'PT422', 'Every candidate must pin this live runner and connection.',
  'OpenAI candidates cannot run on the fixture-provider runner');
select throws_ok($$select pg_temp.bcp_schedule(81, (select (receipt->>'id')::uuid from bcp_openai), 'unregistered-v1')$$,
  'PT422', 'The pinned inference connection is unavailable.', 'an unregistered runner pins nothing');
select throws_ok($$select pg_temp.bcp_schedule(83, (select (receipt->>'id')::uuid from bcp_openai))$$,
  'PT422', 'Every candidate must pin this live runner and connection.',
  'a mixed-provider matrix cannot be scheduled on one provider''s connection');
select is(pg_temp.bcp_schedule(80, (select (receipt->>'id')::uuid from bcp_fixture))->>'runnerRevision',
  'fixture-provider-v1', 'a fixture-provider schedule pins its provider''s runner');
select is(pg_temp.bcp_schedule(80, (select (receipt->>'id')::uuid from bcp_fixture), 'fixture-provider-v1')->>'runnerRevision',
  'fixture-provider-v1', 'naming the same runner retries the same schedule');
select throws_ok($$select pg_temp.bcp_schedule(80, (select (receipt->>'id')::uuid from bcp_fixture), 'openai-responses-v1')$$,
  'PT409', 'The experiment already has a different schedule.', 'a retry naming another runner is refused');
select is(pg_temp.bcp_schedule(81, (select (receipt->>'id')::uuid from bcp_openai), 'openai-responses-v1')->>'runnerRevision',
  'openai-responses-v1', 'an OpenAI schedule still pins the OpenAI runner');
select is(public.control_factory_benchmark_schedule(scope.workspace_id, scope.factory_id, pg_temp.bcp_id(81),
  scope.owner_id, 'pause')->>'state', 'paused', 'the OpenAI schedule pauses') from bcp_scope scope;

-- Admission pins the candidate's provider runner and connection.
select public.save_execution_policy(scope.workspace_id, scope.owner_id, 0,
  '{"version":1,"maxRepairAttempts":0,"maxExecutionMs":180000,"maxTotalTokens":15,"maxCostUsd":null}'::jsonb)
from bcp_scope scope;
update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'reconciliation admits one fixture-provider cell');
create temp table bcp_trial as
select trial.* from public.factory_benchmark_trials trial where trial.workspace_id = pg_temp.bcp_id(11);
select results_eq(
  $$select trial.runner_revision, trial.inference_connection_revision, run.model_provider, run.model_name
    from bcp_trial trial join public.agent_runs run on run.id = trial.run_id$$,
  $$select 'fixture-provider-v1'::text, (receipt->>'id')::uuid, 'benchmark'::text, 'fixture-provider-v1'::text
    from bcp_fixture$$,
  'a fixture-provider trial and its run pin the fixture-provider runner and connection');

create function pg_temp.bcp_admit(connection_id uuid) returns uuid language sql as $$
  select (internal.admit_factory_benchmark_live_trial(scope.workspace_id, scope.factory_id, scope.owner_id,
    cell.trial_id, cell.task_revision_id, policy.id, policy.policy_digest, cell.candidate_key,
    pg_temp.bcp_id(50), connection_id)).id
  from bcp_scope scope cross join bcp_policy policy
  cross join lateral (select frozen.* from public.factory_benchmark_experiment_trials frozen
    where frozen.experiment_id = pg_temp.bcp_id(80)
      and not exists (select 1 from public.factory_benchmark_trials known where known.id = frozen.trial_id)
    order by frozen.trial_id limit 1) cell
$$;
select throws_ok($$select pg_temp.bcp_admit((select (receipt->>'id')::uuid from bcp_openai))$$, 'PT422',
  'The pinned inference profile is unavailable.',
  'a fixture-provider candidate cannot be admitted with the OpenAI connection');
select throws_ok(
  $$select (internal.admit_factory_benchmark_live_trial(trial.workspace_id, trial.factory_id, trial.actor_user_id,
    trial.id, trial.task_revision_id, trial.policy_revision_id, trial.policy_digest, trial.effective_execution_digest,
    trial.sandbox_connection_revision, (select (receipt->>'id')::uuid from bcp_openai))).id from bcp_trial trial$$,
  'PT409', 'The trial identity already refers to different immutable inputs.',
  'a retained fixture-provider trial cannot be re-pinned to the OpenAI connection');
select is(
  (select (internal.admit_factory_benchmark_live_trial(trial.workspace_id, trial.factory_id, trial.actor_user_id,
    trial.id, trial.task_revision_id, trial.policy_revision_id, trial.policy_digest, trial.effective_execution_digest,
    trial.sandbox_connection_revision, trial.inference_connection_revision)).id from bcp_trial trial),
  (select id from bcp_trial), 'an identical fixture-provider admission returns the retained trial');

-- Start and the relay permit use the trial's own provider.
create temp table bcp_claim as
select dispatch.job_id, dispatch.attempt_count, dispatch.workflow_id
from public.claim_next_worker_dispatch(true, 10, 3, 120000) dispatch;
select results_eq($$select job_id from bcp_claim$$, $$select job_id from bcp_trial$$,
  'the Workerd dispatcher claims the fixture-provider trial');
select ok(public.begin_worker_dispatch(job_id, attempt_count, workflow_id), 'the Workerd dispatch starts')
from bcp_claim;
create temp table bcp_started as
select public.start_factory_benchmark_live_trial(job_id, attempt_count, clock_timestamp() + interval '2 minutes',
  'workerd') as receipt from bcp_claim;
select is((select receipt->>'runnerRevision' from bcp_started), 'fixture-provider-v1',
  'the started trial reports its provider''s runner');
create temp table bcp_model as
select split_part(candidate.canonical_model_key, '/', 2) as upstream_model
from public.factory_benchmark_experiment_trials cell
join public.factory_benchmark_experiment_candidates candidate using (workspace_id, factory_id, experiment_id, candidate_key)
where cell.trial_id = (select id from bcp_trial);
select ok((select upstream_model ~ '^fixture-[12]$' from bcp_model), 'the admitted cell is a fixture-provider model');
select is((select receipt#>>'{candidate,upstreamModel}' from bcp_started), (select upstream_model from bcp_model),
  'the started trial carries its provider''s upstream model');
select is((select receipt->>'inferenceConnectionRevision' from bcp_started),
  (select receipt->>'id' from bcp_fixture), 'the started trial carries its provider''s connection');

create temp table bcp_live as
select (receipt#>>'{identity,trialId}')::uuid as trial_id, (receipt#>>'{identity,jobId}')::uuid as job_id,
  (receipt#>>'{identity,runId}')::uuid as run_id, (receipt#>>'{identity,attemptCount}')::integer as attempt_count
from bcp_started;
select is((internal.lock_live_factory_benchmark_trial(trial_id, job_id, run_id, attempt_count)).id, trial_id,
  'a running fixture-provider trial locks') from bcp_live;
select ok(public.arm_factory_benchmark_live_sandbox_binding(trial_id, job_id, run_id, attempt_count, repeat('7', 64),
  clock_timestamp() + interval '20 seconds'), 'the canary arms') from bcp_live;
select ok(public.consume_factory_benchmark_live_sandbox_binding(repeat('7', 64), 'team_bcp', 'prj_bcp', 'sbx_bcp_signed'),
  'the signed sandbox binds');
select is((public.open_factory_benchmark_replay_execution(t.workspace_id, t.factory_id, t.actor_user_id, t.id,
  t.task_revision_id, t.policy_revision_id, t.policy_digest, repeat('a', 64))).id, t.id, 'the replay opens')
from bcp_trial t;
select ok(public.enable_factory_benchmark_live_inference(trial_id, job_id, run_id, attempt_count, 'sbx_bcp_signed',
  repeat('b', 64), repeat('c', 64), repeat('a', 64)), 'inference is enabled') from bcp_live;
create temp table bcp_permit as
select public.begin_factory_benchmark_inference_request('team_bcp', 'prj_bcp', 'sbx_bcp_signed', repeat('d', 64))
  as receipt;
select is((select receipt - 'requestId' - 'deadlineAt' from bcp_permit),
  (select jsonb_build_object('model', upstream_model, 'providerId', 'fixture-provider',
    'encryptedApiKey', 'synthetic-encrypted-key-fixture-provider') from bcp_model),
  'the relay permit carries the candidate provider''s model, provider and key');
select ok(public.finish_factory_benchmark_inference_request((receipt->>'requestId')::uuid, 'completed',
  model.upstream_model, 11, 7), 'the fixture-provider request settles') from bcp_permit cross join bcp_model model;

select * from finish();
rollback;
