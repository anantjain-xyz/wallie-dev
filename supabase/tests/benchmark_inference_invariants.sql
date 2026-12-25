-- Model names, prices, usage and reported identity of benchmark inference, over generated live
-- trials. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/factory_benchmark_frontier.psql

create function pg_temp.pick(seed text, size integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(seed), 1, 7))::bit(28)::integer % size)
$$;

-- Model ids of one to four segments, as OpenRouter and OpenAI name them.
create temp table model_id as
select 'm' || slot as seed, string_agg((array['gpt-4.1-2025-04-14', 'google', 'gemini-3.5-flash', 'deepseek', 'v4', 'a.b-c'])
    [1 + pg_temp.pick('segment' || slot || ':' || part, 6)], '/' order by part) as model
from generate_series(1, 10) slot cross join lateral generate_series(1, 1 + slot % 4) part group by slot;

-- One comparison with two unpriced candidates. Each scenario runs its next trial and rolls back.
select public.freeze_factory_benchmark_experiment_axes_with_evaluation(scope.workspace_id, scope.factory_id, scope.owner_id,
  pg_temp.live_id(90), suite.id, policy.id, jsonb_build_array(
    jsonb_build_object('definitionRevisionId', pg_temp.live_id(101), 'qualificationId', pg_temp.live_id(51), 'workerRuntime', 'workerd'),
    jsonb_build_object('definitionRevisionId', pg_temp.live_id(102), 'qualificationId', pg_temp.live_id(51), 'workerRuntime', 'workerd')),
  1, 211, 120000, jsonb_build_object('scorerRevisionIds', (select jsonb_agg(id) from frontier_scorer), 'budgetLimitUsd', 20)) is not null as frozen
from live_scope scope cross join live_suite suite cross join live_policy policy;
select public.configure_factory_benchmark_live_schedule(scope.workspace_id, scope.factory_id, pg_temp.live_id(90),
  scope.owner_id, (key.receipt ->> 'id')::uuid, 0.2, 0.1, 50, 1, 1) is not null as configured
from live_scope scope cross join live_connection key;
create temp table price as
select row_number() over () as slot, saved.* from live_scope scope
cross join (values ('priced/a', '2.5', null), ('priced/b', '1.25', '0'), ('priced/c', '3', '0.3'), ('priced/d', '0.4', '0.000001')) wanted(key, input, cached)
cross join lateral public.save_benchmark_model_price(scope.workspace_id, scope.owner_id, wanted.key, 0, wanted.input, '10', 'Test price', wanted.cached) saved;

create temp table trial_outcome(model text, ending text, disposition text, claimed text, requested text[], comparable boolean, requests jsonb, price integer, priced numeric, expected numeric, error text);
do $$
declare
  target record; requests jsonb; expected numeric; saved trial_outcome; dispatch record; claimed text; position integer; fact record; failure text;
begin
  for target in select model_id.*, ending, price.slot, price.input_usd_per_million as input_price, price.output_usd_per_million as output_price,
      coalesce(price.cached_input_usd_per_million, price.input_usd_per_million) as cached_price, price.id as price_id
    from model_id cross join unnest(array['succeeded', 'failed', 'timed_out']) ending
    join price on price.slot = 1 + pg_temp.pick('price' || seed || ending, 4)
  loop
    -- One to three completed requests. In one trial of four a request does not report its cached count.
    select jsonb_agg(jsonb_build_object('status', 'completed', 'model', target.model, 'input', input, 'output', output,
        'cached', case when request = 1 and pg_temp.pick('unknown' || target.seed, 4) = 0 then null else pg_temp.pick('cached' || seed, input + 1) end))
      into requests
    from (select request, target.seed || ':' || request as seed, 1 + pg_temp.pick('input' || target.seed || request, 90000) as input,
      pg_temp.pick('output' || target.seed || request, 9000) as output from generate_series(1, 1 + pg_temp.pick(target.seed, 3)) request) drawn;
    -- What the provider bills: the cached share at the cached rate, or the full rate when any share is unknown.
    select (sum((usage ->> 'input')::numeric) * target.input_price + sum((usage ->> 'output')::numeric) * target.output_price
      - case when bool_and(usage ->> 'cached' is not null) then sum((usage ->> 'cached')::numeric) * (target.input_price - target.cached_price) else 0 end) / 1000000
      into expected from jsonb_array_elements(requests) usage;
    begin
      set local session_replication_role = replica;
      update public.factory_benchmark_experiment_candidates set canonical_model_key = 'openai/' || target.model, price_revision_id = target.price_id
      where experiment_id = pg_temp.live_id(90);
      set local session_replication_role = origin;
      begin
        if public.reconcile_factory_benchmark_schedules(10) is distinct from 1 then raise exception 'no trial was scheduled'; end if;
        select * into strict dispatch from public.claim_next_worker_dispatch(true, 10, 3, 1800000);
        perform public.begin_worker_dispatch(dispatch.job_id, dispatch.attempt_count, dispatch.workflow_id);
        claimed := public.start_factory_benchmark_live_trial(dispatch.job_id, dispatch.attempt_count, clock_timestamp() + interval '2 minutes',
          'workerd') #>> '{candidate,upstreamModel}';
        select comparison_position into strict position from public.factory_benchmark_trials trial
        join public.factory_benchmark_experiment_candidates candidate on candidate.candidate_key = trial.effective_execution_digest
        where trial.job_id = dispatch.job_id and candidate.experiment_id = pg_temp.live_id(90);
        raise exception 'undo' using errcode = 'P0U0U';
      exception when sqlstate 'P0U0U' then null;
      end;
      -- The fixture fails the fifth repetition of the first candidate and times out that of the fifth.
      if target.ending <> 'succeeded' then
        set local session_replication_role = replica;
        update public.factory_benchmark_experiment_trials set repetition = 5 where experiment_id = pg_temp.live_id(90);
        update public.factory_benchmark_experiment_candidates set comparison_position = 9
        where experiment_id = pg_temp.live_id(90) and comparison_position <> position;
        position := case target.ending when 'failed' then 1 else 5 end;
        update public.factory_benchmark_experiment_candidates set comparison_position = position
        where experiment_id = pg_temp.live_id(90) and comparison_position <> 9;
        set local session_replication_role = origin;
      end if;
      failure := null;
      begin
        perform pg_temp.frontier_execute(p_unpriced_position => position, p_requests => requests);
      exception when raise_exception then failure := sqlerrm;
      end;
      select * into fact from live_scope scope cross join lateral internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,
        scope.factory_id, pg_temp.live_id(90), null, null) where started;
      saved := row(target.model, target.ending, fact.disposition, claimed, array(select distinct expected_model from internal.factory_benchmark_inference_requests request
        join public.factory_benchmark_experiment_trials frozen using (trial_id) where frozen.experiment_id = pg_temp.live_id(90)),
        fact.comparable, requests, target.slot, fact.priced_usd, expected, failure)::trial_outcome;
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null;
    end;
    insert into trial_outcome select saved.*;
  end loop;
end;
$$;
-- Fix: 1643f1be (#1025)
select is_empty($$
  select model, ending, disposition, claimed, requested, comparable, error from trial_outcome
  where disposition is distinct from ending or claimed is distinct from model or requested is distinct from array[model]
    or comparable is not true
$$, 'a trial claims, requests and compares the whole model id after the provider, however many slashes it has');

-- Fix: 3a1fa312 (#1011)
select is_empty($$
  select ending, requests, price, priced, trim_scale(expected) as expected, error from trial_outcome where priced is distinct from expected
$$, 'a priced trial charges reported cached tokens at the cached rate, and the full rate when a request reports none');

-- The policy columns are the ones a receipt is judged by. Pattern and harnesses may change on their own.
create temp table provider_update(provider_id text, pinning text, source text, pattern text, harness_list text[], changes_policy boolean, refusal text);
do $$
declare change record; refusal text;
begin
  for change in
    select provider.provider_id, pinning, source, pattern, harness_list,
      (pinning, source) is distinct from (provider.model_pinning, provider.observed_model_source) as changes_policy
    from internal.benchmark_inference_providers provider
    cross join unnest(array['pinned', 'provider-unpinned']) pinning
    cross join unnest(array['response.model', 'modelVersion', 'model+fingerprint']) source
    cross join unnest(array[provider.model_id_pattern, '^x$', '^[a-z]+$']) pattern
    cross join (values (array['codex']), (array['opencode']), (array['codex', 'opencode'])) allowed(harness_list)
  loop
    refusal := null;
    begin
      update internal.benchmark_inference_providers set model_pinning = change.pinning, observed_model_source = change.source,
        model_id_pattern = change.pattern, harnesses = change.harness_list where provider_id = change.provider_id;
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null; when others then refusal := sqlstate;
    end;
    insert into provider_update values (change.provider_id, change.pinning, change.source, change.pattern, change.harness_list, change.changes_policy, refusal);
  end loop;
end;
$$;
-- Fix: 0644d55a (#1024)
select is_empty($$
  select * from provider_update where refusal is distinct from case when changes_policy then 'PT409' end
$$, 'an update that changes how a provider identifies its model is refused, and one that changes only its pattern or harnesses is accepted');

-- A provider whose model name can change, running one trial. Only this transaction sees it.
set local session_replication_role = replica;
update internal.benchmark_inference_providers set observed_model_source = 'model+fingerprint', model_pinning = 'provider-unpinned'
where provider_id = 'openai';
set local session_replication_role = origin;
create temp table live_trial(trial_id uuid, job_id uuid, run_id uuid, attempt_count integer, sandbox text, open_request uuid);
do $$
declare dispatch record; claim jsonb; trial public.factory_benchmark_trials; nonce text := repeat('9', 64); sandbox text := 'sbx_late_identity'; first uuid; second uuid;
begin
  perform public.reconcile_factory_benchmark_schedules(10);
  select * into strict dispatch from public.claim_next_worker_dispatch(true, 10, 3, 1800000);
  perform public.begin_worker_dispatch(dispatch.job_id, dispatch.attempt_count, dispatch.workflow_id);
  claim := public.start_factory_benchmark_live_trial(dispatch.job_id, dispatch.attempt_count, clock_timestamp() + interval '2 minutes', 'workerd');
  select * into strict trial from public.factory_benchmark_trials where id = (claim #>> '{identity,trialId}')::uuid;
  perform public.arm_factory_benchmark_live_sandbox_binding(trial.id, trial.job_id, trial.run_id, trial.attempt_count, nonce, clock_timestamp() + interval '20 seconds');
  perform public.consume_factory_benchmark_live_sandbox_binding(nonce, 'team_live', 'prj_live', sandbox);
  perform public.open_factory_benchmark_replay_execution(trial.workspace_id, trial.factory_id, trial.actor_user_id, trial.id,
    trial.task_revision_id, trial.policy_revision_id, trial.policy_digest, repeat('a', 64));
  if not public.enable_factory_benchmark_live_inference(trial.id, trial.job_id, trial.run_id, trial.attempt_count, sandbox, repeat('b', 64),
    repeat('c', 64), repeat('a', 64)) then raise exception 'inference was not enabled'; end if;
  first := (public.begin_factory_benchmark_inference_request('team_live', 'prj_live', sandbox, repeat('d', 64)) ->> 'requestId')::uuid;
  second := (public.begin_factory_benchmark_inference_request('team_live', 'prj_live', sandbox, repeat('d', 64)) ->> 'requestId')::uuid;
  if not public.finish_factory_benchmark_inference_request(first, 'completed', 'chat-a', 40, 12, null, null, 'fp-a') then raise exception 'first request was refused'; end if;
  -- Closing the trial gives up on the second request before its response arrives.
  perform public.close_factory_benchmark_live_inference(trial.id, trial.job_id, trial.run_id, trial.attempt_count);
  insert into live_trial values (trial.id, trial.job_id, trial.run_id, trial.attempt_count, sandbox, second);
end;
$$;

-- What may still arrive for the given-up request: a model, a fingerprint and usage, in any combination.
create temp table late_report(name text, model text, fingerprint text, input integer, output integer);
insert into late_report values ('a', 'chat-a', 'fp-a', null, null), ('a2', 'chat-a', 'fp-b', null, null), ('b', 'chat-b', null, null, null),
  ('usage', null, null, 30, 8), ('a+usage', 'chat-a', 'fp-a', 30, 8), ('b+usage', 'chat-b', null, 30, 8);
create temp table late_outcome(arrived text[], identity text, expected_identity text, reported text, expected_reported text, unavailable integer, expected_unavailable integer);
do $$
declare arrived text[]; arrival text; report late_report; identity text; has_usage boolean; saved late_outcome;
begin
  for arrived in select array[one.name] from late_report one union all select array[one.name, two.name] from late_report one, late_report two
    union all select array[one.name, two.name, three.name] from late_report one, late_report two, late_report three
  loop
    identity := null; has_usage := false;
    begin
      foreach arrival in array arrived loop
        select * into strict report from late_report where late_report.name = arrival;
        perform public.finish_factory_benchmark_inference_request(open_request, (array['failed', 'unavailable'])[1 + pg_temp.pick(arrived::text || arrival, 2)],
          report.model, report.input, report.output, null, null, report.fingerprint) from live_trial;
        -- The first model to arrive is the identity. A report that contradicts it, or repeats usage, changes nothing.
        if has_usage and report.input is not null then continue; end if;
        if report.model is null or identity is null or identity = concat_ws('/', report.model, report.fingerprint) then
          identity := coalesce(identity, nullif(concat_ws('/', report.model, report.fingerprint), ''));
          has_usage := has_usage or report.input is not null;
        end if;
      end loop;
      select arrived, nullif(concat_ws('/', request.observed_model, request.observed_fingerprint), ''), identity,
          concat_ws(' ', receipt.reported_identity, receipt.observed_model, receipt.observed_fingerprint),
          -- The finished request reported chat-a with fp-a.
          case when identity is null or identity = 'chat-a/fp-a' then 'single chat-a fp-a' when identity like 'chat-a/%' then 'mixed chat-a' else 'mixed' end,
          receipt.unavailable_usage_count, case when has_usage then 0 else 1 end
        into strict saved
      from live_trial join internal.factory_benchmark_inference_requests request on request.id = open_request
      join internal.factory_benchmark_inference_receipts receipt on receipt.trial_id = live_trial.trial_id;
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null;
    end;
    insert into late_outcome select saved.*;
  end loop;
end;
$$;
-- Fix: 0644d55a (#1024)
select is_empty($$
  select * from late_outcome where identity is distinct from expected_identity or reported is distinct from expected_reported
    or unavailable is distinct from expected_unavailable
$$, 'the first model to arrive for a given-up request, alone or with its first usage, is kept on the request and receipt and never replaced');

-- The trigger that pins a price, on a copy of the candidate table so that any model can be inserted.
create temp table pinning(like public.factory_benchmark_experiment_candidates);
do $$
declare field record;
begin
  for field in select attname from pg_catalog.pg_attribute where attrelid = 'pinning'::regclass and attnum > 0 and attnotnull loop
    execute format('alter table pinning alter column %I drop not null', field.attname);
  end loop;
end;
$$;
create trigger pin_price before insert on pinning for each row execute function internal.pin_factory_benchmark_candidate_price();
create function pg_temp.held_price_locks(wanted text) returns text[] language sql volatile as $$
  select coalesce(array_agg(concat_ws(':', classid, objid, objsubid) order by classid, objid), '{}') from pg_catalog.pg_locks
  where locktype = 'advisory' and pid = pg_backend_pid() and granted and mode = wanted
$$;
create temp table pin_outcome(model text, saved_before boolean, save_takes text[], pin_holds text[], pinned uuid, current uuid);
do $$
declare target record; before text[]; save_takes text[]; pin_holds text[]; pinned uuid; current uuid; revision bigint;
begin
  for target in select 'openai/pin-' || slot || '-' || model as model, slot % 3 as saves from model_id cross join generate_series(1, 3) slot loop
    current := null; revision := 0;
    before := pg_temp.held_price_locks('ExclusiveLock');
    for save in 1..target.saves loop
      select saved.id, saved.revision into current, revision from live_scope scope cross join lateral public.save_benchmark_model_price(scope.workspace_id,
        scope.owner_id, target.model, revision, '1', '2', 'Test price') saved;
    end loop;
    -- The lock a price save takes, read from a save that is then undone.
    begin
      perform public.save_benchmark_model_price(workspace_id, owner_id, target.model, revision, '3', '4', 'Test price') from live_scope;
      save_takes := pg_temp.held_price_locks('ExclusiveLock');
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null;
    end;
    insert into pinning(workspace_id, canonical_model_key) select workspace_id, target.model from live_scope returning price_revision_id into pinned;
    pin_holds := pg_temp.held_price_locks('ShareLock');
    insert into pin_outcome values (target.model, target.saves > 0,
      array(select unnest(save_takes) except select unnest(before)), pin_holds, pinned, current);
  end loop;
end;
$$;
-- Fix: 0f6089d0 (#1005)
select is_empty($$
  select model, saved_before, save_takes, pinned = current as pinned_current from pin_outcome
  where cardinality(save_takes) <> 1 or not pin_holds @> save_takes or pinned is distinct from current
$$, 'pinning a price holds the lock that a save of the same model needs until the comparison commits');

select * from finish();
rollback;
