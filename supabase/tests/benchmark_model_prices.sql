begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- Workspace roles and an unrelated workspace for authorization and RLS.
insert into auth.users(id, email) values
  (pg_temp.live_id(2), 'benchmark-price-admin@example.test'),
  (pg_temp.live_id(3), 'benchmark-price-member@example.test'),
  (pg_temp.live_id(4), 'benchmark-price-outsider@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.live_id(12), 'benchmark-price-other', 'Other workspace');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.live_id(22), pg_temp.live_id(11), pg_temp.live_id(2), 'human', 'admin'),
  (pg_temp.live_id(23), pg_temp.live_id(11), pg_temp.live_id(3), 'human', 'member'),
  (pg_temp.live_id(24), pg_temp.live_id(12), pg_temp.live_id(4), 'human', 'owner');

create function pg_temp.save_price(p_actor integer, p_model text, p_expected bigint, p_input text, p_cached text,
  p_output text, p_note text default 'Synthetic test price', p_workspace integer default 11)
returns public.benchmark_model_price_revisions language sql as $$
  select * from public.save_benchmark_model_price(pg_temp.live_id(p_workspace), pg_temp.live_id(p_actor), p_model,
    p_expected, p_input, p_output, p_note, p_cached);
$$;
create function pg_temp.freeze_priced(p_slot integer) returns jsonb language sql as $$
  select public.freeze_factory_benchmark_experiment_axes_with_evaluation(
    scope.workspace_id,scope.factory_id,scope.owner_id,pg_temp.live_id(p_slot),suite.id,policy.id,
    jsonb_build_array(
      jsonb_build_object('definitionRevisionId',pg_temp.live_id(101),'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd'),
      jsonb_build_object('definitionRevisionId',pg_temp.live_id(102),'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd')),
    2,211,120000,jsonb_build_object('scorerRevisionIds',(select jsonb_agg(id) from frontier_scorer),'budgetLimitUsd',20))
  from live_scope scope cross join live_suite suite cross join live_policy policy;
$$;
-- Position 1 records no execution dollars; position 2 records measured dollars.
-- Every execution reports 40 input and 12 output tokens.
create function pg_temp.run_priced(p_slot integer) returns void language plpgsql as $$
begin
  perform public.configure_factory_benchmark_live_schedule(scope.workspace_id,scope.factory_id,pg_temp.live_id(p_slot),
    scope.owner_id,(key.receipt->>'id')::uuid,0.2,0.1,50,1,4)
  from live_scope scope cross join live_connection key;
  perform pg_temp.frontier_execute(p_unpriced_position => 1) from generate_series(1,4);
end;
$$;
create function pg_temp.frontier(p_slot integer) returns jsonb language sql as $$
  select public.read_factory_benchmark_frontier(workspace_id,factory_id,pg_temp.live_id(p_slot),owner_id)
  from live_scope;
$$;
create function pg_temp.item(p_slot integer,p_position integer) returns jsonb language sql as $$
  select item from jsonb_array_elements(pg_temp.frontier(p_slot)->'items') item
  where (item->>'position')::integer = p_position;
$$;
create function pg_temp.candidate(p_slot integer,p_position integer)
returns public.factory_benchmark_experiment_candidates language sql as $$
  select candidate.* from public.factory_benchmark_experiment_candidates candidate join live_scope scope using (workspace_id,factory_id)
  where candidate.experiment_id = pg_temp.live_id(p_slot) and candidate.comparison_position = p_position;
$$;
create function pg_temp.model_key() returns text language sql as $$
  select canonical_model_key from public.factory_benchmark_experiment_candidates
  where workspace_id = pg_temp.live_id(11) and canonical_model_key is not null limit 1;
$$;

update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';

-- A comparison frozen before any price keeps today's unavailable cost.
select pg_temp.freeze_priced(91);
select is((pg_temp.candidate(91,1)).price_revision_id, null, 'a comparison frozen without a price pins none');
select pg_temp.run_priced(91);
select public.reconcile_factory_benchmark_evaluations(100);
select pg_temp.frontier_score();

-- Manager-only, validated, compare-and-swap saves.
select throws_ok($$select pg_temp.save_price(3, pg_temp.model_key(), 0, '2.5', null, '10')$$, '42501',
  'Active workspace manager required.', 'a workspace member cannot enter a price');
select throws_ok($$select pg_temp.save_price(4, pg_temp.model_key(), 0, '2.5', null, '10')$$, '42501',
  'Active workspace manager required.', 'a user from another workspace cannot enter a price');
select throws_ok($$select pg_temp.save_price(1, pg_temp.model_key(), 0, '2.5000001', null, '10')$$, '22023',
  'Invalid benchmark model price.', 'prices allow at most six decimal places');
select throws_ok($$select pg_temp.save_price(1, pg_temp.model_key(), 0, '-1', null, '10')$$, '22023',
  'Invalid benchmark model price.', 'negative prices are rejected');
select throws_ok($$select pg_temp.save_price(1, pg_temp.model_key(), 0, '1e3', null, '10')$$, '22023',
  'Invalid benchmark model price.', 'only plain decimal strings are accepted');
select throws_ok($$select pg_temp.save_price(1, pg_temp.model_key(), 0, '2.5', null, null)$$, '22023',
  'Invalid benchmark model price.', 'the output price is required');
select throws_ok($$select pg_temp.save_price(1, pg_temp.model_key(), 0, '2.5', null, '10', '')$$, '22023',
  'Invalid benchmark model price.', 'a source note is required');
select ok(not has_function_privilege('authenticated',
  'public.save_benchmark_model_price(uuid,uuid,text,bigint,text,text,text,text)', 'EXECUTE'),
  'browsers cannot call the service-only save');
create temp table first_price as select * from pg_temp.save_price(1, pg_temp.model_key(), 0, '2.5', null, '10',
  'Provider price list, 3 Dec');
select is((select (revision, input_usd_per_million, cached_input_usd_per_million, output_usd_per_million,
    source_note, created_by)::text from first_price),
  (1::bigint, 2.5, null::numeric, 10::numeric, 'Provider price list, 3 Dec', pg_temp.live_id(1))::text,
  'an owner saves the first exact revision with its author and source');
select throws_ok($$select pg_temp.save_price(2, pg_temp.model_key(), 0, '3', null, '12')$$, 'PT409',
  'The model price changed. Reload before saving.', 'a stale expected revision cannot overwrite the price');
select is((select current_revision_id from public.benchmark_model_prices
  where (workspace_id, model_key) = (pg_temp.live_id(11), pg_temp.model_key())), (select id from first_price),
  'the stale save leaves the current pointer unchanged');

-- History is immutable; only the owning workspace purge removes it.
select throws_ok($$update public.benchmark_model_price_revisions set source_note = 'Edited' where id = (select id from first_price)$$,
  '23514', 'Benchmark model price history is immutable.', 'a saved price revision cannot be edited');
select throws_ok($$delete from public.benchmark_model_price_revisions where id = (select id from first_price)$$,
  '23514', 'Benchmark model price history is immutable.', 'a saved price revision cannot be deleted');
select throws_ok($$delete from public.benchmark_model_prices where current_revision_id = (select id from first_price)$$,
  '23514', 'Benchmark model price history is immutable.', 'the current price pointer cannot be deleted');

-- Freeze after the price: both candidates pin the same exact model revision.
select pg_temp.freeze_priced(90);
select is((pg_temp.candidate(90,1)).price_revision_id, (select id from first_price),
  'freezing pins the current price for the candidate model key');
select is((select count(*) from pg_locks held
  where held.locktype = 'advisory' and held.pid = pg_backend_pid() and held.mode = 'ShareLock' and held.granted
    and ((held.classid::bigint << 32) | held.objid::bigint) = hashtextextended(
      'benchmark-model-price:' || pg_temp.live_id(11)::text || ':' || pg_temp.model_key(), 0)), 1::bigint,
  'a freeze holds the price lock in shared mode so a save cannot split its pins');
select throws_ok($$update public.factory_benchmark_experiment_candidates set price_revision_id = null
  where experiment_id = pg_temp.live_id(90)$$, '23514', 'Benchmark history is immutable.', 'a pinned price cannot be changed');
select is((pg_temp.candidate(91,1)).price_revision_id, null, 'saving a price does not pin an earlier comparison');
select pg_temp.run_priced(90);
select public.reconcile_factory_benchmark_evaluations(100);
select pg_temp.frontier_score();

select is(pg_temp.frontier(90)#>>'{policy,revision}', 'measured-or-priced-usd-v2', 'the frontier names its cost policy');
-- 40 input tokens x $2.50/M + 12 output tokens x $10/M = $0.00022 per trial.
select is(pg_temp.item(90,1)->'cost', jsonb_build_object('measuredUsd','0.07','estimatedUsd',null,'meanCostUsd','0.03522',
    'measuredTrials',0,'estimatedTrials',0,'unavailableTrials',0,'pendingTrials',0,'neverStartedTrials',0,
    'pricedUsd','0.00044','pricedTrials',2,'provenance','priced'),
  'priced execution plus measured judge dollars form the exact priced mean');
select is(pg_temp.item(90,1)#>>'{priceRevision,id}', (select id::text from first_price),
  'the frontier names the pinned price revision');
select is(pg_temp.item(90,2)#>>'{cost,provenance}', 'measured', 'measured execution dollars stay measured');
select is(pg_temp.item(90,2)#>>'{cost,pricedTrials}', '0', 'a pinned price never replaces measured dollars');
select is(pg_temp.item(90,2)#>>'{cost,meanCostUsd}', '0.15', 'the measured mean is unchanged');
select is((pg_temp.frontier(90)->'recommendation') - 'candidates',
  '{"status":"recommended","reason":"lowest_measured_cost","candidateCount":1,"meanCostUsd":"0.03522","passRateBps":10000,"costProvenance":"priced"}'::jsonb,
  'a priced winner is recommended with its priced provenance');
select ok(pg_temp.item(91,1)->'exclusions' ? 'unavailable_cost' and pg_temp.item(91,1)#>'{cost,provenance}' = 'null'::jsonb
  and pg_temp.item(91,1)->'priceRevision' = 'null'::jsonb and pg_temp.item(91,1)#>>'{cost,unavailableTrials}' = '2',
  'a candidate with no pinned price keeps unavailable cost');
select is(pg_temp.item(91,2)#>>'{cost,provenance}', 'measured', 'measured candidates are unchanged without a price');

-- A later price leaves the frozen comparison's numbers unchanged.
create temp table frozen_frontier as select pg_temp.frontier(90) - 'snapshotAt' as value;
create temp table second_price as select * from pg_temp.save_price(2, pg_temp.model_key(), 1, '100', '50', '400',
  'Updated provider price list');
select is((select revision from second_price), 2::bigint, 'an admin saves the next revision against the current one');
select is(pg_temp.frontier(90) - 'snapshotAt', (select value from frozen_frontier),
  'a later price edit does not change an existing comparison');
select is((pg_temp.candidate(90,1)).price_revision_id, (select id from first_price), 'the original pin is retained');

-- Unavailable token usage stays unavailable even with a pinned price.
create function pg_temp.drop_usage() returns trigger language plpgsql as $$
begin
  new.input_tokens := null;
  new.output_tokens := null;
  return new;
end;
$$;
select pg_temp.freeze_priced(92);
select is((pg_temp.candidate(92,1)).price_revision_id, (select id from second_price), 'a new freeze pins the newer price');
create trigger fixture_drop_usage before update on internal.factory_benchmark_inference_requests
  for each row when (new.status = 'completed') execute function pg_temp.drop_usage();
select pg_temp.run_priced(92);
drop trigger fixture_drop_usage on internal.factory_benchmark_inference_requests;
select public.reconcile_factory_benchmark_evaluations(100);
select pg_temp.frontier_score();
select ok(pg_temp.item(92,1)->'exclusions' ? 'unavailable_cost'
  and pg_temp.item(92,1)#>'{cost,meanCostUsd}' = 'null'::jsonb and pg_temp.item(92,1)#>>'{cost,pricedTrials}' = '0'
  and pg_temp.item(92,1)#>>'{cost,unavailableTrials}' = '2',
  'missing token usage is never priced as zero');

-- Estimated execution dollars stay estimated even with a pinned price.
create function pg_temp.estimate_cost() returns trigger language plpgsql as $$
begin
  new.cost_provenance := 'estimated';
  new.usage_estimation_revision := 'fixture-estimate-v1';
  return new;
end;
$$;
select pg_temp.freeze_priced(93);
create trigger aaa_fixture_estimate_cost before update on public.agent_runs
  for each row when (new.cost_provenance = 'measured' and new.total_cost_usd is not null)
  execute function pg_temp.estimate_cost();
select pg_temp.run_priced(93);
drop trigger aaa_fixture_estimate_cost on public.agent_runs;
select public.reconcile_factory_benchmark_evaluations(100);
select pg_temp.frontier_score();
select ok(pg_temp.item(93,2)->'exclusions' ? 'estimated_cost' and pg_temp.item(93,2)#>>'{cost,pricedTrials}' = '0',
  'estimated execution cost is not replaced by a price');
select is(pg_temp.item(93,1)#>>'{cost,provenance}', 'priced', 'the comparison still prices its unpriced candidate');

-- Draft routing change accepts measured or priced cost only.
create temp table routing_head (draft_id uuid);
insert into routing_head values (null);
create function pg_temp.apply_finding(p_slot integer, p_position integer, p_request integer, p_cost numeric)
returns uuid language plpgsql as $$
declare
  scope live_scope;
  candidate public.factory_benchmark_experiment_candidates := pg_temp.candidate(p_slot, p_position);
  body jsonb;
  scorer_id uuid;
  saved uuid;
begin
  select * into strict scope from live_scope;
  select id into strict scorer_id from frontier_scorer;
  select definition_json::jsonb into strict body from public.factory_definition_revisions
    where id = candidate.definition_revision_id;
  body := body || jsonb_build_object('modelRouting', jsonb_build_object('version', 1,
    'taskClasses', jsonb_build_array(jsonb_build_object('id', pg_temp.live_id(201), 'slug', 'review', 'name', 'Artifact review')),
    'rules', jsonb_build_array(jsonb_build_object('id', pg_temp.live_id(202), 'taskClassId', pg_temp.live_id(201),
      'configuration', jsonb_build_object(
        'agentId', body#>>'{implementationAgent,agentId}', 'definitionRevisionId', candidate.definition_revision_id,
        'experimentId', candidate.experiment_id, 'qualificationId', candidate.qualification_id,
        'scorerRevisionId', scorer_id, 'modelKey', candidate.canonical_model_key,
        'harness', candidate.harness, 'workerRuntime', candidate.worker_runtime),
      'constraints', jsonb_build_object('qualityFloorBps', 8000, 'maxMeanCostUsd', p_cost,
        'minResolvedTrials', 2, 'maxLatencyMs', null, 'minConfidenceBps', null),
      'onUnavailable', '{"kind":"escalate"}'::jsonb)),
    'onUnmatched', '{"kind":"escalate"}'::jsonb));
  saved := (public.save_factory_routing_draft(
    scope.workspace_id, scope.factory_id, scope.owner_id, 0, body::text,
    encode(sha256(convert_to(body::text, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb,
    candidate.experiment_id, candidate.candidate_key, (select id from live_suite),
    scorer_id, pg_temp.live_id(202), pg_temp.live_id(p_request), encode(sha256(convert_to(p_request::text, 'UTF8')), 'hex'),
    (select draft_id from routing_head))).id;
  update routing_head set draft_id = saved;
  return saved;
end;
$$;

select throws_ok($$select pg_temp.apply_finding(91, 1, 301, null)$$, 'PT422',
  'The candidate needs measured or priced cost for all comparable trials.', 'a candidate with no pinned price is rejected');
select throws_ok($$select pg_temp.apply_finding(92, 1, 302, null)$$, 'PT422',
  'The candidate needs measured or priced cost for all comparable trials.', 'a priced candidate with unavailable usage is rejected');
select throws_ok($$select pg_temp.apply_finding(93, 2, 303, null)$$, 'PT422',
  'The candidate needs measured or priced cost for all comparable trials.', 'estimated cost is still rejected');
select throws_ok($$select pg_temp.apply_finding(90, 1, 304, 0.035)$$, 'PT422',
  'The priced mean cost exceeds the selected ceiling.', 'the priced total is checked against the exact decimal limit');

select isnt(pg_temp.apply_finding(90, 1, 305, 0.03522), null, 'a priced candidate within the ceiling creates a draft');
select is((select evidence - array['capturedAt','suite','constraints','scorerName','taskClassName','definitionDigest',
    'replayPolicyRevisionId','replayPolicyDigest','scorerRevisionId','experimentId','ruleId','candidateKey','p95WallLatencyMs']
  from public.factory_routing_draft_evidence where request_id = pg_temp.live_id(305)),
  jsonb_build_object('version',2,'qualityPassRateBps',10000,'resolvedTrials',2,
    'isRecommended',true,'meanCostUsd','0.03522','costProvenance','priced',
    'priceRevisionIds',jsonb_build_array((select id from first_price))),
  'the receipt records priced provenance and the pinned price revision');
select isnt(pg_temp.apply_finding(90, 2, 306, 0.2), null, 'a measured candidate still creates a draft');
select is((select evidence->'version' from public.factory_routing_draft_evidence where request_id = pg_temp.live_id(306)),
  '1'::jsonb, 'a measured receipt keeps its original version');
select is((select evidence->>'measuredMeanCostUsd' from public.factory_routing_draft_evidence
  where request_id = pg_temp.live_id(306)), '0.15', 'a measured receipt keeps its measured mean');
select ok((select not (evidence ?| array['costProvenance','priceRevisionIds','meanCostUsd'])
  from public.factory_routing_draft_evidence where request_id = pg_temp.live_id(306)),
  'a measured receipt is not labelled with a price');

-- Routing admission accepts priced evidence for a mean cost ceiling.
create function pg_temp.admission(p_slot integer, p_position integer, p_cost numeric) returns text language sql as $$
  select internal.factory_model_routing_evidence_reason(scope.workspace_id, scope.factory_id, pg_temp.live_id(p_slot),
    (pg_temp.candidate(p_slot, p_position)).candidate_key, null,
    jsonb_build_object('qualityFloorBps',8000,'minResolvedTrials',2,'maxMeanCostUsd',p_cost,'maxLatencyMs',null,
      'minConfidenceBps',null))
  from live_scope scope;
$$;
select is(pg_temp.admission(90, 1, 0.05), null, 'priced evidence satisfies a mean cost ceiling');
select is(pg_temp.admission(90, 1, 0.035), 'threshold_not_met', 'priced evidence is compared with the exact ceiling');
select is(pg_temp.admission(91, 1, 0.05), 'cost_unavailable', 'missing cost remains unavailable for admission');
select is(pg_temp.admission(92, 1, 0.05), 'cost_unavailable', 'missing usage remains unavailable for admission');
select is(pg_temp.admission(93, 2, 0.5), 'cost_unavailable', 'estimated cost remains unavailable for admission');
select is(pg_temp.admission(90, 2, 0.2), null, 'measured evidence is unchanged for admission');

-- Exact arithmetic for every token category.
create temp table arithmetic_price as select * from pg_temp.save_price(1, 'openai/arithmetic', 0,
  '1.234567', '0.123456', '9.999999');
create temp table uncached_price as select * from pg_temp.save_price(1, 'openai/uncached', 0, '3', null, '15');
select is((select trim_scale(internal.benchmark_model_priced_cost_usd(price, 1000003, 400001, 777777))::text
  from public.benchmark_model_price_revisions price where price.id = (select id from arithmetic_price)), '8.567894414813', 'uncached, cached and output tokens use their exact prices without rounding');
select is((select trim_scale(internal.benchmark_model_priced_cost_usd(price, 1000003, null, 777777))::text
  from public.benchmark_model_price_revisions price where price.id = (select id from arithmetic_price)), '9.012339925924', 'unseparated cached input is billed at the input price');
select is((select trim_scale(internal.benchmark_model_priced_cost_usd(price, 1000, 400, 10))::text
  from public.benchmark_model_price_revisions price where price.id = (select id from uncached_price)), '0.00315', 'without a cached price, cached input uses the input price');
select is((select trim_scale(internal.benchmark_model_priced_cost_usd(price, 2147483647, 0, 0))::text
  from public.benchmark_model_price_revisions price where price.id = (select id from arithmetic_price)), '2651.212443625849', 'large counts stay exact');
select is(internal.benchmark_model_priced_cost_usd(jsonb_populate_record(null::public.benchmark_model_price_revisions,
    jsonb_build_object('id', pg_temp.live_id(1), 'input_usd_per_million', 99999.999999, 'output_usd_per_million', 0)),
    2000000001, null, 0)::text, '200000000.097999999999', 'a cost above ten thousand dollars keeps all twelve decimal places');
select is((select internal.benchmark_model_priced_cost_usd(price, null, null, 10) from public.benchmark_model_price_revisions price where price.id = (select id from uncached_price)), null,
  'missing input tokens are unavailable, not zero');
select is((select internal.benchmark_model_priced_cost_usd(price, 10, null, null) from public.benchmark_model_price_revisions price where price.id = (select id from uncached_price)), null,
  'missing output tokens are unavailable, not zero');
select is((select internal.benchmark_model_priced_cost_usd(price, 10, 11, 1) from public.benchmark_model_price_revisions price where price.id = (select id from uncached_price)), null,
  'inconsistent cached counts are unavailable');
select is((select trim_scale(internal.benchmark_model_priced_cost_usd(price, 0, 0, 0))::text from public.benchmark_model_price_revisions price where price.id = (select id from uncached_price)), '0',
  'explicit zero usage is a priced zero');

-- Workspace members read their own workspace's prices only.
select pg_temp.save_price(4, 'openai/other-workspace', 0, '1', null, '2', p_workspace => 12);
set local role authenticated;
set local request.jwt.claim.sub = '62300000-0000-4000-9000-000000000003';
select is((select count(*) from public.benchmark_model_price_revisions), 4::bigint, 'a workspace member reads its price history');
select is((select count(*) from public.benchmark_model_prices), 3::bigint, 'a workspace member reads current prices');
select throws_ok($$insert into public.benchmark_model_price_revisions(workspace_id, model_key, revision,
  input_usd_per_million, output_usd_per_million, source_note, created_by)
  values ('62300000-0000-4000-9000-000000000011', 'x', 9, 1, 1, 'x', '62300000-0000-4000-9000-000000000003')$$,
  '42501', null, 'browsers cannot write price history directly');
set local request.jwt.claim.sub = '62300000-0000-4000-9000-000000000004';
select is((select array_agg(model_key) from public.benchmark_model_price_revisions), array['openai/other-workspace'],
  'another workspace cannot read these prices');
reset role;
set local request.jwt.claim.role = 'service_role';

-- The owning workspace purge removes its history.
delete from public.workspaces where id = pg_temp.live_id(12);
select is((select count(*) from public.benchmark_model_price_revisions where workspace_id = pg_temp.live_id(12)), 0::bigint,
  'the workspace purge removes its price history');

select * from finish();
rollback;
