begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Behaviour at every database site that used to spell an OpenAI provider fact
-- as a literal. These expectations were captured on a database without the
-- registry and must hold unchanged with it.
create function pg_temp.reg_id(slot integer) returns uuid language sql immutable as $$
  select ('73700000-0000-4000-9000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values (pg_temp.reg_id(1), 'benchmark-registry-owner@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.reg_id(11), 'benchmark-registry-test', 'Benchmark provider registry test');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.reg_id(21), pg_temp.reg_id(11), pg_temp.reg_id(1), 'human', 'owner');

create temp table reg_scope as
select workspace_id, id as factory_id, pg_temp.reg_id(1) as owner_id
from public.factories where workspace_id = pg_temp.reg_id(11) and is_default;

insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.reg_id(40), workspace_id, factory_id, 'Registry pipeline' from reg_scope;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, prompt_template_md)
values (pg_temp.reg_id(41), pg_temp.reg_id(11), pg_temp.reg_id(40), 1, 'review', 'Review', 'Review the task.');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.reg_id(35), pg_temp.reg_id(11), 73700001, 'https://example.test/install', 7370,
  'Organization', 'Registry fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name,
  private, html_url, default_branch)
select pg_temp.reg_id(42), workspace_id, factory_id, pg_temp.reg_id(35), 73700002,
  'registry-fixture', 'fixture/registry', true, 'https://example.test/registry', 'main' from reg_scope;
with definition as (
  select scope.*, jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.reg_id(40), 'repositoryId', pg_temp.reg_id(42),
    'sandboxProvider', 'vercel', 'agent', jsonb_build_object(
      'provider','codex','model','gpt-4.1-2025-04-14','concurrencyLimit',2),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.reg_id(41), 'slug','review'))
  )::text as body from reg_scope scope
)
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select pg_temp.reg_id(43), workspace_id, factory_id, 1, body,
  encode(sha256(convert_to(body, 'UTF8')), 'hex'), owner_id from definition;

-- The source session finished its run and was approved.
insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id,
  factory_definition_provenance, factory_definition_revision_id, phase_status)
select pg_temp.reg_id(44), workspace_id, factory_id, 1, 'Synthetic replay source', pg_temp.reg_id(40),
  pg_temp.reg_id(41), 'pinned', pg_temp.reg_id(43), 'approved' from reg_scope;
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type, status, attempt_count, finished_at)
values (pg_temp.reg_id(45), pg_temp.reg_id(11), pg_temp.reg_id(44), pg_temp.reg_id(41),
  'review', 'manual_run', 'success', 1, clock_timestamp());
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, run_type,
  model_provider, model_name, status, attempt_count, finished_at)
values (pg_temp.reg_id(46), pg_temp.reg_id(11), pg_temp.reg_id(44), pg_temp.reg_id(45), pg_temp.reg_id(41),
  'review', 'project', 'codex', 'gpt-4.1-2025-04-14', 'success', 1, clock_timestamp());
create temp table reg_task as
select revision.* from reg_scope scope
cross join lateral public.create_factory_benchmark_task(scope.workspace_id, scope.factory_id, scope.owner_id,
  pg_temp.reg_id(46), 'Synthetic registry replay', 'Keep the frozen acceptance criteria.', '{}', 'eligible') revision;
insert into public.factory_benchmark_task_inputs(task_id, workspace_id, factory_id, source_run_id, source_session_id,
  source_job_id, source_attempt_count, definition_revision_id, repository_id, checkout_sha)
select task_id, workspace_id, factory_id, pg_temp.reg_id(46), pg_temp.reg_id(44), pg_temp.reg_id(45), 1,
  pg_temp.reg_id(43), pg_temp.reg_id(42), repeat('a', 40) from reg_task;
create temp table reg_suite as
select suite.* from reg_scope scope cross join reg_task task
cross join lateral public.save_factory_benchmark_suite_revision(scope.workspace_id, scope.factory_id,
  scope.owner_id, 'Registry replay suite', 'regression', p_task_revision_ids => array[task.id]) suite;
create temp table reg_policy as
select policy.* from reg_scope scope
cross join lateral public.publish_factory_benchmark_replay_policy(scope.workspace_id, scope.factory_id,
  scope.owner_id, 'blocked') policy;

insert into public.workspace_vercel_sandbox_connections(workspace_id, connection_revision, encrypted_token, team_id, project_id)
values (pg_temp.reg_id(11), pg_temp.reg_id(50), 'synthetic-encrypted-token', 'team_reg', 'prj_reg');
-- Slots 51 and 52 are the frozen qualifications. The others probe the dated
-- model id rule and the canonical model key prefix for each harness.
insert into public.sandbox_capability_checks(id, workspace_id, github_repository_id, agent_provider, agent_model,
  sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status, capabilities)
select pg_temp.reg_id(config.slot), pg_temp.reg_id(11), pg_temp.reg_id(42), config.harness, config.model,
  'vercel', 'sbx_reg_capability', pg_temp.reg_id(50), 'team_reg', 'prj_reg', 'success',
  (select jsonb_object_agg(key, jsonb_build_object('ok', true, 'detail', config.cli))
    from unnest(array['agentCli','git','node','packageManager','playwrightPackage','chromium',
      'screenshotSmoke','codexExternalSandbox']) capability(key))
from (values (51, 'codex', 'gpt-4.1-2025-04-14', 'codex-cli 0.88.0'),
  (52, 'opencode', 'openai/gpt-4.1-2025-04-14', '1.2.27'),
  (53, 'codex', 'gpt-5-mini-2025-08-07', 'codex-cli 0.88.0'),
  (54, 'opencode', 'openai/gpt-5-mini-2025-08-07', '1.2.27'),
  (55, 'codex', 'gpt-4.1', 'codex-cli 0.88.0'),
  (56, 'codex', 'o3-2025-04-16', 'codex-cli 0.88.0'),
  (57, 'codex', 'openai/gpt-4.1-2025-04-14', 'codex-cli 0.88.0'),
  (58, 'codex', 'GPT-4.1-2025-04-14', 'codex-cli 0.88.0'),
  (59, 'opencode', 'gpt-4.1-2025-04-14', '1.2.27'),
  (60, 'opencode', 'deepseek/gpt-4.1-2025-04-14', '1.2.27'),
  (61, 'opencode', 'openai/gpt-4.1-2025-04-14/x', '1.2.27'),
  (62, 'opencode', '/openai/gpt-4.1-2025-04-14', '1.2.27'),
  (63, 'opencode', 'openai/o3-2025-04-16', '1.2.27')) config(slot, harness, model, cli);

select set_eq(
  $$select harness, harness_model, model_key from reg_scope scope cross join reg_suite suite
    cross join lateral internal.factory_benchmark_node_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) profile$$,
  $$values ('codex', 'gpt-4.1-2025-04-14', 'openai/gpt-4.1-2025-04-14'),
    ('opencode', 'openai/gpt-4.1-2025-04-14', 'openai/gpt-4.1-2025-04-14'),
    ('codex', 'gpt-5-mini-2025-08-07', 'openai/gpt-5-mini-2025-08-07'),
    ('opencode', 'openai/gpt-5-mini-2025-08-07', 'openai/gpt-5-mini-2025-08-07')$$,
  'node axis profiles accept only dated OpenAI snapshots and derive the canonical openai/ model key');

create temp table reg_connection as
select public.configure_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
  'synthetic-encrypted-key', jsonb_build_object(
    'image', 'vcr.vercel.com/example/managed@sha256:' || repeat('d', 64),
    'codex', jsonb_build_object('cliVersion','0.88.0','cliDigest',repeat('c',64)),
    'opencode', jsonb_build_object('cliVersion','1.2.27','cliDigest',repeat('e',64)))) as receipt
from reg_scope scope;

select set_eq(
  $$select profile.harness_model, profile.toolchain_digest from reg_scope scope cross join reg_suite suite
    cross join lateral internal.factory_benchmark_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) profile
    where profile.worker_runtime = 'workerd'$$,
  $$select node.harness_model, encode(sha256(convert_to(jsonb_build_array('openai-responses-v1', node.toolchain_digest,
      connection.id, connection.profile->>'image', connection.profile->node.harness)::text, 'UTF8')), 'hex')
    from reg_scope scope cross join reg_suite suite
    cross join lateral internal.factory_benchmark_node_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) node
    join internal.factory_benchmark_inference_connections connection
      on (connection.workspace_id, connection.factory_id) = (scope.workspace_id, scope.factory_id)
      and connection.revoked_at is null$$,
  'Workerd axis digests still bind the openai-responses-v1 runner revision');

create function pg_temp.freeze_reg(slot integer, runtime text) returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment_axes(scope.workspace_id, scope.factory_id, scope.owner_id,
    pg_temp.reg_id(slot), suite.id, policy.id,
    (select jsonb_agg(jsonb_build_object('definitionRevisionId', pg_temp.reg_id(43),
      'qualificationId', pg_temp.reg_id(qualification), 'workerRuntime', runtime) order by qualification)
     from (values (51),(52)) checked(qualification)), 2, 211, 120000)
  from reg_scope scope cross join reg_suite suite cross join reg_policy policy
$$;
create function pg_temp.configure_reg(slot integer, reserve numeric default 0.50) returns jsonb language sql as $$
  select public.configure_factory_benchmark_live_schedule(scope.workspace_id, scope.factory_id, pg_temp.reg_id(slot),
    scope.owner_id, (key.receipt->>'id')::uuid, reserve, 0, 1.00, 3, 4)
  from reg_scope scope cross join reg_connection key
$$;

select is(pg_temp.freeze_reg(80, 'workerd')->>'expectedTrialCount', '4', 'the live matrix freezes');
select is(pg_temp.configure_reg(80)->>'runnerRevision', 'openai-responses-v1',
  'configuring a live schedule pins the OpenAI runner revision');
select is(pg_temp.configure_reg(80)->>'runnerRevision', 'openai-responses-v1',
  'an identical live schedule retry matches the pinned runner revision');
select throws_ok($$select pg_temp.configure_reg(80, 0.75)$$, 'PT409',
  'The experiment already has a different schedule.', 'a different live schedule is still refused');

select public.save_execution_policy(scope.workspace_id, scope.owner_id, 0,
  '{"version":1,"maxRepairAttempts":0,"maxExecutionMs":180000,"maxTotalTokens":15,"maxCostUsd":null}'::jsonb)
from reg_scope scope;
update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'reconciliation admits a live cell through the live admitter');

create temp table reg_trial as
select trial.* from public.factory_benchmark_trials trial where trial.workspace_id = pg_temp.reg_id(11);
select results_eq(
  $$select trial.runner_revision, run.model_provider, run.model_name
    from reg_trial trial join public.agent_runs run on run.id = trial.run_id$$,
  $$values ('openai-responses-v1'::text, 'benchmark'::text, 'openai-responses-v1'::text)$$,
  'the admitted trial and its run record the OpenAI runner revision');

create function pg_temp.admit_again(candidate_key text) returns uuid language sql as $$
  select (internal.admit_factory_benchmark_live_trial(trial.workspace_id, trial.factory_id, trial.actor_user_id,
    trial.id, trial.task_revision_id, trial.policy_revision_id, trial.policy_digest, candidate_key,
    trial.sandbox_connection_revision, trial.inference_connection_revision)).id
  from reg_trial trial
$$;
select is(pg_temp.admit_again((select effective_execution_digest from reg_trial)), (select id from reg_trial),
  'an identical live admission returns the retained trial');
select throws_ok($$select pg_temp.admit_again(repeat('f', 64))$$, 'PT409',
  'The trial identity already refers to different immutable inputs.',
  'a live admission with different pins is refused');

select is((select count(*) from public.claim_next_agent_job(true, 3, 'node')), 0::bigint,
  'the Node queue cannot claim a live trial');
create temp table reg_claim as
select job_id, attempt_count, workflow_id from public.claim_next_worker_dispatch(true, 10, 3, 120000);
select is((select count(*) from reg_claim), 1::bigint, 'the Workerd dispatcher claims the live trial');
select ok(public.begin_worker_dispatch(job_id, attempt_count, workflow_id), 'the Workerd dispatch starts') from reg_claim;

create temp table reg_started as
select public.start_factory_benchmark_live_trial(job_id, attempt_count, clock_timestamp() + interval '2 minutes',
  'workerd') as receipt from reg_claim;
select is((select receipt#>>'{identity,trialId}' from reg_started), (select id::text from reg_trial),
  'the queued live trial starts');
select is((select receipt#>>'{candidate,upstreamModel}' from reg_started), 'gpt-4.1-2025-04-14',
  'the started trial carries the dated upstream model');

create temp table reg_live as
select (receipt#>>'{identity,trialId}')::uuid as trial_id, (receipt#>>'{identity,jobId}')::uuid as job_id,
  (receipt#>>'{identity,runId}')::uuid as run_id, (receipt#>>'{identity,attemptCount}')::integer as attempt_count
from reg_started;
select is((internal.lock_live_factory_benchmark_trial(trial_id, job_id, run_id, attempt_count)).id, trial_id,
  'the running live trial locks') from reg_live;
select is((internal.lock_live_factory_benchmark_trial(trial_id, job_id, run_id, attempt_count + 1)).id, null::uuid,
  'another attempt cannot lock the live trial') from reg_live;

select ok(public.arm_factory_benchmark_live_sandbox_binding(trial_id, job_id, run_id, attempt_count, repeat('7', 64),
  clock_timestamp() + interval '20 seconds'), 'the canary arms') from reg_live;
select ok(public.consume_factory_benchmark_live_sandbox_binding(repeat('7', 64), 'team_reg', 'prj_reg', 'sbx_reg_signed'),
  'the signed sandbox binds');
select is((public.open_factory_benchmark_replay_execution(t.workspace_id, t.factory_id, t.actor_user_id, t.id,
  t.task_revision_id, t.policy_revision_id, t.policy_digest, repeat('a', 64))).id, t.id, 'the replay opens')
from reg_trial t;
select ok(public.enable_factory_benchmark_live_inference(trial_id, job_id, run_id, attempt_count, 'sbx_reg_signed',
  repeat('b', 64), repeat('c', 64), repeat('a', 64)), 'inference is enabled') from reg_live;
create temp table reg_request as
select public.begin_factory_benchmark_inference_request('team_reg', 'prj_reg', 'sbx_reg_signed', repeat('d', 64))
  as receipt;
select is((select receipt->>'model' from reg_request), 'gpt-4.1-2025-04-14', 'the relay gets the dated model');
select ok(public.finish_factory_benchmark_inference_request((receipt->>'requestId')::uuid, 'completed',
  'gpt-4.1-2025-04-14', 11, 7), 'a live trial records exact upstream usage') from reg_request;
select ok(public.close_factory_benchmark_live_inference(trial_id, job_id, run_id, attempt_count) is not null,
  'the receipt closes') from reg_live;

create function pg_temp.reg_finish(attempt_offset integer) returns boolean language sql as $$
  select public.finish_factory_benchmark_live_trial(trial_id, job_id, attempt_count + attempt_offset, run_id,
    jsonb_build_object(
      'input', jsonb_build_object('restorationReceiptSha256', repeat('a', 64), 'replayPromptSha256', repeat('b', 64),
        'inputBundleSha256', repeat('c', 64), 'commitSha', repeat('a', 40), 'treeSha', repeat('b', 40),
        'rendererRevision', 1),
      'output', jsonb_build_object('artifactMarkdown', 'Changed the synthetic fixture.', 'commitSha', repeat('c', 40),
        'treeSha', repeat('d', 40), 'validation', jsonb_build_object('version', 1, 'key', 'qualified-replay-source',
          'status', 'passed', 'commitSha', repeat('c', 40), 'treeSha', repeat('d', 40)),
        'checkpoint', jsonb_build_object('kind', 'bundle', 'sha256', repeat('e', 64),
          'storagePath', 'missing.bundle', 'uploadOperationId', pg_temp.reg_id(901))),
      'inferenceReceiptId', (select receipt.id from internal.factory_benchmark_inference_receipts receipt
        where receipt.trial_id = reg_live.trial_id)))
  from reg_live
$$;
select is(pg_temp.reg_finish(1), false, 'a live finish for another attempt matches no live trial');
select throws_ok($$select pg_temp.reg_finish(0)$$, '23514', 'The checkpoint path does not match the trial attempt.',
  'the exact live trial and its receipt are found and then its checkpoint path is checked');

-- Settle the trial with a qualified failure, read the evidence, and roll back.
create function pg_temp.reg_fail(code text) returns jsonb language plpgsql as $$
declare outcome boolean; saved jsonb;
begin
  begin
    select public.fail_factory_benchmark_trial(trial_id, job_id, attempt_count, run_id, code) into outcome from reg_live;
    select jsonb_build_object('outcome', outcome, 'failureCode', trial.failure_code,
      'tokenProvenance', run.token_provenance, 'inputTokens', run.input_tokens, 'outputTokens', run.output_tokens)
      into saved
    from reg_live live join public.factory_benchmark_trials trial on trial.id = live.trial_id
    join public.agent_runs run on run.id = trial.run_id;
    raise exception using errcode = 'QR001', message = 'Roll back the failed registry fixture.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.reg_fail('cli_pin_mismatch'),
  '{"outcome":true,"failureCode":"cli_pin_mismatch","tokenProvenance":"measured","inputTokens":11,"outputTokens":7}'::jsonb,
  'a live trial accepts a qualified failure and captures its exact receipt usage');
select throws_ok($$select pg_temp.reg_fail('not_a_failure')$$, '22023', 'Unknown trial failure code.',
  'an unknown failure code is still refused');

-- Constraints: an unknown runner revision is rejected exactly as before.
select throws_ok($$update public.factory_benchmark_trials set runner_revision = 'openai-responses-v2'
    where id = (select id from reg_trial)$$, '23514',
  'new row for relation "factory_benchmark_trials" violates check constraint "factory_benchmark_trial_runner_check"',
  'a trial cannot move to an unknown runner revision');
select throws_ok($$update public.factory_benchmark_trials set runner_revision = 'recorded-fixture-v1'
    where id = (select id from reg_trial)$$, '23514',
  'new row for relation "factory_benchmark_trials" violates check constraint "factory_benchmark_trial_runner_check"',
  'a live trial cannot claim the fixture runner without fixture pins');
select lives_ok($$update public.factory_benchmark_trials
    set status = 'error', finished_at = clock_timestamp(), failure_code = 'provider_receipt_unavailable'
    where id = (select id from reg_trial)$$, 'a live trial accepts a qualified failure code');
select throws_ok($$update public.factory_benchmark_trials set failure_code = 'not_a_failure'
    where id = (select id from reg_trial)$$, '23514',
  'new row for relation "factory_benchmark_trials" violates check constraint "factory_benchmark_trials_failure_code_check"',
  'an unknown failure code still violates the failure code check');
update public.factory_benchmark_trials set status = 'running', finished_at = null, failure_code = null
where id = (select id from reg_trial);

select throws_ok($$update public.factory_benchmark_schedules set runner_revision = 'openai-responses-v2'
    where experiment_id = pg_temp.reg_id(80)$$, '23514',
  'new row for relation "factory_benchmark_schedules" violates check constraint "factory_benchmark_schedule_runner_check"',
  'a schedule cannot move to an unknown runner revision');
-- The fixture runner shape is accepted only with fixtures pinned for every
-- frozen cell; the existing schedule tests cover that acceptance.
select throws_ok($$update public.factory_benchmark_schedules set runner_revision = 'recorded-fixture-v1'
    where experiment_id = pg_temp.reg_id(80)$$, 'PT412',
  'This comparison requires a runner that uses the pinned configurations.',
  'a live schedule cannot switch to the fixture runner');
select throws_ok($$update public.factory_benchmark_schedules
    set runner_revision = 'recorded-fixture-v1', inference_connection_revision = null
    where experiment_id = pg_temp.reg_id(80)$$, 'PT412',
  'This comparison requires a runner that uses the pinned configurations.',
  'a live matrix without fixtures cannot use the fixture runner shape');
select lives_ok($$update public.factory_benchmark_schedules
    set runner_revision = 'openai-responses-v1', inference_connection_revision = (select (receipt->>'id')::uuid from reg_connection)
    where experiment_id = pg_temp.reg_id(80)$$, 'the live runner shape is still accepted');

-- The seeded registry. src/lib/factory-benchmarks/inference-providers.sql-parity.test.ts
-- reads the rows between the markers and requires them to equal the
-- TypeScript registry, so the two registries cannot drift.
select results_eq(
  $$select provider_id, runner_revision, model_id_pattern, observed_model_source, model_pinning,
      array_to_string(harnesses, ',')
    from internal.benchmark_inference_providers
    order by provider_id$$,
  $$values
    -- inference-provider-registry:begin
    ('openai', 'openai-responses-v1', '^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$', 'response.model', 'pinned', 'codex,opencode'),
    ('openrouter', 'openrouter-chat-v1', '^[a-z0-9][a-z0-9.-]+[/][a-z0-9][a-z0-9.-]+$', 'response.model', 'provider-unpinned', 'opencode')
    -- inference-provider-registry:end
  $$,
  'the registry holds exactly the providers of the TypeScript registry');

select is(internal.qualified_benchmark_runner_revision(), 'openai-responses-v1',
  'the qualified live runner is the OpenAI Responses runner');
select results_eq(
  $$select runner, internal.is_live_benchmark_runner(runner), internal.benchmark_inference_provider_for_runner(runner)
    from (values (1, 'openai-responses-v1'), (2, 'recorded-fixture-v1'), (3, 'openai-responses-v2'),
      (4, 'OPENAI-RESPONSES-V1'), (5, ''), (6, null)) input(seq, runner) order by seq$$,
  $$values ('openai-responses-v1', true, 'openai'), ('recorded-fixture-v1', false, null::text),
    ('openai-responses-v2', false, null), ('OPENAI-RESPONSES-V1', false, null), ('', false, null),
    (null, null::boolean, null)$$,
  'runner lookups recognise only registered live runners');
select results_eq(
  $$select internal.benchmark_inference_provider_for_model_key(model_key)
    from (values (1, 'openai/gpt-4.1-2025-04-14'), (2, 'openai/'), (3, 'openai'), (4, '/openai'),
      (5, 'deepseek/deepseek-chat'), (6, 'OpenAI/gpt-4.1-2025-04-14'), (7, null)) input(seq, model_key) order by seq$$,
  $$values ('openai'), ('openai'), (null::text), (null), (null), (null), (null)$$,
  'canonical model keys resolve by their provider prefix');
select results_eq(
  $$select internal.benchmark_inference_harness_model_key(harness, model)
    from (values (1, 'codex', 'gpt-4.1-2025-04-14'), (2, 'opencode', 'openai/gpt-4.1-2025-04-14'),
      (3, 'codex', 'openai/gpt-4.1-2025-04-14'), (4, 'opencode', 'gpt-4.1-2025-04-14'),
      (5, 'claude-code', 'gpt-4.1-2025-04-14'), (6, 'codex', null), (7, null, 'gpt-4.1-2025-04-14'))
      input(seq, harness, model) order by seq$$,
  $$values ('openai/gpt-4.1-2025-04-14'), ('openai/gpt-4.1-2025-04-14'), (null::text), (null), (null), (null), (null)$$,
  'harness model ids resolve to canonical keys only for registered dated models');

-- Every replaced literal comparison is equivalent to its registry lookup.
select is_empty(
  $$select runner from (values ('openai-responses-v1'), ('recorded-fixture-v1'), ('openai-responses-v2'),
      ('OPENAI-RESPONSES-V1'), (''), (null)) input(runner)
    where internal.is_live_benchmark_runner(runner) is distinct from (runner = 'openai-responses-v1')
      or (not internal.is_live_benchmark_runner(runner)) is distinct from (runner <> 'openai-responses-v1')$$,
  'runner predicates equal the literal comparisons they replace, including null');
select is_empty(
  $$select model_key from (values ('openai/gpt-4.1-2025-04-14'), ('openai/'), ('openai'), ('/openai'),
      ('openaix/gpt-4.1-2025-04-14'), ('deepseek/deepseek-chat'), ('OpenAI/gpt-4.1-2025-04-14'), (''), (null))
      input(model_key)
    where coalesce(internal.benchmark_inference_provider_for_model_key(model_key)
        = internal.benchmark_inference_provider_for_runner('openai-responses-v1'), false)
      is distinct from coalesce(model_key like 'openai/%', false)$$,
  'the frontier model key check equals the openai/ prefix test it replaces');
select is_empty(
  $$select harness, model from (values ('codex'), ('opencode'), ('claude-code'), (null)) harness(harness)
    cross join (values ('gpt-4.1-2025-04-14'), ('openai/gpt-4.1-2025-04-14'), ('gpt-5-mini-2025-08-07'),
      ('openai/gpt-5-mini-2025-08-07'), ('gpt-4.1'), ('openai/gpt-4.1'), ('o3-2025-04-16'), ('openai/o3-2025-04-16'),
      ('GPT-4.1-2025-04-14'), ('deepseek/gpt-4.1-2025-04-14'), ('openai/openai/gpt-4.1-2025-04-14'),
      ('openai/gpt-4.1-2025-04-14/x'), ('/gpt-4.1-2025-04-14'), ('gpt-4.1-2025-04-14' || chr(10)), (''), (null)) model(model)
    where (internal.benchmark_inference_harness_model_key(harness, model) is not null)
        is distinct from coalesce((harness = 'codex' and model ~ '^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$')
          or (harness = 'opencode' and model ~ '^openai/gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$'), false)
      or (internal.benchmark_inference_harness_model_key(harness, model) is not null
        and internal.benchmark_inference_harness_model_key(harness, model)
          is distinct from case when harness = 'codex' then 'openai/' || model else model end)$$,
  'the harness model rule equals the codex and opencode patterns it replaces');

-- The registry is written only by migrations.
select ok(not has_table_privilege(role_name, 'internal.benchmark_inference_providers', privilege),
  format('%s has no %s on the registry', role_name, privilege))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(not has_function_privilege(role_name, function_name, 'EXECUTE'),
  format('%s cannot execute %s', role_name, function_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['internal.qualified_benchmark_runner_revision()', 'internal.is_live_benchmark_runner(text)',
  'internal.benchmark_inference_provider_for_runner(text)', 'internal.benchmark_inference_provider_for_model_key(text)',
  'internal.benchmark_inference_harness_model_key(text,text)', 'internal.require_registered_benchmark_runner()'])
  function_name;
set local role service_role;
select throws_ok($$insert into internal.benchmark_inference_providers values ('deepseek', 'deepseek-chat-v1', '^x$')$$,
  '42501', null, 'service_role cannot add a provider');
select throws_ok($$update internal.benchmark_inference_providers set model_id_pattern = '^.*$'$$,
  '42501', null, 'service_role cannot change a provider');
reset role;
set local role authenticated;
select throws_ok($$delete from internal.benchmark_inference_providers$$,
  '42501', null, 'authenticated cannot remove a provider');
reset role;
set local request.jwt.claim.role = 'service_role';

-- No function outside the registry helpers spells a provider fact. The
-- qualified runner helper names the qualified provider by id, like
-- QUALIFIED_BENCHMARK_INFERENCE_PROVIDER in TypeScript.
select is_empty(
  $$select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'internal')
      and (p.prosrc ~ 'openai-responses-v1|''\^?(openai/)?gpt-|openai/'
        or (p.prosrc ~ '''openai''' and p.oid <> 'internal.qualified_benchmark_runner_revision()'::regprocedure))$$,
  'no function hardcodes an OpenAI runner revision, model id pattern or model key prefix');
select is_empty(
  $$select conrelid::regclass::text || '.' || conname from pg_constraint
    where connamespace in ('public'::regnamespace, 'internal'::regnamespace)
      and pg_get_constraintdef(oid) ~ 'openai|gpt-'$$,
  'no constraint hardcodes an OpenAI provider fact');
select is_empty(
  $$select schemaname || '.' || viewname from pg_views where schemaname in ('public', 'internal')
      and definition ~ 'openai|gpt-'$$,
  'no view hardcodes an OpenAI provider fact');

select * from finish();
rollback;
