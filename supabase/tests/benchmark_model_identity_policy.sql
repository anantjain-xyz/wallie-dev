begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- The model identity policy: OpenAI is pinned, and a provider-unpinned provider
-- records which model and fingerprint each request reported.

-- Registry: where the served model is read and whether the provider pins it.
select col_not_null('internal', 'benchmark_inference_providers', 'observed_model_source',
  'every provider states where its served model is read');
select col_not_null('internal', 'benchmark_inference_providers', 'model_pinning',
  'every provider states whether its model ids are pinned');

-- Rows that exist only inside this test transaction, as the table owner.
select lives_ok($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, observed_model_source, model_pinning)
  values ('fixture-unpinned', 'fixture-unpinned-v1', '^fixture-[a-z]+$', 'model+fingerprint', 'provider-unpinned'),
    ('fixture-versioned', 'fixture-versioned-v1', '^fv-[0-9]+$', 'modelVersion', 'pinned')$$,
  'the registry holds every observed model source and pinning mode the later providers need');
select throws_ok($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, observed_model_source)
  values ('fixture-bad-source', 'fixture-bad-source-v1', '^x$', 'response.id')$$,
  '23514', null, 'an unknown observed model source is refused');
select throws_ok($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, model_pinning)
  values ('fixture-bad-pinning', 'fixture-bad-pinning-v1', '^x$', 'floating')$$,
  '23514', null, 'an unknown pinning mode is refused');
select results_eq(
  $$select internal.benchmark_inference_model_key_pinning(model_key)
    from (values (1, 'openai/gpt-4.1-2025-04-14'), (2, 'fixture-unpinned/fixture-chat'),
      (3, 'fixture-versioned/fv-1'), (4, 'deepseek/deepseek-chat'), (5, 'openai'), (6, null)) input(seq, model_key)
    order by seq$$,
  $$values ('pinned'::text), ('provider-unpinned'), ('pinned'), (null), (null), (null)$$,
  'a canonical model key resolves to its provider''s pinning');
select ok(not has_function_privilege(role_name, function_name, 'EXECUTE'),
  format('%s cannot execute %s', role_name, function_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['internal.benchmark_inference_model_key_pinning(text)',
  'internal.factory_benchmark_trial_reported_identity(uuid)',
  'internal.factory_benchmark_trial_identity_keys(uuid)']) function_name;

-- Shared helpers.
create function pg_temp.freeze(p_slot integer, p_definitions integer[], p_repetitions integer) returns jsonb
language sql as $$
  with pinned as (
    select jsonb_agg(jsonb_build_object('definitionRevisionId',pg_temp.live_id(revision.slot),
      'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd') order by revision.position) as candidates
    from unnest(p_definitions) with ordinality revision(slot,position)
  )
  select public.freeze_factory_benchmark_experiment_axes_with_evaluation(
    scope.workspace_id,scope.factory_id,scope.owner_id,pg_temp.live_id(p_slot),suite.id,policy.id,
    pinned.candidates,p_repetitions,211,120000,
    jsonb_build_object('scorerRevisionIds',(select jsonb_agg(id) from frontier_scorer),'budgetLimitUsd',20))
  from live_scope scope cross join live_suite suite cross join live_policy policy cross join pinned;
$$;
create function pg_temp.configure(p_slot integer, p_cap integer) returns jsonb language sql as $$
  select public.configure_factory_benchmark_live_schedule(scope.workspace_id,scope.factory_id,pg_temp.live_id(p_slot),
    scope.owner_id,(key.receipt->>'id')::uuid,0.2,0.1,50,1,p_cap)
  from live_scope scope cross join live_connection key;
$$;
create function pg_temp.frontier(p_slot integer, p_stage text default null) returns jsonb language sql as $$
  select internal.factory_benchmark_frontier(workspace_id,factory_id,pg_temp.live_id(p_slot),owner_id,
    null,null,50,8000,2,p_stage)
  from live_scope;
$$;
create function pg_temp.item(p_slot integer, p_position integer) returns jsonb language sql as $$
  select item from jsonb_array_elements(pg_temp.frontier(p_slot)->'items') item
  where (item->>'position')::integer = p_position;
$$;
create function pg_temp.candidate_key(p_slot integer, p_position integer) returns text language sql as $$
  select candidate_key from public.factory_benchmark_experiment_candidates
  where experiment_id = pg_temp.live_id(p_slot) and comparison_position = p_position;
$$;
create function pg_temp.evidence(p_slot integer, p_position integer, p_stage text default null) returns text
language sql as $$
  select internal.factory_model_routing_evidence_reason(workspace_id,factory_id,pg_temp.live_id(p_slot),
    pg_temp.candidate_key(p_slot,p_position),null,
    '{"qualityFloorBps":0,"minResolvedTrials":2,"maxMeanCostUsd":null,"maxLatencyMs":null,"minConfidenceBps":null}',p_stage)
  from live_scope;
$$;

update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';

-- A complete OpenAI comparison: five candidates, five
-- repetitions, with failures, a timeout, a missing cost and a judge retry.
select is(pg_temp.freeze(80,array[101,102,103,104,105],5)->>'expectedTrialCount','25','the pinned comparison freezes');
select pg_temp.configure(80,25);
select pg_temp.frontier_execute() from generate_series(1,25);
select is(public.reconcile_factory_benchmark_evaluations(100),23,'the pinned comparison admits its scores');
select pg_temp.frontier_score();

select is_empty($$select request.id from internal.factory_benchmark_inference_requests request
    join public.factory_benchmark_experiment_trials cell on cell.trial_id = request.trial_id
    where cell.experiment_id = pg_temp.live_id(80)
      and (request.model_pinning, request.observed_fingerprint) is distinct from ('pinned', null)$$,
  'pinned requests record their policy and no fingerprint');
select is_empty($$select receipt.id from internal.factory_benchmark_inference_receipts receipt
    join public.factory_benchmark_experiment_trials cell on cell.trial_id = receipt.trial_id
    where cell.experiment_id = pg_temp.live_id(80)
      and (receipt.model_pinning, receipt.reported_identity, receipt.observed_fingerprint) is distinct from
        ('pinned', 'single', null)$$,
  'pinned receipts have one identity and no fingerprint');

select is((select count(*) from live_scope scope cross join lateral
    internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(80),
      (select id from frontier_scorer),null) fact where fact.comparable), 25::bigint,
  'every pinned trial is comparable');
select is_empty($$select item from jsonb_array_elements(pg_temp.frontier(80)->'items') item
    where item ? 'modelIdentity' or item->'exclusions' ? 'model_identity_changed'$$,
  'pinned items carry no identity object and no identity exclusion');

-- The write path. One running OpenAI trial; each script runs in a
-- subtransaction, records what it saw, and rolls back.
select pg_temp.freeze(84,array[101,102],1);
select pg_temp.configure(84,1);
create function pg_temp.open_live_trial() returns table(trial_id uuid, job_id uuid, run_id uuid, attempt_count integer,
  sandbox_id text) language plpgsql as $$
declare
  dispatch record;
  claim jsonb;
  trial public.factory_benchmark_trials;
  nonce text;
begin
  if public.reconcile_factory_benchmark_schedules(10) is distinct from 1 then raise exception 'Expected one trial.'; end if;
  select * into strict dispatch from public.claim_next_worker_dispatch(true,10,3,1800000);
  if not public.begin_worker_dispatch(dispatch.job_id,dispatch.attempt_count,dispatch.workflow_id)
  then raise exception 'Could not begin the dispatch.'; end if;
  claim := public.start_factory_benchmark_live_trial(dispatch.job_id,dispatch.attempt_count,
    clock_timestamp()+interval '2 minutes','workerd');
  select * into strict trial from public.factory_benchmark_trials where id = (claim#>>'{identity,trialId}')::uuid;
  nonce := encode(sha256(convert_to('identity-' || trial.id::text,'UTF8')),'hex');
  sandbox_id := 'sbx_identity_' || replace(trial.id::text,'-','');
  if not public.arm_factory_benchmark_live_sandbox_binding(trial.id,trial.job_id,trial.run_id,trial.attempt_count,nonce,
      clock_timestamp()+interval '20 seconds')
    or not public.consume_factory_benchmark_live_sandbox_binding(nonce,'team_live','prj_live',sandbox_id)
  then raise exception 'Could not bind the sandbox.'; end if;
  perform public.open_factory_benchmark_replay_execution(trial.workspace_id,trial.factory_id,trial.actor_user_id,
    trial.id,trial.task_revision_id,trial.policy_revision_id,trial.policy_digest,repeat('a',64));
  if not public.enable_factory_benchmark_live_inference(trial.id,trial.job_id,trial.run_id,trial.attempt_count,sandbox_id,
    repeat('b',64),repeat('c',64),repeat('a',64)) then raise exception 'Could not enable inference.'; end if;
  return query select trial.id,trial.job_id,trial.run_id,trial.attempt_count,sandbox_id;
end;
$$;
create temp table live_trial as select * from pg_temp.open_live_trial();

create function pg_temp.begin_request() returns jsonb language sql as $$
  select public.begin_factory_benchmark_inference_request('team_live','prj_live',live.sandbox_id,repeat('d',64))
  from live_trial live;
$$;
create function pg_temp.settle(p_request uuid, p_status text, p_model text,
  p_input integer default null, p_output integer default null, p_cached integer default null,
  p_reasoning integer default null) returns boolean language sql as $$
  select public.finish_factory_benchmark_inference_request(p_request,p_status,p_model,p_input,p_output,p_cached,p_reasoning);
$$;
create function pg_temp.close() returns jsonb language sql as $$
  select public.close_factory_benchmark_live_inference(live.trial_id,live.job_id,live.run_id,live.attempt_count)
  from live_trial live;
$$;
-- The observable state, without generated ids and clock times.
create function pg_temp.settlement_state(p_requests uuid[]) returns jsonb language sql as $$
  select jsonb_build_object(
    'requests',(select jsonb_agg(jsonb_build_object('ordinal',array_position(p_requests,request.id),
        'status',request.status,'expected',request.expected_model,'observed',request.observed_model,
        'input',request.input_tokens,'output',request.output_tokens,'cached',request.cached_input_tokens,
        'reasoning',request.reasoning_output_tokens,'finished',request.finished_at is not null)
      order by array_position(p_requests,request.id))
      from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)),
    'receipt',(select to_jsonb(receipt) - array['id','trial_id','created_at','model_pinning','observed_fingerprint',
        'reported_identity']
      from internal.factory_benchmark_inference_receipts receipt join live_trial live using (trial_id)),
    'run',(select jsonb_build_object('input',run.input_tokens,'output',run.output_tokens,'provenance',run.token_provenance)
      from public.agent_runs run join live_trial live on live.run_id = run.id));
$$;
create function pg_temp.pinned_script() returns jsonb language plpgsql as $$
declare
  permits jsonb := '[]';
  ids uuid[] := '{}';
  results jsonb := '[]';
  closed jsonb := '[]';
  saved jsonb;
  permit jsonb;
begin
  begin
    for i in 1..5 loop
      permit := pg_temp.begin_request();
      ids := ids || (permit->>'requestId')::uuid;
      permits := permits || (permit - 'requestId' - 'deadlineAt' || jsonb_build_object('trialDeadline',
        (select trial.deadline_at = (permit->>'deadlineAt')::timestamptz
          from public.factory_benchmark_trials trial join live_trial live on live.trial_id = trial.id)));
    end loop;
    results := results || jsonb_build_array(
      pg_temp.settle(ids[1],'completed','gpt-4.1-2025-04-14',40,12,16,5),
      pg_temp.settle(ids[1],'completed','gpt-4.1-2025-04-14',40,12,16,5),
      pg_temp.settle(ids[1],'completed','gpt-5-2025-08-07',40,12,16,5),
      pg_temp.settle(ids[2],'completed','gpt-5-2025-08-07',10,4),
      pg_temp.settle(ids[2],'completed',null,10,4),
      pg_temp.settle(ids[2],'failed','gpt-5-2025-08-07',10,4),
      pg_temp.settle(ids[2],'failed','gpt-4.1-2025-04-14',10,4),
      pg_temp.settle(ids[3],'unavailable',null),
      pg_temp.settle(ids[3],'weird',null),
      pg_temp.settle(ids[4],'completed','gpt-4.1-2025-04-14',10,4,11,null),
      pg_temp.settle(ids[4],'failed',repeat('g',201),10,4));
    closed := closed || pg_temp.close() || pg_temp.close();
    results := results || jsonb_build_array(
      pg_temp.settle(ids[5],'failed','gpt-4.1-2025-04-14',30,8,0,3),
      pg_temp.settle(ids[5],'failed','gpt-4.1-2025-04-14',30,8,0,3),
      pg_temp.settle(ids[5],'failed','gpt-4.1-2025-04-14',30,8,1,3),
      -- A late model without usage is refused for a pinned request (20261214125000).
      pg_temp.settle(ids[3],'failed','gpt-4.1-2025-04-14'),
      pg_temp.settle(ids[3],'unavailable','gpt-4.1-2025-04-14'),
      pg_temp.settle(ids[3],'failed',null,5,2),
      pg_temp.settle(ids[3],'failed','gpt-4.1-2025-04-14'),
      pg_temp.settle(ids[5],'failed','gpt-4.1-2025-04-14'),
      pg_temp.settle(ids[4],'completed','gpt-5-2025-08-07',7,3),
      pg_temp.settle(ids[4],'failed','gpt-4.1-2025-04-14',7,3));
    saved := jsonb_build_object('permits',(select jsonb_agg(distinct value) from jsonb_array_elements(permits)),
      'results',results,
      'closed',(select jsonb_agg(value - 'inferenceReceiptId') from jsonb_array_elements(closed)),
      'sameReceipt',closed->0 = closed->1,'afterClose',pg_temp.begin_request(),
      'state',pg_temp.settlement_state(ids),
      'newColumns',(select jsonb_agg(distinct jsonb_build_array(request.model_pinning,request.observed_fingerprint))
        from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)));
    raise exception using errcode = 'QR001', message = 'Roll back the pinned settlement script.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
create temp table pinned_outcome as select pg_temp.pinned_script() as value;
select is((select value->'results' from pinned_outcome),
  '[true,true,false,false,false,false,true,true,false,false,false,true,true,false,false,false,true,false,false,false,true]'::jsonb,
  'the pinned script exercises accepted and refused settlements');
select is((select value - 'results' - 'state' from pinned_outcome),
  '{"permits":[{"model":"gpt-4.1-2025-04-14","providerId":"openai","encryptedApiKey":"synthetic-encrypted-key","trialDeadline":true}],
    "closed":[{"observedModel":"gpt-4.1-2025-04-14"},{"observedModel":"gpt-4.1-2025-04-14"}],
    "sameReceipt":true,"afterClose":null,"newColumns":[["pinned",null]]}'::jsonb,
  'pinned permits name the exact model, a repeated close returns the same receipt, and no fingerprint is recorded');
select is((select value->'state' from pinned_outcome),
  '{"requests":[
      {"ordinal":1,"status":"completed","expected":"gpt-4.1-2025-04-14","observed":"gpt-4.1-2025-04-14","input":40,"output":12,"cached":16,"reasoning":5,"finished":true},
      {"ordinal":2,"status":"failed","expected":"gpt-4.1-2025-04-14","observed":"gpt-4.1-2025-04-14","input":10,"output":4,"cached":null,"reasoning":null,"finished":true},
      {"ordinal":3,"status":"unavailable","expected":"gpt-4.1-2025-04-14","observed":null,"input":5,"output":2,"cached":null,"reasoning":null,"finished":true},
      {"ordinal":4,"status":"unavailable","expected":"gpt-4.1-2025-04-14","observed":"gpt-4.1-2025-04-14","input":7,"output":3,"cached":null,"reasoning":null,"finished":true},
      {"ordinal":5,"status":"unavailable","expected":"gpt-4.1-2025-04-14","observed":"gpt-4.1-2025-04-14","input":30,"output":8,"cached":0,"reasoning":3,"finished":true}],
    "receipt":{"observed_model":"gpt-4.1-2025-04-14","request_count":5,"input_tokens":92,"output_tokens":29,
      "cached_input_tokens":null,"reasoning_output_tokens":null,"unavailable_usage_count":0},
    "run":{"input":null,"output":null,"provenance":"unavailable"}}'::jsonb,
  'pinned settlement and late usage leave the exact requests, receipt and run usage');

-- A fingerprint is refused for a provider whose source reports none.
create function pg_temp.pinned_fingerprint_refused() returns jsonb language plpgsql as $$
declare
  request_id uuid;
  saved jsonb;
begin
  begin
    request_id := (pg_temp.begin_request()->>'requestId')::uuid;
    saved := jsonb_build_object('settled',public.finish_factory_benchmark_inference_request(request_id,
      'completed','gpt-4.1-2025-04-14',40,12,null,null,'fp_openai'));
    -- A statement of its own: a query beside the call would still read the row from before it.
    saved := saved || jsonb_build_object('untouched',
      (select status = 'started' and observed_model is null and observed_fingerprint is null
        from internal.factory_benchmark_inference_requests where id = request_id));
    saved := saved || jsonb_build_object('withoutFingerprint',
      public.finish_factory_benchmark_inference_request(request_id,'completed','gpt-4.1-2025-04-14',40,12));
    raise exception using errcode = 'QR001', message = 'Roll back.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.pinned_fingerprint_refused(), '{"settled":false,"untouched":true,"withoutFingerprint":true}'::jsonb,
  'a pinned provider read from response.model cannot record a fingerprint');

-- The table still refuses a pinned completion with another model.
select throws_ok($$update internal.factory_benchmark_inference_requests set observed_model = 'gpt-5-2025-08-07'
    where id = (select request.id from internal.factory_benchmark_inference_requests request
      join public.factory_benchmark_experiment_trials cell on cell.trial_id = request.trial_id
      where cell.experiment_id = pg_temp.live_id(80) and request.status = 'completed' limit 1)$$,
  '23514', null, 'a pinned completed request must keep its requested model');
select throws_ok($$update internal.factory_benchmark_inference_receipts set observed_model = null
    where id = (select receipt.id from internal.factory_benchmark_inference_receipts receipt
      join public.factory_benchmark_experiment_trials cell on cell.trial_id = receipt.trial_id
      where cell.experiment_id = pg_temp.live_id(80) limit 1)$$,
  '23514', null, 'a pinned receipt keeps its one model');
select throws_ok($$update internal.factory_benchmark_inference_receipts set reported_identity = 'mixed'
    where id = (select receipt.id from internal.factory_benchmark_inference_receipts receipt
      join public.factory_benchmark_experiment_trials cell on cell.trial_id = receipt.trial_id
      where cell.experiment_id = pg_temp.live_id(80) limit 1)$$,
  '23514', null, 'a pinned receipt cannot claim a mixed identity');

-- A registered provider's identity policy never changes (20261214125000).
select throws_ok($$update internal.benchmark_inference_providers set model_pinning = 'provider-unpinned'
    where provider_id = 'openai'$$,
  'PT409', 'A benchmark inference provider''s model identity policy cannot change.',
  'a provider''s model pinning cannot change');
select ok(not has_function_privilege(role_name, 'internal.keep_benchmark_inference_identity_policy()', 'EXECUTE'),
  format('%s cannot execute the identity policy guard', role_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name;

-- The provider-unpinned path. Inside this transaction only, OpenAI is
-- declared provider-unpinned with a model+fingerprint source: the qualified
-- runner is the only one that can run a live trial end to end. The guard
-- above forbids that change, so this fixture lifts it for the one statement.
alter table internal.benchmark_inference_providers disable trigger keep_benchmark_inference_identity_policy;
update internal.benchmark_inference_providers
set observed_model_source = 'model+fingerprint', model_pinning = 'provider-unpinned'
where provider_id = 'openai';
alter table internal.benchmark_inference_providers enable trigger keep_benchmark_inference_identity_policy;

-- requests: [{status, model, fingerprint, input, output}] with 'open' never
-- settled; late: the same for requests settled after close, by ordinal.
create function pg_temp.unpinned_script(p_requests jsonb, p_late jsonb default '[]') returns jsonb
language plpgsql as $$
declare
  ids uuid[] := '{}';
  results jsonb := '[]';
  usage jsonb;
  closed jsonb;
  saved jsonb;
begin
  begin
    for usage in select value from jsonb_array_elements(p_requests) loop
      -- An entry with an ordinal settles that earlier request again.
      if not usage ? 'ordinal' then
        ids := ids || (pg_temp.begin_request()->>'requestId')::uuid;
      end if;
      if usage->>'status' <> 'open' then
        results := results || to_jsonb(public.finish_factory_benchmark_inference_request(
          ids[coalesce((usage->>'ordinal')::integer,cardinality(ids))],
          usage->>'status',usage->>'model',(usage->>'input')::integer,(usage->>'output')::integer,null,null,
          usage->>'fingerprint'));
      end if;
    end loop;
    closed := pg_temp.close();
    for usage in select value from jsonb_array_elements(p_late) loop
      results := results || to_jsonb(public.finish_factory_benchmark_inference_request(ids[(usage->>'ordinal')::integer],
        usage->>'status',usage->>'model',(usage->>'input')::integer,(usage->>'output')::integer,null,null,
        usage->>'fingerprint'));
    end loop;
    saved := jsonb_build_object('results',results,'closed',closed - 'inferenceReceiptId',
      'receipt',(select jsonb_build_object('pinning',receipt.model_pinning,'model',receipt.observed_model,
          'fingerprint',receipt.observed_fingerprint,'identity',receipt.reported_identity,
          'requests',receipt.request_count,'unavailable',receipt.unavailable_usage_count)
        from internal.factory_benchmark_inference_receipts receipt join live_trial live using (trial_id)),
      'requests',(select jsonb_agg(jsonb_build_array(request.model_pinning,request.status,request.observed_model,
          request.observed_fingerprint) order by array_position(ids,request.id))
        from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)));
    raise exception using errcode = 'QR001', message = 'Roll back the unpinned settlement script.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;

select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":30,"output":8}]'),
  '{"results":[true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","completed","moving-chat","fp_a"]]}'::jsonb,
  'a provider-unpinned trial records the reported model, even another name, and its single identity');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","input":40,"output":12},
      {"status":"completed","model":"moving-chat","input":30,"output":8}]')->'receipt',
  '{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"single","requests":2,"unavailable":0}'::jsonb,
  'a missing fingerprint is a value of its own: requests without one share an identity');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"completed","model":"moving-chat","input":30,"output":8}]')->'receipt',
  '{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":0}'::jsonb,
  'a fingerprint and a missing fingerprint are different identities');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"completed","model":"gpt-4.1-2025-04-14","fingerprint":"fp_a","input":30,"output":8}]')->'closed',
  '{"observedModel":null,"modelPinning":"provider-unpinned","observedFingerprint":null,"reportedIdentity":"mixed"}'::jsonb,
  'a trial whose requests reported two models keeps a receipt with a mixed identity and no model');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"failed","model":"moving-chat","fingerprint":"fp_b","input":3,"output":1}]')->'receipt'->>'identity',
  'mixed', 'a failed request that reported a model is part of the trial identity');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b","input":30,"output":8}]'),
  '{"results":[true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_b"]]}'::jsonb,
  'a late model joins the receipt identity');
select is(pg_temp.unpinned_script(jsonb_build_array(
    '{"status":"failed","fingerprint":"fp_a","input":40,"output":12}'::jsonb,
    '{"status":"completed","model":"moving-chat","fingerprint":"","input":40,"output":12}'::jsonb,
    jsonb_build_object('status','completed','model','moving-chat','fingerprint',repeat('f',201),'input',40,'output',12),
    '{"status":"completed","input":40,"output":12}'::jsonb)),
  '{"results":[false,false,false,false],"closed":null,"receipt":null,
    "requests":[["provider-unpinned","unavailable",null,null],["provider-unpinned","unavailable",null,null],
      ["provider-unpinned","unavailable",null,null],["provider-unpinned","unavailable",null,null]]}'::jsonb,
  'a fingerprint needs a model and at most 200 characters, a completion still needs a model, and refusals record nothing');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"ordinal":1,"status":"completed","model":"moving-chat","fingerprint":"fp_b","input":40,"output":12},
      {"ordinal":1,"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12}]')->'results',
  '[true,false,true]'::jsonb,
  'a retry with another fingerprint is not the same settlement; an identical retry is');

-- A response that changes model is refused by the relay after the first
-- model's output was delivered. The request keeps the second model as its
-- conflicting model, which counts as one more identity of the trial, whatever
-- the other requests report. p_after_close records it once the receipt exists.
create function pg_temp.conflict_script(p_after_close boolean) returns jsonb language plpgsql as $$
declare
  switched uuid;
  retried uuid;
  results jsonb := '{}';
  saved jsonb;
begin
  begin
    switched := (pg_temp.begin_request()->>'requestId')::uuid;
    results := results || jsonb_build_object('beforeSettlement',
      public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-next'));
    perform public.finish_factory_benchmark_inference_request(switched,'failed','moving-chat');
    results := results || jsonb_build_object('sameModel',
      public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat'));
    retried := (pg_temp.begin_request()->>'requestId')::uuid;
    perform public.finish_factory_benchmark_inference_request(retried,'completed','moving-chat',40,12);
    if p_after_close then perform pg_temp.close(); end if;
    results := results || jsonb_build_object(
      'singleBefore',(select reported.reported_identity
        from live_trial live cross join lateral internal.factory_benchmark_trial_reported_identity(live.trial_id) reported),
      'recorded',public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-next'));
    results := results || jsonb_build_object(
      'again',public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-next'),
      'another',public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-third'),
      'empty',public.record_factory_benchmark_inference_model_conflict(switched,''),
      'unknown',public.record_factory_benchmark_inference_model_conflict(gen_random_uuid(),'moving-chat-next'));
    if not p_after_close then perform pg_temp.close(); end if;
    saved := results || jsonb_build_object(
      'receipt',(select jsonb_build_array(receipt.observed_model,receipt.observed_fingerprint,receipt.reported_identity)
        from internal.factory_benchmark_inference_receipts receipt join live_trial live using (trial_id)),
      'keys',(select count(*) from live_trial live
        cross join lateral internal.factory_benchmark_trial_identity_keys(live.trial_id)),
      'requests',(select jsonb_agg(jsonb_build_array(request.status,request.observed_model,request.conflicting_model)
          order by request.started_at)
        from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)));
    raise exception using errcode = 'QR001', message = 'Roll back the conflict script.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.conflict_script(p_after_close),
  '{"beforeSettlement":false,"sameModel":false,"singleBefore":"single","recorded":true,"again":true,
    "another":false,"empty":false,"unknown":false,
    "receipt":[null,null,"mixed"],"keys":2,
    "requests":[["failed","moving-chat","moving-chat-next"],["completed","moving-chat",null]]}'::jsonb,
  format('a model change inside one response makes the trial mixed although the retry reports the first model (after close: %s)',
    p_after_close))
from unnest(array[false,true]) p_after_close;
select throws_ok($$update internal.factory_benchmark_inference_requests set conflicting_model = observed_model
    where observed_model is not null$$, '23514', null, 'a conflicting model differs from the observed model');
select throws_ok($$update internal.factory_benchmark_inference_requests set conflicting_model = 'gpt-5-2025-08-07'
    where model_pinning = 'pinned'$$, '23514', null, 'a pinned request has no conflicting model');
select ok(not has_function_privilege(role_name,
    'public.record_factory_benchmark_inference_model_conflict(uuid,text)', 'EXECUTE'),
  format('%s cannot record a model conflict', role_name))
from unnest(array['anon', 'authenticated']) role_name;
select ok(has_function_privilege('service_role',
    'public.record_factory_benchmark_inference_model_conflict(uuid,text)', 'EXECUTE'),
  'the relay can record a model conflict');

-- Late identity without usage (20261214125000).
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b"}]'),
  '{"results":[true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":1},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_b"]]}'::jsonb,
  'a late identity without usage is recorded and joins the receipt identity, leaving usage unavailable');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"unavailable","model":"moving-chat","fingerprint":"fp_a"}]')->'receipt',
  '{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":1}'::jsonb,
  'a matching late identity keeps a single receipt identity');
select is(pg_temp.unpinned_script(
    '[{"status":"open"}]',
    '[{"ordinal":1,"status":"failed","model":"moving-chat","fingerprint":"fp_a"}]')->'receipt',
  'null'::jsonb, 'a late identity on a trial without a receipt records no receipt');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"},
      {"ordinal":2,"status":"failed","input":30,"output":8},
      {"ordinal":2,"status":"failed","input":30,"output":8},
      {"ordinal":2,"status":"failed","input":31,"output":8}]'),
  '{"results":[true,true,true,true,false],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_a"]]}'::jsonb,
  'usage alone still settles once after a late identity; other usage is refused');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b","input":30,"output":8},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a","input":30,"output":8},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a","input":30,"output":8},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"}]'),
  '{"results":[true,true,false,true,true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_a"]]}'::jsonb,
  'usage with the same identity settles once after a late identity; another identity is refused');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b"},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"},
      {"ordinal":2,"status":"failed","model":"other-chat","fingerprint":"fp_b"},
      {"ordinal":2,"status":"failed","model":"moving-chat"},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b"},
      {"ordinal":2,"status":"completed","model":"moving-chat","fingerprint":"fp_b"}]'),
  '{"results":[true,true,false,false,false,true,false],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":1},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_b"]]}'::jsonb,
  'a late identity never replaces a recorded one; only the same identity is accepted again');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","fingerprint":"fp_b"},
      {"ordinal":1,"status":"failed","model":"moving-chat","fingerprint":"fp_b"}]'),
  '{"results":[true,false,false],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":1},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable",null,null]]}'::jsonb,
  'a late fingerprint needs its model, and a completed request takes no late identity');
create function pg_temp.late_identity_untouched() returns jsonb language plpgsql as $$
declare
  request_id uuid;
  before jsonb;
  saved jsonb;
begin
  begin
    request_id := (pg_temp.begin_request()->>'requestId')::uuid;
    perform pg_temp.close();
    select to_jsonb(request) - array['observed_model','observed_fingerprint'] into before
    from internal.factory_benchmark_inference_requests request where id = request_id;
    -- Settle first, then read the request in a separate statement: a query in
    -- the settling statement would still see the request as it was before.
    saved := jsonb_build_object('settled',public.finish_factory_benchmark_inference_request(request_id,'failed',
        'moving-chat',null,null,null,null,'fp_a'));
    saved := saved || jsonb_build_object('unchanged',(select to_jsonb(request) - array['observed_model','observed_fingerprint'] = before
        from internal.factory_benchmark_inference_requests request where id = request_id),
      'identity',(select jsonb_build_array(request.observed_model,request.observed_fingerprint)
        from internal.factory_benchmark_inference_requests request where id = request_id));
    raise exception using errcode = 'QR001', message = 'Roll back.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.late_identity_untouched(),
  '{"settled":true,"unchanged":true,"identity":["moving-chat","fp_a"]}'::jsonb,
  'a late identity leaves status, finish time and usage of the request untouched');

-- Release the write-path trial before the provider-unpinned comparison runs.
select is(pg_temp.close()->>'inferenceReceiptId', null, 'the unused write-path trial has no receipt');
select ok(public.fail_factory_benchmark_trial(trial_id,job_id,attempt_count,run_id,'provider_receipt_unavailable'),
  'the write-path trial settles') from live_trial;

-- A provider-unpinned comparison: two candidates, two repetitions, each trial
-- reporting another name than the requested one, with one fingerprint.
select public.reconcile_factory_benchmark_evaluations(100);
select pg_temp.frontier_score();
select is(pg_temp.freeze(86,array[101,102],2)->>'expectedTrialCount','4','the provider-unpinned comparison freezes');
select pg_temp.configure(86,4);
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":0,"constant":null}'::jsonb,
  'before any trial resolves the candidate is labelled provider-unpinned with no identity yet');
select is(pg_temp.item(86,1)->'exclusions' ? 'model_identity_changed', false,
  'an unknown identity is not yet a change');
select pg_temp.frontier_execute(p_requests =>
  '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12}]')
from generate_series(1,4);
select is(public.reconcile_factory_benchmark_evaluations(100),4,'provider-unpinned outputs admit their scores');
select pg_temp.frontier_score();

select is((select count(*) from live_scope scope cross join lateral
    internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(86),
      (select id from frontier_scorer),null) fact where fact.comparable), 4::bigint,
  'provider-unpinned trials are comparable on their recorded identity');
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":1,"constant":true}'::jsonb,
  'a constant identity is labelled provider-unpinned and constant');
select is(pg_temp.item(86,1)->'exclusions', '[]'::jsonb, 'a constant identity is not excluded');
select is(pg_temp.evidence(86,1), null, 'a constant provider-unpinned candidate can be routing evidence');
select is(pg_temp.evidence(86,1,p_stage => 'review'), null, 'stage-matched evidence keeps a constant identity');
select is(pg_temp.evidence(86,1,p_stage => 'missing'), 'evidence_unavailable', 'the stage filter still applies');
select is(pg_temp.frontier(86,p_stage => 'review')#>'{items,0,modelIdentity}',
  '{"pinning":"provider-unpinned","identityCount":1,"constant":true}'::jsonb,
  'the stage-matched frontier labels the candidate too');

-- One trial of the second candidate now reports another fingerprint.
create temp table changed_trial as
select cell.trial_id from public.factory_benchmark_experiment_trials cell
join public.factory_benchmark_experiment_candidates candidate using (workspace_id,factory_id,experiment_id,candidate_key)
where cell.experiment_id = pg_temp.live_id(86) and candidate.comparison_position = 2 order by cell.repetition limit 1;
update internal.factory_benchmark_inference_requests set observed_fingerprint = 'fp_b'
where trial_id = (select trial_id from changed_trial);
select is(pg_temp.item(86,2)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'a changed identity is reported with its identity count');
select is(pg_temp.item(86,2)->>'status', 'excluded', 'a candidate whose identity changed is excluded');
select ok(pg_temp.item(86,2)->'exclusions' ? 'model_identity_changed', 'the exclusion names the identity change');
select is(pg_temp.item(86,2)->>'isRecommended', 'false', 'a candidate whose identity changed is never recommended');
select ok(not exists (select 1 from jsonb_array_elements(pg_temp.frontier(86)#>'{recommendation,candidates}') winner
    where (winner->>'position')::integer = 2), 'the recommendation does not include it');
select is(pg_temp.evidence(86,2), 'evidence_unavailable', 'a changed identity is unavailable routing evidence');
select is(pg_temp.evidence(86,2,p_stage => 'review'), 'evidence_unavailable',
  'a changed identity is unavailable stage-matched evidence');
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":1,"constant":true}'::jsonb,
  'the other candidate is unaffected');

-- A missing fingerprint is a different identity, not a wildcard.
update internal.factory_benchmark_inference_requests set observed_fingerprint = null
where trial_id = (select cell.trial_id from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.experiment_id = pg_temp.live_id(86) and candidate.comparison_position = 1 order by cell.repetition limit 1);
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'a trial that reported no fingerprint differs from one that reported a fingerprint');
select is(pg_temp.evidence(86,1), 'evidence_unavailable', 'and is then unavailable routing evidence');

-- A trial whose own requests reported two identities.
update internal.factory_benchmark_inference_requests set observed_fingerprint = 'fp_a'
where trial_id in (select trial_id from public.factory_benchmark_experiment_trials where experiment_id = pg_temp.live_id(86));
select is(pg_temp.item(86,2)->'modelIdentity'->>'constant', 'true', 'the restored identity is constant again');
insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model,observed_model,
  observed_fingerprint,status,finished_at,model_pinning)
select trial_id,repeat('e',64),'gpt-4.1-2025-04-14','moving-chat','fp_c','failed',clock_timestamp(),'provider-unpinned'
from changed_trial;
select is(pg_temp.item(86,2)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'a trial that reported two identities makes the candidate inconstant');
select is(pg_temp.evidence(86,2), 'evidence_unavailable', 'and unavailable routing evidence');

-- A late identity without usage reaches the receipt and the frontier: a
-- closed request of a resolved trial of the constant first candidate learns
-- another fingerprint through the settlement RPC.
select is(pg_temp.item(86,1)->'modelIdentity'->>'identityCount', '1', 'the first candidate has one identity');
create temp table late_request(id uuid, trial_id uuid, finished_at timestamptz);
with inserted as (
  insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model,status,finished_at,
    model_pinning)
  select cell.trial_id,repeat('f',64),'gpt-4.1-2025-04-14','unavailable',clock_timestamp(),'provider-unpinned'
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.experiment_id = pg_temp.live_id(86) and candidate.comparison_position = 1
  order by cell.repetition limit 1
  returning id, trial_id, finished_at
) insert into late_request select * from inserted;
select ok(public.finish_factory_benchmark_inference_request(id,'failed','moving-chat',null,null,null,null,'fp_z'),
  'the late identity settles') from late_request;
select is((select jsonb_build_array(request.status,request.observed_model,request.observed_fingerprint,
      request.input_tokens,request.finished_at = late.finished_at)
    from internal.factory_benchmark_inference_requests request join late_request late using (id)),
  '["unavailable","moving-chat","fp_z",null,true]'::jsonb, 'the request records the identity and nothing else');
select is((select jsonb_build_array(receipt.observed_model,receipt.observed_fingerprint,receipt.reported_identity)
    from internal.factory_benchmark_inference_receipts receipt join late_request late using (trial_id)),
  '["moving-chat",null,"mixed"]'::jsonb, 'the trial receipt now reports a mixed identity');
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'the frontier counts the late identity');
select is(pg_temp.evidence(86,1), 'evidence_unavailable', 'and the candidate is no longer routing evidence');

select * from finish();
rollback;
