begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Benchmark inference connections belong to an inference provider. Storage,
-- the current connection, every pin site and the relay lookup are scoped to
-- the provider. A second provider exists only inside this transaction.
create function pg_temp.live_id(slot integer) returns uuid language sql immutable as $$
  select ('73800000-0000-4000-9000-' || lpad(slot::text, 12, '0'))::uuid
$$;

\ir fixtures/benchmark_replay.psql

create function pg_temp.icp_connect(provider text) returns jsonb language sql as $$
  select public.configure_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
    'synthetic-encrypted-key-' || coalesce(provider, 'default'), pg_temp.live_profile(), p_provider_id => provider)
  from live_scope scope
$$;
create function pg_temp.icp_read(provider text) returns jsonb language sql as $$
  select public.read_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
    p_provider_id => provider)
  from live_scope scope
$$;
create function pg_temp.icp_active() returns table(provider_id text, id uuid) language sql as $$
  select connection.provider_id, connection.id from internal.factory_benchmark_inference_connections connection
  join live_scope scope on (connection.workspace_id, connection.factory_id) = (scope.workspace_id, scope.factory_id)
  where connection.revoked_at is null
$$;

-- Storage.
select col_not_null('internal', 'factory_benchmark_inference_connections', 'provider_id',
  'every inference connection names its provider');
select col_hasnt_default('internal', 'factory_benchmark_inference_connections', 'provider_id',
  'the provider is never implied by a column default');
select fk_ok('internal', 'factory_benchmark_inference_connections', 'provider_id',
  'internal', 'benchmark_inference_providers', 'provider_id', 'a connection references a registered provider');
select is_empty(
  $$select connection.id from internal.factory_benchmark_inference_connections connection
    where connection.provider_id is distinct from
      internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())$$,
  'every connection that existed before providers belongs to the qualified provider');
select is(internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision()), 'openai',
  'the backfill provider is openai');
select is(
  (select pg_get_indexdef(index.indexrelid) from pg_index index
    where index.indexrelid = 'internal.factory_benchmark_active_inference_connection_idx'::regclass),
  'CREATE UNIQUE INDEX factory_benchmark_active_inference_connection_idx ON internal.factory_benchmark_inference_connections USING btree (workspace_id, factory_id, provider_id) WHERE (revoked_at IS NULL)',
  'one current connection per factory and provider');

-- Write path: an older caller that sends no provider keeps working.
create temp table icp_first as select pg_temp.icp_connect(null) as receipt;
select is((select receipt->>'providerId' from icp_first), 'openai',
  'configuring without a provider connects the qualified provider');
select ok((select not (receipt ? 'encryptedApiKey') from icp_first), 'configuring does not return the key');
select is(pg_temp.icp_read(null)->>'id', (select receipt->>'id' from icp_first),
  'reading without a provider returns the qualified provider''s connection');
select is(pg_temp.icp_read('openai'), pg_temp.icp_read(null), 'naming the qualified provider reads the same connection');
select is(
  (select public.read_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id)
    from live_scope scope), pg_temp.icp_read(null), 'the three-argument read still resolves');

select throws_ok($$select pg_temp.icp_connect('deepseek')$$, '22023',
  'The benchmark inference provider is not registered.', 'an unregistered provider cannot be connected');
select throws_ok($$select pg_temp.icp_connect('')$$, '22023',
  'The benchmark inference provider is not registered.', 'an empty provider cannot be connected');
select throws_ok($$select pg_temp.icp_read('deepseek')$$, '22023',
  'The benchmark inference provider is not registered.', 'an unregistered provider cannot be read');
select set_eq($$select provider_id, id from pg_temp.icp_active()$$,
  $$select 'openai'::text, (receipt->>'id')::uuid from icp_first$$,
  'a refused provider leaves the current connection untouched');

-- A second provider, visible only inside this transaction, as the table owner.
insert into internal.benchmark_inference_providers(provider_id, runner_revision, model_id_pattern)
values ('fixture-provider', 'fixture-provider-v1', '^fixture-[0-9]+$');

create temp table icp_other as select pg_temp.icp_connect('fixture-provider') as receipt;
select is((select receipt->>'providerId' from icp_other), 'fixture-provider', 'a second provider connects');
select set_eq($$select provider_id, id from pg_temp.icp_active()$$,
  $$select 'openai'::text, (receipt->>'id')::uuid from icp_first
    union all select 'fixture-provider', (receipt->>'id')::uuid from icp_other$$,
  'each provider has its own current connection');
select is(pg_temp.icp_read(null)->>'id', (select receipt->>'id' from icp_first),
  'the default read still returns the qualified provider''s connection');
select is(pg_temp.icp_read('fixture-provider')->>'id', (select receipt->>'id' from icp_other),
  'the second provider reads its own connection');

create temp table icp_current as select pg_temp.icp_connect('openai') as receipt;
select set_eq($$select provider_id, id from pg_temp.icp_active()$$,
  $$select 'openai'::text, (receipt->>'id')::uuid from icp_current
    union all select 'fixture-provider', (receipt->>'id')::uuid from icp_other$$,
  'reconfiguring a provider replaces only that provider''s connection');
select ok((select connection.revoked_at is not null from internal.factory_benchmark_inference_connections connection
    join icp_first first on connection.id = (first.receipt->>'id')::uuid),
  'the replaced revision is revoked, not rewritten');
select throws_ok($$insert into internal.factory_benchmark_inference_connections(workspace_id, factory_id, provider_id,
      sandbox_connection_revision, encrypted_api_key, profile, created_by)
    select workspace_id, factory_id, 'fixture-provider', pg_temp.live_id(50), 'duplicate', pg_temp.live_profile(), owner_id
    from live_scope$$, '23505', null, 'a provider cannot have two current connections in one factory');
select throws_ok($$insert into internal.factory_benchmark_inference_connections(workspace_id, factory_id, provider_id,
      sandbox_connection_revision, encrypted_api_key, profile, created_by)
    select workspace_id, factory_id, 'deepseek', pg_temp.live_id(50), 'unregistered', pg_temp.live_profile(), owner_id
    from live_scope$$, '23503', null, 'a connection cannot name an unregistered provider');

-- Pin sites. Live candidates, schedules and trials run on the qualified
-- runner, so only its provider's connection can be pinned.
create function pg_temp.icp_freeze(slot integer) returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment_axes(scope.workspace_id, scope.factory_id, scope.owner_id,
    pg_temp.live_id(slot), suite.id, policy.id,
    (select jsonb_agg(jsonb_build_object('definitionRevisionId', pg_temp.live_id(43),
      'qualificationId', pg_temp.live_id(qualification), 'workerRuntime', 'workerd') order by qualification)
     from (values (51),(52)) checked(qualification)), 2, 311, 120000)
  from live_scope scope cross join live_suite suite cross join live_policy policy
$$;
create function pg_temp.icp_schedule(slot integer, connection_id uuid) returns jsonb language sql as $$
  select public.configure_factory_benchmark_live_schedule(scope.workspace_id, scope.factory_id, pg_temp.live_id(slot),
    scope.owner_id, connection_id, 0.50, 0, 1.00, 3, 4)
  from live_scope scope
$$;

select is(
  (select count(*) from live_scope scope cross join live_suite suite
    cross join lateral internal.factory_benchmark_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) profile
    where profile.worker_runtime = 'workerd'),
  (select count(*) from live_scope scope cross join live_suite suite
    cross join lateral internal.factory_benchmark_node_axis_profiles(scope.workspace_id, scope.factory_id, suite.id) node),
  'another provider''s current connection adds no Workerd axis profile');
select is(pg_temp.icp_freeze(80)->>'expectedTrialCount', '4', 'a live matrix freezes beside another provider');
select set_eq(
  $$select candidate.live_inference_connection_revision from public.factory_benchmark_experiment_candidates candidate
    where candidate.experiment_id = pg_temp.live_id(80)$$,
  $$select (receipt->>'id')::uuid from icp_current$$,
  'frozen live candidates pin the qualified provider''s connection');

select throws_ok($$select pg_temp.icp_schedule(80, (select (receipt->>'id')::uuid from icp_other))$$, 'PT422',
  'The pinned inference connection is unavailable.',
  'a live schedule cannot pin another provider''s connection');
select is(pg_temp.icp_schedule(80, (select (receipt->>'id')::uuid from icp_current))->>'runnerRevision',
  'openai-responses-v1', 'a live schedule pins the runner provider''s connection');

select public.save_execution_policy(scope.workspace_id, scope.owner_id, 0,
  '{"version":1,"maxRepairAttempts":0,"maxExecutionMs":180000,"maxTotalTokens":15,"maxCostUsd":null}'::jsonb)
from live_scope scope;
update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'reconciliation admits a live cell');
create temp table icp_trial as
select trial.* from public.factory_benchmark_trials trial where trial.workspace_id = pg_temp.live_id(11);
select is((select inference_connection_revision from icp_trial), (select (receipt->>'id')::uuid from icp_current),
  'the admitted trial pins the runner provider''s connection');

create function pg_temp.icp_admit(connection_id uuid) returns uuid language sql as $$
  select (internal.admit_factory_benchmark_live_trial(scope.workspace_id, scope.factory_id, scope.owner_id,
    cell.trial_id, cell.task_revision_id, policy.id, policy.policy_digest, cell.candidate_key,
    pg_temp.live_id(50), connection_id)).id
  from live_scope scope cross join live_policy policy
  cross join lateral (select frozen.* from public.factory_benchmark_experiment_trials frozen
    where frozen.experiment_id = pg_temp.live_id(80)
      and not exists (select 1 from public.factory_benchmark_trials known where known.id = frozen.trial_id)
    order by frozen.trial_id limit 1) cell
$$;
select throws_ok($$select pg_temp.icp_admit((select (receipt->>'id')::uuid from icp_other))$$, 'PT422',
  'The pinned inference profile is unavailable.', 'a live trial cannot be admitted with another provider''s connection');
select throws_ok(
  $$select (internal.admit_factory_benchmark_live_trial(trial.workspace_id, trial.factory_id, trial.actor_user_id,
    trial.id, trial.task_revision_id, trial.policy_revision_id, trial.policy_digest, trial.effective_execution_digest,
    trial.sandbox_connection_revision, (select (receipt->>'id')::uuid from icp_other))).id from icp_trial trial$$,
  'PT409', 'The trial identity already refers to different immutable inputs.',
  'a retained trial cannot be re-pinned to another provider''s connection');

-- Read sites. Simulate a pinned revision whose provider differs from the
-- trial runner's provider; both the runner start and the relay fail closed.
select ok(public.revoke_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
  (other.receipt->>'id')::uuid), 'the second provider''s connection is revoked')
from live_scope scope cross join icp_other other;
create function pg_temp.icp_mislabel(provider text) returns void language sql as $$
  update internal.factory_benchmark_inference_connections set provider_id = provider
  where id = (select inference_connection_revision from icp_trial)
$$;

select is((select count(*) from public.claim_next_agent_job(true, 3, 'node')), 0::bigint,
  'the Node queue cannot claim a live trial');
create temp table icp_claim as
select job_id, attempt_count, workflow_id from public.claim_next_worker_dispatch(true, 10, 3, 120000);
select is((select count(*) from icp_claim), 1::bigint, 'the Workerd dispatcher claims the live trial');
select ok(public.begin_worker_dispatch(job_id, attempt_count, workflow_id), 'the Workerd dispatch starts') from icp_claim;

select pg_temp.icp_mislabel('fixture-provider');
select is(public.start_factory_benchmark_live_trial(job_id, attempt_count, clock_timestamp() + interval '2 minutes',
  'workerd'), null::jsonb, 'a trial whose pinned connection belongs to another provider does not start') from icp_claim;
select pg_temp.icp_mislabel('openai');
create temp table icp_started as
select public.start_factory_benchmark_live_trial(job_id, attempt_count, clock_timestamp() + interval '2 minutes',
  'workerd') as receipt from icp_claim;
select is((select receipt->>'inferenceConnectionRevision' from icp_started),
  (select inference_connection_revision::text from icp_trial), 'the trial starts with its exact pinned revision');

create temp table icp_live as
select (receipt#>>'{identity,trialId}')::uuid as trial_id, (receipt#>>'{identity,jobId}')::uuid as job_id,
  (receipt#>>'{identity,runId}')::uuid as run_id, (receipt#>>'{identity,attemptCount}')::integer as attempt_count
from icp_started;
select ok(public.arm_factory_benchmark_live_sandbox_binding(trial_id, job_id, run_id, attempt_count, repeat('7', 64),
  clock_timestamp() + interval '20 seconds'), 'the canary arms') from icp_live;
select ok(public.consume_factory_benchmark_live_sandbox_binding(repeat('7', 64), 'team_live', 'prj_live', 'sbx_icp_signed'),
  'the signed sandbox binds');
select is((public.open_factory_benchmark_replay_execution(t.workspace_id, t.factory_id, t.actor_user_id, t.id,
  t.task_revision_id, t.policy_revision_id, t.policy_digest, repeat('a', 64))).id, t.id, 'the replay opens')
from icp_trial t;
select ok(public.enable_factory_benchmark_live_inference(trial_id, job_id, run_id, attempt_count, 'sbx_icp_signed',
  repeat('b', 64), repeat('c', 64), repeat('a', 64)), 'inference is enabled') from icp_live;

select pg_temp.icp_mislabel('fixture-provider');
select is(public.begin_factory_benchmark_inference_request('team_live', 'prj_live', 'sbx_icp_signed', repeat('d', 64)),
  null::jsonb, 'the relay gets no permit for a connection of another provider');
select is((select count(*) from internal.factory_benchmark_inference_requests request
    join icp_live live on live.trial_id = request.trial_id), 0::bigint,
  'a refused permit reserves no inference request');
select pg_temp.icp_mislabel('openai');
create temp table icp_permit as
select public.begin_factory_benchmark_inference_request('team_live', 'prj_live', 'sbx_icp_signed', repeat('d', 64))
  as receipt;
select is((select receipt->>'providerId' from icp_permit), 'openai', 'the relay permit reports the connection provider');
select is((select receipt->>'encryptedApiKey' from icp_permit), 'synthetic-encrypted-key-openai',
  'the relay permit carries the pinned revision''s key');

-- A live freeze with only another provider's connection current has no
-- Workerd profile to pin.
select ok(public.revoke_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
  (current.receipt->>'id')::uuid), 'the qualified provider''s connection is revoked')
from live_scope scope cross join icp_current current;
select is(pg_temp.icp_connect('fixture-provider')->>'providerId', 'fixture-provider',
  'the second provider reconnects');
select throws_ok($$select pg_temp.icp_freeze(81)$$, 'PT422', 'A candidate lacks a current compatible capability check.',
  'a live matrix cannot freeze against another provider''s connection');
select throws_ok($$select pg_temp.icp_schedule(82, (select id from pg_temp.icp_active()))$$, 'PT422',
  'The pinned inference connection is unavailable.',
  'a current connection of another provider still cannot be pinned by a schedule');

-- Grants and access are unchanged.
select hasnt_function('public', 'configure_factory_benchmark_inference_connection',
  array['uuid','uuid','uuid','text','jsonb'], 'the provider-less configure overload is replaced');
select hasnt_function('public', 'read_factory_benchmark_inference_connection',
  array['uuid','uuid','uuid'], 'the provider-less read overload is replaced');
select ok(has_function_privilege('service_role', function_name, 'EXECUTE'),
  format('service_role can execute %s', function_name))
from unnest(array['public.configure_factory_benchmark_inference_connection(uuid,uuid,uuid,text,jsonb,text)',
  'public.read_factory_benchmark_inference_connection(uuid,uuid,uuid,text)',
  'public.begin_factory_benchmark_inference_request(text,text,text,text)']) function_name;
select ok(not has_function_privilege(role_name, function_name, 'EXECUTE'),
  format('%s cannot execute %s', role_name, function_name))
from unnest(array['public', 'anon', 'authenticated']) role_name
cross join unnest(array['public.configure_factory_benchmark_inference_connection(uuid,uuid,uuid,text,jsonb,text)',
  'public.read_factory_benchmark_inference_connection(uuid,uuid,uuid,text)',
  'public.begin_factory_benchmark_inference_request(text,text,text,text)']) function_name;
select ok(not has_table_privilege(role_name, 'internal.factory_benchmark_inference_connections', privilege),
  format('%s has no %s on inference connections', role_name, privilege))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(not has_column_privilege(role_name, 'internal.factory_benchmark_inference_connections', 'provider_id', privilege),
  format('%s has no %s on the connection provider', role_name, privilege))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['SELECT', 'INSERT', 'UPDATE']) privilege;
set local role service_role;
select throws_ok($$select provider_id from internal.factory_benchmark_inference_connections$$, '42501', null,
  'service_role cannot read connections directly');
reset role;
set local role authenticated;
select throws_ok($$select pg_temp.icp_read(null)$$, '42501', null,
  'authenticated cannot read a connection through the service function');
reset role;
set local request.jwt.claim.role = 'service_role';

select * from finish();
rollback;
