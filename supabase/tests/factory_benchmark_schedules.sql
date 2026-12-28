-- invariant-oracle: allow NoStrandedInProgress -- settles a benchmark trial by writing its run, job and trial rows directly
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\set benchmark_fixture_namespace 61800000
\ir fixtures/factory_benchmark_schedule.psql

create function pg_temp.freeze_schedule(p_slot integer, p_primary boolean default true)
returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment(scope.workspace_id, scope.factory_id, scope.owner_id,
    pg_temp.schedule_id(p_slot), suite.id, policy.id,
    pg_temp.experiment_configs(case when p_primary then array[43,44] else array[63] end, 'workerd'), 4, 31, 1000)
  from experiment_scope scope
  join experiment_suites suite using (is_default)
  join experiment_policies policy using (is_default)
  where scope.is_default = p_primary
$$;

select ok(
  not has_table_privilege('authenticated', 'public.factory_benchmark_schedules', 'SELECT')
  and not has_table_privilege('service_role', 'public.factory_benchmark_schedule_trials', 'INSERT')
  and not has_function_privilege('authenticated', 'public.reconcile_factory_benchmark_schedules(integer)', 'EXECUTE')
  and not has_function_privilege('service_role', 'internal.admit_factory_benchmark_trial(uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid)', 'EXECUTE'),
  'only scoped service operations can write schedules or bypass standalone admission internally');
select ok(
  has_function_privilege('service_role', procedure.oid, 'EXECUTE')
    and not has_function_privilege('authenticated', procedure.oid, 'EXECUTE'),
  'only the service configures a schedule, for the actor it names')
from pg_proc procedure where procedure.oid = 'public.configure_factory_benchmark_schedule'::regproc;
select is(pg_temp.freeze_schedule(80)->>'expectedTrialCount', '16', 'planned matrix includes ineligible cells');
select throws_ok($$select pg_temp.schedule_snapshot(80)$$, 'P0002', null, 'unconfigured experiment has no schedule');
select throws_ok($$select pg_temp.configure_schedule(80, p_actor => 2)$$, '42501', null, 'a factory reader cannot schedule');
select throws_ok($$select pg_temp.configure_schedule(80, p_runner => 'unsupported')$$, '22023', null,
  'the scheduler requires an explicitly selected supported execution adapter');
select throws_ok($$select pg_temp.configure_schedule(80, p_budget => 0.599999)$$, '22023', null,
  'a schedule must fit at least one execution estimate');
select throws_ok($$select pg_temp.configure_schedule(80, p_budget => 0.8999999)$$, '22023', null,
  'a cap cannot silently round from unsupported precision');
select throws_ok($$select pg_temp.configure_schedule(80, p_primary => false)$$, 'P0002', null,
  'the same workspace does not confer schedule access to a foreign factory experiment');
select is(pg_temp.configure_schedule(80)->>'eligibleTrialCount', '8', 'only eligible frozen cells enter the schedule');
select is(pg_temp.configure_schedule(80), pg_temp.schedule_snapshot(80), 'exact configure retry returns the same schedule');
select throws_ok($$select pg_temp.configure_schedule(80, p_max => 1)$$, 'PT409', null,
  'an exact experiment cannot acquire a second cap via configuration retry');
select throws_ok($$
  select public.admit_factory_benchmark_trial(scope.workspace_id, scope.factory_id, scope.owner_id,
    cell.trial_id, cell.task_revision_id, policy.id, policy.policy_digest, repeat('f',64), pg_temp.schedule_id(38))
  from experiment_scope scope join experiment_policies policy using (is_default)
  join public.factory_benchmark_experiment_trials cell on cell.factory_id = scope.factory_id
  where scope.is_default and cell.replay_eligibility = 'eligible' limit 1
$$, 'PT409', null, 'an old explicit trial API cannot skip a frozen cell reservation');

select pg_temp.freeze_schedule(81, false);
select is(pg_temp.configure_schedule(81, p_max => 1, p_primary => false)->>'maxAdmittedTrials', '1',
  'another factory in the same workspace has an independent schedule');
commit;

select extensions.dblink_connect('benchmark_admission_winner',
  coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
    'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('benchmark_admission_winner',
  'set statement_timeout = ''10s''; set request.jwt.claim.role = ''service_role''; begin');
select is((select admitted from extensions.dblink('benchmark_admission_winner',
  'select public.reconcile_factory_benchmark_schedules(1)') as isolated(admitted integer)), 1,
  'the first worker reserves and queues exactly one frozen cell');

begin;
set local request.jwt.claim.role = 'service_role';
select is(public.reconcile_factory_benchmark_schedules(10), 0,
  'a concurrent worker cannot reserve from the same experiment before the winner commits');
select is((select count(*) from public.factory_benchmark_schedule_trials where experiment_id = pg_temp.schedule_id(80)), 0::bigint,
  'no reservation or queued work is visible before the transaction commits');
commit;

select extensions.dblink_exec('benchmark_admission_winner', 'commit');
select extensions.dblink_exec('benchmark_admission_winner', 'begin');
select locked.id from extensions.dblink('benchmark_admission_winner', format(
  'select id from public.factories where id = %L for update', (select factory_id from experiment_scope where is_default)
)) as locked(id uuid);
set request.jwt.claim.role = 'service_role';
set statement_timeout = '5s';
select is(public.reconcile_factory_benchmark_schedules(10), 1,
  'one factory lock cannot stall reconciliation and admission for an independent factory');
reset statement_timeout;
reset request.jwt.claim.role;
select extensions.dblink_exec('benchmark_admission_winner', 'rollback');
select extensions.dblink_disconnect('benchmark_admission_winner');

begin;
set local request.jwt.claim.role = 'service_role';
select pg_temp.schedule_control(81, 'pause', false);
select is(public.reconcile_factory_benchmark_schedules(10), 0, 'retry respects outstanding capacity and the aggregate reserve');
select is(pg_temp.schedule_snapshot(80)->>'reservedUsd', '0.600000', 'the exact execution reserve is visible');
select ok((select candidate.model in ('gpt-5.5','gpt-5-mini') and candidate.worker_runtime = 'workerd'
  and trial.runner_revision = 'recorded-fixture-v1'
  from public.factory_benchmark_trials trial
  join public.factory_benchmark_experiment_trials cell on cell.trial_id = trial.id
  join public.factory_benchmark_experiment_candidates candidate on
    (candidate.workspace_id, candidate.factory_id, candidate.experiment_id, candidate.candidate_key) =
    (cell.workspace_id, cell.factory_id, cell.experiment_id, cell.candidate_key)
  where cell.experiment_id = pg_temp.schedule_id(80)),
  'the frozen planned model and runtime stay distinct from the recorded execution runner');
select is(pg_temp.schedule_control(80, 'pause')->>'state', 'paused', 'pause persists across worker reconciliation');
select is((select count(*) from public.claim_next_agent_job(true, 3)), 0::bigint, 'paused scheduled jobs cannot be claimed');
select is(pg_temp.schedule_control(80, 'resume')->>'queuedTrialCount', '1', 'resume keeps the same queued trial');

-- A newer production job must claim first, leaving benchmark work queued.
select revision from public.set_git_continuity_release(true,
  (select revision from internal.git_continuity_release_control where singleton), 'Scheduler production fairness fixture');
insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id)
select pg_temp.schedule_id(101), workspace_id, factory_id, 3, 'Production work',
  pg_temp.schedule_id(40), pg_temp.schedule_id(41) from experiment_scope where is_default;
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type)
values (pg_temp.schedule_id(102), pg_temp.schedule_id(11), pg_temp.schedule_id(101), pg_temp.schedule_id(41), 'review', 'manual_run');
select is((select id from public.claim_next_agent_job(true, 3)), pg_temp.schedule_id(102),
  'ready production claims precede older benchmark jobs');
select is((select count(*) from public.claim_next_worker_dispatch(true, 2, 4)), 0::bigint,
  'native dispatch preserves its final slot under benchmark backlog');
select is((select count(*) from public.claim_next_agent_job(true, 2)), 0::bigint,
  'benchmark dispatch preserves the final workspace slot');
select is((select job_id from public.claim_next_worker_dispatch(true, 3, 4)), (pg_temp.last_scheduled_trial(80)).job_id,
  'native dispatch can claim the exact frozen job when there is headroom');
select is((public.start_factory_benchmark_trial((pg_temp.last_scheduled_trial(80)).job_id, 2)).run_id, null::uuid,
  'a stale attempt cannot start even after the scheduler has admitted it');
select is((public.start_factory_benchmark_trial((pg_temp.last_scheduled_trial(80)).job_id, 1)).run_id,
  (pg_temp.last_scheduled_trial(80)).run_id, 'the exact attempt starts');
select ok((pg_temp.last_scheduled_trial(80)).deadline_at <= clock_timestamp() + interval '1 second',
  'the immutable matrix caps the run deadline');

-- A lower factory cap applies across simultaneously active schedules.
select pg_temp.freeze_schedule(83);
select pg_temp.configure_schedule(83, p_max => 1, p_cap => 1);
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'another schedule can queue independent work in the same factory');
select is((select count(*) from public.claim_next_agent_job(true, 4)), 0::bigint,
  'the running benchmark holds the effective factory slot shared by independent schedules');
select ok(public.cancel_factory_benchmark_trial(trial.workspace_id, trial.factory_id, trial.actor_user_id, trial.id, trial.run_id),
  'retiring the only trial leaves the one-slot schedule at its expansion cap')
from pg_temp.last_scheduled_trial(83) trial;
select ok(snapshot->>'state' = 'active' and snapshot->>'terminalTrialCount' = snapshot->>'maxAdmittedTrials',
  'an exhausted experiment keeps its active control state and terminal history')
from pg_temp.schedule_snapshot(83) snapshot;

-- Queued production that cannot claim yet (here its pinned sandbox provider is
-- mid-mutation) waits ahead of benchmarks. The sibling queue must stop refilling.
select is(pg_temp.schedule_control(81, 'resume', false)->>'queuedTrialCount', '1',
  'the independent factory can resume benchmark claims while the first factory has an active run');
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select pg_temp.schedule_id(146), prior.workspace_id, prior.factory_id, 1, fenced.body,
  encode(sha256(convert_to(fenced.body, 'UTF8')), 'hex'), prior.created_by
from public.factory_definition_revisions prior
cross join lateral (select jsonb_set(prior.definition_json::jsonb, '{sandboxProvider}', '"e2b"')::text as body) fenced
where prior.id = pg_temp.schedule_id(45);
insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id,
  factory_definition_provenance, factory_definition_revision_id, execute_pinned_definition, github_repository_id)
select pg_temp.schedule_id(103), workspace_id, factory_id, 4, 'Production work on a fenced sandbox',
  pg_temp.schedule_id(40), pg_temp.schedule_id(41), 'pinned', pg_temp.schedule_id(146), true, pg_temp.schedule_id(42)
from experiment_scope where is_default;
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type)
values (pg_temp.schedule_id(104), pg_temp.schedule_id(11), pg_temp.schedule_id(103), pg_temp.schedule_id(41), 'review', 'manual_run');
insert into public.workspace_sandbox_connection_mutations(workspace_id, provider)
values (pg_temp.schedule_id(11), 'e2b');
select is((select count(*) from public.claim_next_agent_job(true, 4)), 0::bigint,
  'queued production that cannot claim yet stops benchmarks refilling in the workspace');
delete from public.workspace_sandbox_connection_mutations where workspace_id = pg_temp.schedule_id(11);
update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where id = pg_temp.schedule_id(104);
select is(pg_temp.schedule_control(81, 'pause', false)->>'queuedTrialCount', '1', 'a paused sibling keeps its queued reservation');

select ok(result.accepted, 'paid usage survives a subsequent execution failure')
from pg_temp.last_scheduled_trial(80) trial
cross join lateral public.record_session_run_usage(trial.job_id, 1, trial.run_id, 12, 15, 'measured', 0.2, 'measured', null, false) result;
select ok(public.fail_factory_benchmark_trial(trial.id, trial.job_id, 1, trial.run_id, 'candidate_failed'),
  'the admitted execution fails within its exact attempt fence')
from pg_temp.last_scheduled_trial(80) trial;
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'recovery releases the unused reserve and advances to a distinct cell');
select is(pg_temp.schedule_snapshot(80)->>'executionSpentUsd', '0.200000', 'failed measured cost is charged exactly once');
select is(pg_temp.schedule_snapshot(80)->>'admittedTrialCount', '2', 'completed trial identity is not requeued');

select is((select id from public.claim_next_agent_job(true, 4)), (pg_temp.last_scheduled_trial(80)).job_id,
  'the subsequent admitted execution is claimable');
select is((public.start_factory_benchmark_trial((pg_temp.last_scheduled_trial(80)).job_id, 1)).run_id,
  (pg_temp.last_scheduled_trial(80)).run_id, 'subsequent exact execution starts');
select ok(public.fail_factory_benchmark_trial(trial.id, trial.job_id, 1, trial.run_id, 'sandbox_unavailable'),
  'the exact failed attempt can finish with unavailable cost')
from pg_temp.last_scheduled_trial(80) trial;
select is(public.reconcile_factory_benchmark_schedules(10), 0, 'unknown paid cost holds its reserve and blocks oversubscription');
select is(pg_temp.schedule_snapshot(80)->>'unavailableExecutionCount', '1', 'started unavailable usage stays explicit');
select is(pg_temp.schedule_snapshot(80)->>'reservedUsd', '0.600000', 'started unavailable usage keeps its full reserve');
select is(pg_temp.schedule_snapshot(80)->>'executionSpentUsd', '0.200000', 'reconciliation does not apply existing cost twice');

select is(pg_temp.schedule_control(81, 'cancel', false)->>'reservedUsd', '0', 'cancel releases never-started execution');
select ok((select cost_provenance = 'never_started' and actual_usd is null
  from public.factory_benchmark_schedule_trials where experiment_id = pg_temp.schedule_id(81)),
  'the never-started release remains distinct from a zero-dollar measured run');
select is(pg_temp.schedule_control(81, 'cancel', false)->>'terminalTrialCount', '1', 'cancel retry preserves terminal identity');
select throws_ok($$select pg_temp.schedule_control(81, 'resume', false)$$, 'PT409', null, 'canceled schedules cannot resume');
select is(public.reconcile_factory_benchmark_schedules(10), 0, 'maintenance cannot recreate canceled or exhausted cells');
select is(pg_temp.schedule_control(80, 'cancel')->>'admittedTrialCount', '2', 'cancel preserves admitted and frozen counts across recovery');
select is(pg_temp.schedule_snapshot(80)->>'reservedUsd', '0.600000', 'cancel preserves unknown holds from started failures');
select pg_temp.freeze_schedule(82);
select pg_temp.configure_schedule(82, p_budget => 0.7, p_execution => 0.2, p_max => 1, p_evaluation => 0.4);
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'a second experiment reserves its one permitted cell');
select is((select id from public.claim_next_agent_job(true, 4)), (pg_temp.last_scheduled_trial(82)).job_id,
  'the second experiment occupies its first factory slot');
select pg_temp.freeze_schedule(84);
select pg_temp.configure_schedule(84, p_max => 1);
select is(public.reconcile_factory_benchmark_schedules(10), 1, 'the sibling experiment queues a second trial in the factory');
select is((select id from public.claim_next_agent_job(true, 4)), (pg_temp.last_scheduled_trial(84)).job_id,
  'a completed one-slot schedule does not clamp active siblings with work to claim');
select pg_temp.schedule_control(84, 'cancel');
select (public.start_factory_benchmark_trial((pg_temp.last_scheduled_trial(82)).job_id, 1)).run_id;
select result.accepted from pg_temp.last_scheduled_trial(82) trial
cross join lateral public.record_session_run_usage(trial.job_id, 1, trial.run_id, 0, 0, 'measured', 0, 'measured', null, false) result;
update public.agent_runs set status = 'success', finished_at = clock_timestamp() where id = (pg_temp.last_scheduled_trial(82)).run_id;
update public.agent_jobs set status = 'success', finished_at = clock_timestamp() where id = (pg_temp.last_scheduled_trial(82)).job_id;
update public.factory_benchmark_trials set status = 'success', finished_at = clock_timestamp() where id = (pg_temp.last_scheduled_trial(82)).id;

select is(public.reconcile_factory_benchmark_evaluations(10), 0,
  'an unscored schedule cannot admit benchmark evaluations');

select * from finish();
rollback;
delete from public.workspaces where id = pg_temp.schedule_id(11);
delete from auth.users where id in (pg_temp.schedule_id(1), pg_temp.schedule_id(2));
