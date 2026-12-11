begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- Storage: nullable detail counts on every request and trial receipt.
select columns_are('internal', 'factory_benchmark_inference_requests', array['id','trial_id','request_digest',
  'expected_model','observed_model','status','input_tokens','output_tokens','started_at','finished_at',
  'cached_input_tokens','reasoning_output_tokens','model_pinning','observed_fingerprint','conflicting_model'], 'requests store cached-input and reasoning counts');
select col_is_null('internal', 'factory_benchmark_inference_requests', 'cached_input_tokens', 'a request cached count may be unknown');
select col_is_null('internal', 'factory_benchmark_inference_requests', 'reasoning_output_tokens', 'a request reasoning count may be unknown');
select col_is_null('internal', 'factory_benchmark_inference_receipts', 'cached_input_tokens', 'a trial cached total may be unknown');
select col_is_null('internal', 'factory_benchmark_inference_receipts', 'reasoning_output_tokens', 'a trial reasoning total may be unknown');
select col_type_is('internal', 'factory_benchmark_inference_receipts', 'cached_input_tokens', 'bigint', 'trial totals are bigint like input');
select col_type_is('internal', 'factory_benchmark_inference_receipts', 'reasoning_output_tokens', 'bigint', 'trial totals are bigint like output');

-- The settlement RPC is replaced, not overloaded, and stays service-only.
select is((select array_agg(oid::regprocedure::text) from pg_proc where proname = 'finish_factory_benchmark_inference_request'),
  array['finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)'],
  'one settlement signature exists, so PostgREST resolves calls with or without detail counts');
select ok(has_function_privilege('service_role',
  'public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('authenticated',
  'public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('anon',
  'public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)', 'EXECUTE'),
  'only the service role settles inference requests');

create function pg_temp.save_price(p_expected bigint, p_cached text) returns public.benchmark_model_price_revisions
language sql as $$
  select * from public.save_benchmark_model_price(pg_temp.live_id(11), pg_temp.live_id(1),
    'openai/gpt-4.1-2025-04-14', p_expected, '2.5', '10', 'Synthetic test price', p_cached);
$$;
create function pg_temp.freeze(p_slot integer) returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment_axes_with_evaluation(
    scope.workspace_id,scope.factory_id,scope.owner_id,pg_temp.live_id(p_slot),suite.id,policy.id,
    jsonb_build_array(
      jsonb_build_object('definitionRevisionId',pg_temp.live_id(101),'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd'),
      jsonb_build_object('definitionRevisionId',pg_temp.live_id(102),'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd')),
    2,211,120000,jsonb_build_object('scorerRevisionIds',(select jsonb_agg(id) from frontier_scorer),'budgetLimitUsd',20))
  from live_scope scope cross join live_suite suite cross join live_policy policy;
$$;
-- The fixture admits one comparison at a time: settle the previous one's
-- judge work before scheduling the next.
create function pg_temp.schedule(p_slot integer) returns void language sql as $$
  select public.reconcile_factory_benchmark_evaluations(100);
  select pg_temp.frontier_score();
  select null from (select public.configure_factory_benchmark_live_schedule(scope.workspace_id,scope.factory_id,
    pg_temp.live_id(p_slot),scope.owner_id,(key.receipt->>'id')::uuid,0.2,0.1,50,1,4)
  from live_scope scope cross join live_connection key) configured;
$$;

-- Each execution records its exact expected priced cost by trial. Position 1
-- records no execution dollars, so only its trials are priced.
create temp table expected_cost(trial_id uuid primary key, priced_usd numeric);
create function pg_temp.execute(p_requests jsonb, p_priced_usd numeric) returns uuid
language plpgsql as $$
declare
  receipt internal.factory_benchmark_inference_receipts;
  receipted_before uuid[];
begin
  -- The executed trial is the one trial that gains a receipt in this call.
  select coalesce(array_agg(existing.trial_id), '{}') into receipted_before
  from internal.factory_benchmark_inference_receipts existing;
  perform pg_temp.frontier_execute(p_unpriced_position => 1, p_requests => p_requests);
  select * into strict receipt from internal.factory_benchmark_inference_receipts created
  where created.trial_id <> all(receipted_before)
    and created.trial_id in (select trial.id from public.factory_benchmark_trials trial
      where trial.workspace_id = pg_temp.live_id(11));
  insert into expected_cost values (receipt.trial_id, p_priced_usd);
  return receipt.trial_id;
end;
$$;
create function pg_temp.receipt_usage(p_trial_id uuid) returns text language sql as $$
  select (receipt.request_count, receipt.unavailable_usage_count, receipt.input_tokens, receipt.output_tokens,
    receipt.cached_input_tokens, receipt.reasoning_output_tokens)::text
  from internal.factory_benchmark_inference_receipts receipt where receipt.trial_id = p_trial_id;
$$;
create function pg_temp.open_request(p_trial_id uuid) returns uuid language sql as $$
  select id from internal.factory_benchmark_inference_requests
  where trial_id = p_trial_id and status = 'unavailable' and input_tokens is null;
$$;
create function pg_temp.facts(p_slot integer) returns table(trial_id uuid, comparison_position integer, cost_state text,
  priced_usd numeric) language sql as $$
  select fact.trial_id, candidate.comparison_position, fact.cost_state, fact.priced_usd
  from live_scope scope
  cross join lateral internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,scope.factory_id,
    pg_temp.live_id(p_slot),null,null) fact
  join public.factory_benchmark_experiment_candidates candidate
    on (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
      (scope.workspace_id,scope.factory_id,pg_temp.live_id(p_slot),fact.candidate_key);
$$;

update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';

-- A price with a distinct cached-input rate: input $2.50/M, cached $1.25/M, output $10/M.
select pg_temp.save_price(0, '1.25');

-- Every request reports both details. Two requests: 40 in (16 cached) / 12 out
-- (5 reasoning), and 30 in (0 cached) / 8 out (0 reasoning). The trial has 70
-- input with 16 cached and 20 output with 5 reasoning:
-- (54 x 2.5 + 16 x 1.25 + 20 x 10) / 1,000,000 = $0.000355.
select pg_temp.freeze(80);
select pg_temp.schedule(80);
create temp table all_reported as select pg_temp.execute(
  '[{"status":"completed","input":40,"output":12,"cached":16,"reasoning":5},
    {"status":"completed","input":30,"output":8,"cached":0,"reasoning":0}]', 0.000355) as trial_id
  from generate_series(1,4);
select is((select array_agg(distinct pg_temp.receipt_usage(trial_id)) from all_reported),
  array['(2,0,70,20,16,5)'], 'a trial total sums detail counts when every request reported them, keeping explicit zeroes');
select is((select array_agg(distinct (request.cached_input_tokens, request.reasoning_output_tokens)::text
    order by (request.cached_input_tokens, request.reasoning_output_tokens)::text)
  from internal.factory_benchmark_inference_requests request join all_reported receipt using (trial_id)),
  array['(0,0)','(16,5)'], 'each request keeps its reported cached and reasoning counts, zero included');

-- Aggregation with unknown details, and late usage from a closed request.
select pg_temp.freeze(81);
select pg_temp.schedule(81);
-- One request has no details: the totals are unknown and every input token
-- prices at the input rate: (70 x 2.5 + 20 x 10) / 1,000,000 = $0.000375.
select is(pg_temp.receipt_usage(pg_temp.execute(
  '[{"status":"completed","input":40,"output":12,"cached":16,"reasoning":5},
    {"status":"completed","input":30,"output":8}]', 0.000375)),
  '(2,0,70,20,,)', 'one request without details leaves both trial totals unknown, never zero');
-- The fixture's default request settles with the five arguments an older app
-- sends: exactly today's cost, (40 x 2.5 + 12 x 10) / 1,000,000 = $0.00022.
select is(pg_temp.receipt_usage(pg_temp.execute(null, 0.00022)),
  '(1,0,40,12,,)', 'a request settled without the new arguments keeps unknown totals');
-- A request closed without usage has no details until its late usage arrives.
create temp table late_reported as select pg_temp.execute(
  '[{"status":"completed","input":40,"output":12,"cached":16,"reasoning":5},{"status":"open"}]', 0.000355) as trial_id;
select is(pg_temp.receipt_usage((select trial_id from late_reported)), '(2,1,40,12,,)',
  'a request without usage leaves detail totals unknown');
select ok((select cost_state <> 'priced' and priced_usd is null from pg_temp.facts(81)
  where trial_id = (select trial_id from late_reported)), 'partial usage is never priced');
-- Inconsistent detail counts are rejected against this real open request and
-- leave the request and its trial receipt untouched.
create temp table open_late as
select request.id, to_jsonb(request) as request_before, pg_temp.receipt_usage(request.trial_id) as receipt_before
from internal.factory_benchmark_inference_requests request
where request.id = pg_temp.open_request((select trial_id from late_reported));
select is((select count(*) from open_late), 1::bigint, 'the late trial has exactly one open request');
create function pg_temp.reject_details(p_input integer, p_output integer, p_cached integer, p_reasoning integer)
returns boolean language plpgsql as $$
declare
  settled boolean;
begin
  -- Settle in one statement and read the rows in the next, so the comparison
  -- sees whatever the call wrote.
  select public.finish_factory_benchmark_inference_request(open_late.id,'failed','gpt-4.1-2025-04-14',
    p_input,p_output,p_cached,p_reasoning) into strict settled from open_late;
  return settled = false
    and (select to_jsonb(request) = open_late.request_before
      and pg_temp.receipt_usage(request.trial_id) = open_late.receipt_before
      from internal.factory_benchmark_inference_requests request join open_late on open_late.id = request.id);
end;
$$;
select ok(pg_temp.reject_details(10,4,11,null), 'more cached than input tokens is rejected');
select ok(pg_temp.reject_details(10,4,null,5), 'more reasoning than output tokens is rejected');
select ok(pg_temp.reject_details(10,4,-1,null), 'a negative cached count is rejected');
select ok(pg_temp.reject_details(10,4,null,-1), 'a negative reasoning count is rejected');
select ok(pg_temp.reject_details(null,null,0,null), 'a cached count without the token pair is rejected');
select ok(pg_temp.reject_details(null,null,null,0), 'a reasoning count without the token pair is rejected');
-- Control: the same request settles with valid details.
select is(public.finish_factory_benchmark_inference_request((select id from open_late),
  'failed','gpt-4.1-2025-04-14',30,8,0,3), true, 'late usage settles with detail counts');
select is((select (request.input_tokens, request.output_tokens, request.cached_input_tokens,
    request.reasoning_output_tokens)::text
  from internal.factory_benchmark_inference_requests request where request.id = (select id from open_late)),
  '(30,8,0,3)', 'the open request that refused invalid details records the valid ones');
select is(pg_temp.receipt_usage((select trial_id from late_reported)), '(2,0,70,20,16,8)',
  'late usage completes the trial totals once every request reported details');
select is((select (input_tokens, output_tokens, token_provenance)::text from public.agent_runs
  where id = (select run_id from public.factory_benchmark_trials where id = (select trial_id from late_reported))),
  '(70,20,measured)', 'late usage still completes the measured run usage');
select is(public.finish_factory_benchmark_inference_request(
  (select id from internal.factory_benchmark_inference_requests where trial_id = (select trial_id from late_reported) and input_tokens = 30),
  'failed','gpt-4.1-2025-04-14',30,8,0,3), true, 'an identical late retry is idempotent');
select is(public.finish_factory_benchmark_inference_request(
  (select id from internal.factory_benchmark_inference_requests where trial_id = (select trial_id from late_reported) and input_tokens = 30),
  'failed','gpt-4.1-2025-04-14',30,8,1,3), false, 'a retry with different detail counts is not accepted');
select is(pg_temp.receipt_usage((select trial_id from late_reported)), '(2,0,70,20,16,8)',
  'a rejected retry changes nothing');
-- Late usage cannot complete detail totals another request never reported.
create temp table late_unreported as select pg_temp.execute(
  '[{"status":"completed","input":40,"output":12},{"status":"open"}]', 0.000375) as trial_id;
select is(public.finish_factory_benchmark_inference_request(pg_temp.open_request((select trial_id from late_unreported)),
  'failed','gpt-4.1-2025-04-14',30,8,10,2), true, 'late usage with details settles');
select is(pg_temp.receipt_usage((select trial_id from late_unreported)), '(2,0,70,20,,)',
  'late details do not fill totals another request left unknown');

-- A price without a cached rate prices cached input at the input rate:
-- (70 x 2.5 + 20 x 10) / 1,000,000 = $0.000375.
select pg_temp.save_price(1, null);
select pg_temp.freeze(82);
select pg_temp.schedule(82);
select pg_temp.execute('[{"status":"completed","input":40,"output":12,"cached":16,"reasoning":5},
  {"status":"completed","input":30,"output":8,"cached":0,"reasoning":0}]', 0.000375) from generate_series(1,4);

-- Priced cost is exact for every priced trial; measured trials stay measured.
select is((select count(*) from generate_series(80,82) slot cross join lateral pg_temp.facts(slot) fact
  where fact.comparison_position = 1), 6::bigint, 'six trials are priced across the three comparisons');
select is_empty($$select fact.trial_id, fact.cost_state, fact.priced_usd, expected.priced_usd
  from generate_series(80,82) slot cross join lateral pg_temp.facts(slot) fact join expected_cost expected using (trial_id)
  where fact.comparison_position = 1 and (fact.cost_state <> 'priced' or fact.priced_usd is distinct from expected.priced_usd)$$,
  'each priced trial costs exactly its hand-computed amount');
select is((select array_agg(distinct trim_scale(fact.priced_usd)::text) from pg_temp.facts(80) fact where fact.comparison_position = 1),
  array['0.000355'], 'reported cached input prices at the cached rate');
select is((select array_agg(distinct trim_scale(fact.priced_usd)::text) from pg_temp.facts(82) fact where fact.comparison_position = 1),
  array['0.000375'], 'without a cached rate cached input prices at the input rate');
select is_empty($$select 1 from generate_series(80,82) slot cross join lateral pg_temp.facts(slot) fact
  where fact.comparison_position = 2 and (fact.cost_state <> 'measured' or fact.priced_usd is not null)$$,
  'measured execution dollars are never replaced by a priced amount');

-- The frontier uses a cached count only for exactly the token totals it prices.
create temp table guarded as select trial_id from pg_temp.facts(80) where comparison_position = 1 limit 1;
update public.agent_runs set input_tokens = 10
where id = (select run_id from public.factory_benchmark_trials where id = (select trial_id from guarded));
select is((select priced_usd from pg_temp.facts(80) where trial_id = (select trial_id from guarded)), 0.000225,
  'a cached count from different totals is ignored rather than mispriced: (10 x 2.5 + 20 x 10) / 1,000,000');

-- Constraints: unknown is null, never a partial or inconsistent count.
create temp table sample_request as
select request.id, request.trial_id from internal.factory_benchmark_inference_requests request
join all_reported using (trial_id) where request.cached_input_tokens = 16 limit 1;
select throws_ok($$update internal.factory_benchmark_inference_requests set cached_input_tokens = 41
  where id = (select id from sample_request)$$, '23514', null, 'a request cannot cache more than its input');
select throws_ok($$update internal.factory_benchmark_inference_requests set reasoning_output_tokens = 13
  where id = (select id from sample_request)$$, '23514', null, 'a request cannot reason more than its output');
select throws_ok($$update internal.factory_benchmark_inference_requests set cached_input_tokens = -1
  where id = (select id from sample_request)$$, '23514', null, 'a request cached count is non-negative');
select throws_ok($$update internal.factory_benchmark_inference_requests set reasoning_output_tokens = -1
  where id = (select id from sample_request)$$, '23514', null, 'a request reasoning count is non-negative');
select throws_ok($$update internal.factory_benchmark_inference_requests
  set input_tokens = null, output_tokens = null where id = (select id from sample_request)$$, '23514', null,
  'detail counts cannot outlive the token pair');
select throws_ok($$update internal.factory_benchmark_inference_receipts set cached_input_tokens = 71
  where trial_id = (select trial_id from sample_request)$$, '23514', null, 'a trial cannot cache more than its input');
select throws_ok($$update internal.factory_benchmark_inference_receipts set reasoning_output_tokens = 21
  where trial_id = (select trial_id from sample_request)$$, '23514', null, 'a trial cannot reason more than its output');
select throws_ok($$update internal.factory_benchmark_inference_receipts set cached_input_tokens = -1
  where trial_id = (select trial_id from sample_request)$$, '23514', null, 'a trial cached total is non-negative');
select throws_ok($$update internal.factory_benchmark_inference_receipts set unavailable_usage_count = 1
  where trial_id = (select trial_id from sample_request)$$, '23514', null,
  'a trial with a request lacking usage cannot claim detail totals');

select * from finish();
rollback;
