begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
-- Count PL/pgSQL calls made in this transaction, so the test can prove which
-- internal pass ran. pg_stat_xact_user_functions reports only this transaction.
set local track_functions = 'pl';

create function pg_temp.pass_calls(p_name text) returns bigint language sql as $$
  select coalesce((select calls from pg_stat_xact_user_functions
    where schemaname = 'internal' and funcname = p_name), 0);
$$;
create temp table pass_baseline(name text primary key, calls bigint);
grant select, insert, delete on pass_baseline to service_role;
create function pg_temp.mark_passes() returns void language sql as $$
  delete from pass_baseline;
  insert into pass_baseline select name, pg_temp.pass_calls(name)
  from unnest(array['cancel_factory_benchmark_evaluation_jobs', 'reconcile_factory_benchmark_evaluations']) name;
$$;
-- Report which internal passes ran since the last mark_passes() call.
create function pg_temp.passes_since_mark() returns text language sql as $$
  select concat_ws(',',
    case when pg_temp.pass_calls('cancel_factory_benchmark_evaluation_jobs') >
      (select calls from pass_baseline where name = 'cancel_factory_benchmark_evaluation_jobs') then 'cancel' end,
    case when pg_temp.pass_calls('reconcile_factory_benchmark_evaluations') >
      (select calls from pass_baseline where name = 'reconcile_factory_benchmark_evaluations') then 'admit' end);
$$;

-- The public contract does not change.
select is((select array_agg(oid::regprocedure::text) from pg_proc where proname = 'reconcile_factory_benchmark_evaluations'
    and pronamespace = 'public'::regnamespace),
  array['reconcile_factory_benchmark_evaluations(integer)'], 'one public reconcile signature exists');
select function_returns('public', 'reconcile_factory_benchmark_evaluations', array['integer'], 'integer',
  'the reconcile RPC still returns the admitted count');
select is_definer('public', 'reconcile_factory_benchmark_evaluations', array['integer'],
  'the reconcile RPC still runs as its owner');
select is((select proconfig from pg_proc where oid = 'public.reconcile_factory_benchmark_evaluations(integer)'::regprocedure),
  array['search_path=""'], 'the reconcile RPC still pins an empty search_path');
select is((select proconfig from pg_proc where oid = 'internal.reconcile_factory_benchmark_evaluations(integer)'::regprocedure),
  array['search_path=""', 'lock_timeout=100ms'], 'the admission pass keeps its bounded lock wait');
select ok(has_function_privilege('service_role', 'public.reconcile_factory_benchmark_evaluations(integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.reconcile_factory_benchmark_evaluations(integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.reconcile_factory_benchmark_evaluations(integer)', 'EXECUTE'),
  'only the service role can reconcile benchmark evaluations');
select ok(not has_function_privilege('service_role', 'internal.reconcile_factory_benchmark_evaluations(integer)', 'EXECUTE')
  and not has_function_privilege('service_role', 'internal.cancel_factory_benchmark_evaluation_jobs(integer)', 'EXECUTE'),
  'the internal passes stay private');

-- Non-service callers are rejected before any guard runs.
set local role authenticated;
select throws_ok($$select public.reconcile_factory_benchmark_evaluations(25)$$, '42501', null,
  'a signed-in browser cannot reconcile benchmark evaluations');
reset role;
set local role anon;
select throws_ok($$select public.reconcile_factory_benchmark_evaluations(25)$$, '42501', null,
  'an anonymous caller cannot reconcile benchmark evaluations');
reset role;

-- With no schedule, the RPC returns without running either internal pass.
select is((select count(*) from public.factory_benchmark_schedules), 0::bigint, 'the test starts with no benchmark schedule');
set local role service_role;
select pg_temp.mark_passes();
select is(public.reconcile_factory_benchmark_evaluations(25), 0, 'no schedule admits nothing');
select is(pg_temp.passes_since_mark(), '', 'no schedule skips both the cancel and admission passes');

-- Argument validation runs before the early return.
select throws_ok($$select public.reconcile_factory_benchmark_evaluations(0)$$, '22023',
  'Invalid benchmark evaluation batch size.', 'an empty batch is still rejected when idle');
select throws_ok($$select public.reconcile_factory_benchmark_evaluations(101)$$, '22023',
  'Invalid benchmark evaluation batch size.', 'an oversized batch is still rejected when idle');
select throws_ok($$select public.reconcile_factory_benchmark_evaluations(null)$$, '22023',
  'Invalid benchmark evaluation batch size.', 'a null batch is still rejected when idle');
reset role;

\ir fixtures/factory_benchmark_frontier.psql

update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';
select public.freeze_factory_benchmark_experiment_axes_with_evaluation(
  scope.workspace_id, scope.factory_id, scope.owner_id, pg_temp.live_id(81), suite.id, policy.id,
  jsonb_build_array(
    jsonb_build_object('definitionRevisionId', pg_temp.live_id(101), 'qualificationId', pg_temp.live_id(51), 'workerRuntime', 'workerd'),
    jsonb_build_object('definitionRevisionId', pg_temp.live_id(102), 'qualificationId', pg_temp.live_id(51), 'workerRuntime', 'workerd')),
  2, 211, 120000, jsonb_build_object('scorerRevisionIds', (select jsonb_agg(id) from frontier_scorer), 'budgetLimitUsd', 20))
from live_scope scope cross join live_suite suite cross join live_policy policy;
select public.configure_factory_benchmark_live_schedule(scope.workspace_id, scope.factory_id, pg_temp.live_id(81),
  scope.owner_id, (key.receipt->>'id')::uuid, 0.2, 0.1, 50, 1, 4)
from live_scope scope cross join live_connection key;
create function pg_temp.control(p_action text) returns text language sql as $$
  select public.control_factory_benchmark_schedule(workspace_id, factory_id, pg_temp.live_id(81), owner_id, p_action)->>'state'
  from live_scope;
$$;
create function pg_temp.jobs(p_status text) returns bigint language sql as $$
  select count(*) from public.factory_evaluation_jobs job
  join public.factory_scorer_sample_receipts sample on sample.id = job.sample_receipt_id
  join public.factory_benchmark_schedule_trials trial on trial.trial_id = sample.benchmark_trial_id
  where trial.experiment_id = pg_temp.live_id(81) and job.status = p_status;
$$;

-- An active schedule still runs the admission pass, even before it has outputs.
select pg_temp.mark_passes();
select is(public.reconcile_factory_benchmark_evaluations(100), 0, 'an active schedule without outputs admits nothing');
select is(pg_temp.passes_since_mark(), 'admit', 'an active schedule runs only the admission pass');

select pg_temp.frontier_execute() from generate_series(1, 4);

-- A paused schedule has no work in either pass.
select is(pg_temp.control('pause'), 'paused', 'the schedule pauses');
select pg_temp.mark_passes();
select is(public.reconcile_factory_benchmark_evaluations(100), 0, 'a paused schedule admits none of its ready outputs');
select is(pg_temp.passes_since_mark(), '', 'a paused schedule skips both passes');
select is((select count(*) from public.factory_scorer_sample_receipts sample
  join public.factory_benchmark_schedule_trials trial on trial.trial_id = sample.benchmark_trial_id
  where trial.experiment_id = pg_temp.live_id(81)), 0::bigint, 'a paused schedule records no samples');

-- Resuming admits exactly the outputs the admission pass admitted before.
select is(pg_temp.control('resume'), 'active', 'the schedule resumes');
select pg_temp.mark_passes();
select is(public.reconcile_factory_benchmark_evaluations(100), 4, 'the resumed schedule admits its four exact outputs');
select is(pg_temp.passes_since_mark(), 'admit', 'admission still runs through the internal pass');
select is(pg_temp.jobs('queued'), 4::bigint, 'each admitted output queues one evaluation job');
select is(public.reconcile_factory_benchmark_evaluations(100), 0, 'admission stays idempotent');

-- Cancellation still runs the cancel pass with the caller's batch size.
select is(pg_temp.control('cancel'), 'canceled', 'the schedule cancels');
select is(pg_temp.jobs('queued'), 4::bigint, 'cancellation leaves evaluation jobs for maintenance');
select pg_temp.mark_passes();
select is(public.reconcile_factory_benchmark_evaluations(1), 0, 'a canceled schedule admits nothing');
select is(pg_temp.passes_since_mark(), 'cancel', 'a canceled schedule runs only the cancel pass');
select is(pg_temp.jobs('canceled'), 1::bigint, 'the cancel pass honors the batch size');
select is(public.reconcile_factory_benchmark_evaluations(100), 0, 'a later pass admits nothing');
select is(pg_temp.jobs('canceled'), 4::bigint, 'a later pass cancels the remaining queued jobs');
select is(pg_temp.jobs('queued'), 0::bigint, 'no queued evaluation job survives cancellation');

select * from finish();
rollback;
