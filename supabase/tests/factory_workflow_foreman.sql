begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 64800000
\set op651_parallel_only true
\set op651_seed_only true
\ir fixtures/factory_workflow_branch.psql
\ir fixtures/factory_workflow_service_root.psql
\ir fixtures/factory_workflow_checkpoint_evidence.psql

create temp table delegated_root as
select fixture.scenario, scope.*, fields.*
from op651_scope scope
cross join (values ('narrow', 101), ('outside-parent-definition', 102), ('outside-parent-grant', 103),
  ('unknown-usage', 104), ('over-budget', 105), ('revoked-authority', 106),
  ('reordered-usage', 108), ('late-cost', 109), ('read-after-route', 110), ('stale-owner', 111),
  ('foreman-only', 112), ('deadline-during-lineage', 113), ('moved-checkpoint', 114),
  ('child-limit', 115), ('expired-accounting', 116), ('conflicting-intent', 117), ('clarified-delegate', 118),
  ('openrouter-profile', 119))
  fixture(scenario, request_slot)
cross join lateral jsonb_to_record(pg_temp.op651_create_service_root(fixture.request_slot,
  'Grant narrowing root ' || fixture.scenario)) fields(
  "sessionId" uuid, "jobId" uuid, "runId" uuid
);
-- An OpenCode foreman profile on OpenRouter under the root grant, activated after the roots
-- were admitted so they stay pinned to the Codex root definition.
insert into public.workspace_secrets(id, workspace_id, key, encrypted_value)
select pg_temp.op651_id(148), workspace_id, 'OP647_OPENROUTER_KEY', 'fixture-openrouter-ciphertext' from op651_grant;
create temp table openrouter_profile as
select revision.workspace_id, revision.factory_id, pg_temp.op651_id(48) as revision_id,
  jsonb_set(jsonb_set(jsonb_set(revision.definition_json::jsonb, '{agent,provider}', '"opencode"'),
    '{agent,model}', '"openrouter/anthropic/claude-opus-5.5"'),
    '{credentialBindingId}', to_jsonb(binding.id))::text as body
from public.factory_definition_revisions revision
cross join op651_grant grant_row
cross join lateral public.create_factory_secret_binding(grant_row.workspace_id, grant_row.factory_id, pg_temp.op651_id(1),
  grant_row.id, grant_row.version, (select agent_id from public.factory_agent_prompt_revisions where id = pg_temp.op651_id(91)),
  'opencode', pg_temp.op651_id(148), 'openrouter') binding
where revision.id = pg_temp.op651_id(43);
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
select revision_id, workspace_id, factory_id, 1, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), pg_temp.op651_id(21)
from openrouter_profile;
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, revision_id, 6, pg_temp.op651_id(21) from openrouter_profile;
select is(internal.is_factory_workflow_foreman_profile(definition), eligible,
  'foreman profile eligibility for ' || definition::text)
from (values
  ('{"agent":{"provider":"opencode","model":"openrouter/openai/gpt-6.3-astra:batch"}}'::jsonb, false),
  ('{"agent":{"provider":"opencode","model":"openrouter/Anthropic/claude-opus-5.5"}}'::jsonb, false),
  ('{"agent":{"provider":"opencode","model":"opencode/claude-opus-5.5"}}'::jsonb, false),
  ('{"agent":{"provider":"opencode","model":"gpt-5.5"}}'::jsonb, false),
  ('{}'::jsonb, false)
) fixture(definition, eligible);

select public.set_git_continuity_release(true, revision, 'Delegated grant narrowing fixture')
from public.get_git_continuity_release_state() where not enabled;

create temp table root_checkpoint as
select root.*, pg_temp.adopt_source_checkpoint("sessionId", "jobId") as checkpoint_run_id from delegated_root root;

create temp table route_graph as
select profile.scenario, jsonb_set(jsonb_build_object(
  'schemaVersion', 1, 'kind', 'graph', 'entryNodeId', 'route.choose',
  'nodes', jsonb_build_array(
    jsonb_build_object('id', 'route.choose', 'kind', 'route', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id),
    jsonb_build_object('id', 'agent.child', 'kind', 'agent', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id)
  ),
  'edges', jsonb_build_array(jsonb_build_object('id','route.child','kind','route','from','route.choose','to','agent.child')),
  'grants', jsonb_build_array(jsonb_build_object('id', approved.id, 'version', approved.version)),
  'routePolicy', '{"maxNodeVisits":16,"maxLoopTraversals":0,"nodes":{"route.choose":{"minimumConfidence":0.7,
    "allowedDestinationIds":["agent.child"],"fallback":{"kind":"clarification"}}}}'::jsonb,
  'delegationPolicy', jsonb_build_object('maxChildren', 1, 'maxConcurrentChildren', 1, 'maxAttempts', case when profile.scenario = 'outside-parent-grant' then 1 else 4 end,
    'maxTotalTokens', 1000, 'maxTokensPerAttempt', 50, 'maxCostUsd', 2, 'maxCostUsdPerAttempt', 0.2,
    'targets', jsonb_build_object('agent.child', jsonb_build_object(
      'definitionRevisionId', definition.id, 'definitionDigest', definition.canonical_digest)))
), '{routePolicy,nodes,route.choose,foremanProfile}', jsonb_build_object(
  'definitionRevisionId', foreman.id, 'definitionDigest', foreman.canonical_digest))::text as body
from op651_grant approved
cross join scoped_child_revisions profile
join public.factory_definition_revisions definition on definition.id = profile.revision_id
join public.factory_definition_revisions foreman on foreman.id = pg_temp.op651_id(43);
insert into route_graph(scenario, body)
select extra.scenario, graph.body from route_graph graph
cross join (values ('unknown-usage'), ('over-budget'), ('revoked-authority'), ('reordered-usage'),
  ('late-cost'), ('read-after-route'), ('stale-owner'), ('deadline-during-lineage'), ('moved-checkpoint'), ('child-limit'),
  ('expired-accounting'), ('conflicting-intent'), ('clarified-delegate')) extra(scenario)
where graph.scenario = 'narrow';
insert into route_graph(scenario, body)
select 'openrouter-profile', jsonb_set(graph.body::jsonb, '{routePolicy,nodes,route.choose,foremanProfile}',
  jsonb_build_object('definitionRevisionId', foreman.id, 'definitionDigest', foreman.canonical_digest))::text
from route_graph graph join public.factory_definition_revisions foreman on foreman.id = pg_temp.op651_id(48)
where graph.scenario = 'narrow';
insert into route_graph(scenario, body)
select 'foreman-only', jsonb_set(jsonb_set(jsonb_set(jsonb_set(
  graph.body::jsonb,
  '{nodes,1}', '{"id":"policy.check","kind":"deterministic","operation":"policy"}'),
  '{edges,0,to}', '"policy.check"'),
  '{routePolicy,nodes,route.choose,allowedDestinationIds}', '["policy.check"]'),
  '{delegationPolicy,targets}', '{}')::text
from route_graph graph where graph.scenario = 'narrow';

create temp table root_owner as
select root.*, registered.graph_revision_id, started.*
from root_checkpoint root
join public.session_factory_admission_inputs pin on pin.session_id = root."sessionId"
join route_graph graph on graph.scenario = root.scenario
cross join lateral public.register_factory_workflow_graph_revision(
  pin.workspace_id, pin.factory_id, pin.definition_revision_id, pin.definition_digest,
  graph.body, encode(sha256(convert_to(graph.body, 'UTF8')), 'hex')) registered
cross join lateral public.start_factory_workflow_graph_execution(root."sessionId", root.workspace_id, root.factory_id,
  registered.graph_revision_id, root.checkpoint_run_id) started;
select is((select count(*) from root_owner where created and ownership_token is not null), 18::bigint,
  'all roots enroll their graph and exact historical target profile');
select is(internal.is_enrollable_factory_workflow_delegation(workspace_id, factory_id,
    jsonb_set(graph.body::jsonb, '{delegationPolicy,maxAttempts}', '1025')), false,
  'a foreman-only route applies the same native bounds to its root policy')
from op651_scope cross join route_graph graph where graph.scenario = 'foreman-only';
update public.sessions session set archived_at = clock_timestamp(), phase_status = 'approved'
from root_owner root where session.id = root."sessionId";

create function pg_temp.begin_foreman(p_scenario text) returns jsonb language sql as $$
  select public.begin_factory_workflow_foreman_inference(
    root."sessionId", root.workspace_id, root.factory_id, root.execution_generation, root.ownership_token, root.entry_occurrence_id)
  from root_owner root where root.scenario = p_scenario
$$;
create function pg_temp.read_foreman(p_scenario text) returns jsonb language sql as $$
  select public.read_factory_workflow_foreman_run(root."sessionId", root.workspace_id, root.factory_id, root.entry_occurrence_id)
  from root_owner root where root.scenario = p_scenario
$$;
update public.agent_runs run set started_at = run.finished_at - interval '45 seconds'
from root_owner root where root.scenario = 'unknown-usage' and run.id = root.checkpoint_run_id;
create temp table baseline_budget as
select root.scenario, budget.*
from root_owner root join internal.factory_workflow_executions execution on execution.root_session_id = root."sessionId"
cross join lateral internal.factory_workflow_attempt_budget(root."sessionId", execution.workflow_json::jsonb->'delegationPolicy') budget;

create temp table foreman_tickets as
select scenario, pg_temp.begin_foreman(scenario) as ticket from root_owner;
select is((select count(*) from foreman_tickets where ticket->>'status' = 'issued'), 17::bigint,
  'fresh scoped routes issue one provider ticket under root accounting');
select ok((select ticket->>'status' = 'issued' and ticket->'allowedDestinationIds' = '["policy.check"]'::jsonb
  from foreman_tickets where scenario = 'foreman-only'),
  'the foreman-only route issues inference for its exact deterministic destination');
select ok((select invocation.deadline_at - invocation.issued_at = interval '15 seconds'
  from root_owner root join internal.factory_workflow_foreman_runs invocation on invocation.root_session_id = root."sessionId"
  where root.scenario = 'unknown-usage'), 'the provider deadline is bounded by the root session’s remaining execution time');
select ok((select ticket->>'status' = 'blocked' and ticket->>'code' = 'budget_exhausted'
  from foreman_tickets where scenario = 'outside-parent-grant'),
  'existing root attempt consumes the only configured attempt before any provider issue');
select ok((select ticket->>'promptRevisionId' = pg_temp.op651_id(91)::text and ticket->>'model' = 'gpt-5.5'
  and ticket->>'agentProvider' = 'codex'
  and ticket->>'encryptedCredential' = 'fixture-ciphertext'
  and ticket->>'sourceCheckpointRunId' = root.checkpoint_run_id::text and ticket ? 'issueId'
  from foreman_tickets join root_owner root using (scenario) where scenario = 'narrow'),
  'first ticket contains exact pinned prompt, scoped credential and accepted parent checkpoint');
select ok((select ticket->>'status' = 'issued' and ticket->>'agentProvider' = 'opencode'
  and ticket->>'model' = 'openrouter/anthropic/claude-opus-5.5'
  and ticket->>'encryptedCredential' = 'fixture-openrouter-ciphertext'
  and invocation.inference_model = 'openrouter/anthropic/claude-opus-5.5'
  and invocation.profile_revision_id = pg_temp.op651_id(48)
  from foreman_tickets join root_owner root using (scenario)
  join internal.factory_workflow_foreman_runs invocation on invocation.root_session_id = root."sessionId"
  where scenario = 'openrouter-profile'),
  'an OpenCode profile on OpenRouter issues an OpenRouter ticket with its own bound key');
select ok((select snapshot->>'status' = 'existing' and snapshot#>>'{run,status}' = 'issued'
  and snapshot#>'{run,usage,inputTokens}' = 'null'::jsonb
  and not (snapshot->'run' ?| array['issueId', 'encryptedCredential', 'ownershipToken'])
  from (select pg_temp.begin_foreman('narrow') as snapshot) repeated),
  'replayed begin exposes existing hold without exposing a second permit');
select ok((select readback->>'foremanRunId' = ticket->>'foremanRunId' and not (readback ?| array['issueId', 'encryptedCredential'])
  from foreman_tickets cross join lateral (select pg_temp.read_foreman(scenario) as readback) run where scenario = 'narrow'),
  'scoped read identifies the run without exposing issuance material');
select ok((select budget.attempts = baseline.attempts + 1 and budget.tokens = baseline.tokens + 50
  and budget.spend_usd = baseline.spend_usd + 0.20 and budget.active_children = baseline.active_children
  from root_owner root join baseline_budget baseline using (scenario)
  join internal.factory_workflow_executions execution on execution.root_session_id = root."sessionId"
  cross join lateral internal.factory_workflow_attempt_budget(root."sessionId", execution.workflow_json::jsonb->'delegationPolicy') budget
  where root.scenario = 'narrow'),
  'a pending inference reserves attempts, tokens and spend in the shared budget apart from child concurrency');

create function pg_temp.issued_budget_delta(p_scenario text)
returns table(attempts bigint, tokens numeric, spend_usd numeric) language sql as $$
  select budget.attempts-baseline.attempts, budget.tokens-baseline.tokens, budget.spend_usd-baseline.spend_usd
  from root_owner root join baseline_budget baseline using (scenario)
  join internal.factory_workflow_executions execution on execution.root_session_id = root."sessionId"
  cross join lateral internal.factory_workflow_attempt_budget(root."sessionId", execution.workflow_json::jsonb->'delegationPolicy') budget
  where root.scenario = p_scenario
$$;
create function pg_temp.settle_foreman(p_scenario text, p_outcome jsonb, p_override_issue uuid default null)
returns jsonb language sql as $$
  select public.settle_factory_workflow_foreman_inference(root."sessionId", root.workspace_id, root.factory_id,
    root.execution_generation, root.ownership_token, root.entry_occurrence_id,
    coalesce(p_override_issue, (ticket->>'issueId')::uuid), p_outcome)
  from root_owner root join foreman_tickets using (scenario) where root.scenario = p_scenario
$$;
create temp table planned as
select raw.plan, jsonb_build_object('status', 'accepted', 'planJson', raw.plan,
  'planDigest', encode(sha256(convert_to(raw.plan, 'UTF8')), 'hex'),
  'usage', '{"inputTokens":12,"outputTokens":3,"costUsd":0.05}'::jsonb,
  'providerReceiptId', 'fixture-response') as outcome
from (values ('{"version":1,"commands":[{"kind":"route","decision":{"kind":"choose","destinationNodeId":"agent.child","confidence":0.9,"reason":"Proceed."}},{"kind":"delegate","targetNodeId":"agent.child","title":"Child","promptMd":"Inspect the checkpoint."}]}'))
  raw(plan);
select throws_ok($$select pg_temp.settle_foreman('narrow', outcome, gen_random_uuid()) from planned$$,
  '42501', 'The exact foreman issue capability is required.', 'a different issue cannot settle the observed occurrence');
select throws_ok($$select pg_temp.settle_foreman('narrow', outcome || '{"planDigest":"bad"}') from planned$$,
  '22023', 'Invalid foreman plan.', 'the native boundary verifies exact plan bytes before accepting intent');
select throws_ok($$select pg_temp.settle_foreman('narrow', outcome || jsonb_build_object(
    'planJson', standalone.plan, 'planDigest', encode(sha256(convert_to(standalone.plan, 'UTF8')), 'hex')))
  from planned
  cross join (values ('{"version":1,"commands":[{"kind":"delegate","targetNodeId":"agent.child","title":"Child","promptMd":"Inspect the checkpoint."}]}')) standalone(plan)$$,
  '22023', 'Invalid foreman plan.', 'the native plan requires a foreman route before delegation');
create temp table exhausted_foreman as
select pg_temp.settle_foreman('over-budget',
  jsonb_set(outcome, '{usage}', '{"inputTokens":51,"outputTokens":null,"costUsd":null}')) as result from planned;
select ok((select result->>'status' = 'blocked' and result->>'code' = 'budget_exhausted'
  and result#>>'{usage,inputTokens}' = '51' and result->'commands' = '[]'::jsonb
  from exhausted_foreman), 'native settlement charges over-budget usage and refuses a purported accepted plan');
select is(pg_temp.settle_foreman('reordered-usage',
  '{"status":"accounting","usage":{"inputTokens":43,"outputTokens":null,"costUsd":null},"providerReceiptId":"fixture-response"}')->>'status',
  'issued', 'partial usage can arrive before the terminal plan');
create temp table reordered_foreman as
select pg_temp.settle_foreman('reordered-usage',
  jsonb_set(outcome, '{usage}', '{"inputTokens":12,"outputTokens":8,"costUsd":null}')) as result from planned;
select ok((select result->>'code' = 'budget_exhausted' and result#>>'{usage,inputTokens}' = '43'
  and result#>>'{usage,outputTokens}' = '8' and result->'commands' = '[]'::jsonb from reordered_foreman),
  'settlement checks the combined measured maxima before persisting any plan');
create temp table settled_foreman as select pg_temp.settle_foreman('narrow', outcome) as result from planned;
select ok((select result->>'status' = 'accepted' and result->>'planJson' = plan
  and result#>>'{commands,0,ordinal}' = '1' and result#>>'{commands,0,command,kind}' = 'route'
  and result#>>'{commands,1,ordinal}' = '2' and result#>>'{commands,1,command,kind}' = 'delegate'
  from settled_foreman cross join planned), 'the current issue persists one immutable plan and its two ordered intents');
select is((select pg_temp.settle_foreman('narrow', outcome) from planned), (select result from settled_foreman),
  'identical settlement replays the same plan and ordered rows');
select ok((select attempts = 1 and tokens = 15 and spend_usd = 0.05
  from pg_temp.issued_budget_delta('narrow')), 'measured usage reconciles the conservative inference hold exactly');

-- Stretch the private lineage check past a still-live issue deadline inside
-- this rollback-only fixture. Assert it ran so an already-expired issue cannot
-- accidentally satisfy the test on a loaded database.
create temp table original_foreman_lineage as select pg_get_functiondef(
  'internal.recheck_factory_workflow_delegation_lineage(uuid,uuid,uuid,uuid)'::regprocedure) as definition;
do $$
declare definition text := (select original.definition from original_foreman_lineage original);
begin
  execute replace(definition, '  return true;', $test$
  if p_root_session_id::text = current_setting('wallie.foreman_deadline_fixture_root', true) then
    perform set_config('wallie.foreman_deadline_fixture_waited', 'yes', true);
    perform pg_sleep_until((select invocation.deadline_at from internal.factory_workflow_foreman_runs invocation
      where invocation.root_session_id = p_root_session_id));
  end if;
  return true;$test$);
end;
$$;
select set_config('wallie.foreman_deadline_fixture_root', root."sessionId"::text, true)
from root_owner root where root.scenario = 'deadline-during-lineage';
create temp table expired_foreman (result jsonb);
do $$
begin
  update internal.factory_workflow_foreman_runs invocation set deadline_at = clock_timestamp() + interval '3 seconds'
  from root_owner root where root.scenario = 'deadline-during-lineage' and root."sessionId" = invocation.root_session_id;
  insert into expired_foreman select pg_temp.settle_foreman('deadline-during-lineage',
    jsonb_set(outcome, '{usage,outputTokens}', 'null')) from planned;
end;
$$;
select ok((select current_setting('wallie.foreman_deadline_fixture_waited', true) = 'yes'
  and result->>'status' = 'stale' and result->>'code' = 'inference_deadline_elapsed'
  and result#>>'{usage,inputTokens}' = '12' and result->'commands' = '[]'::jsonb and not result ? 'planJson'
  from expired_foreman), 'the deadline is enforced after lineage waits while exact usage is retained');
do $$ begin execute (select definition from original_foreman_lineage); end; $$;
select ok((select tokens = 50 and spend_usd = 0.05
  from pg_temp.issued_budget_delta('deadline-during-lineage')),
  'expired incomplete token measurement retains its reserve while measured spend replaces its hold');

select is(pg_temp.settle_foreman('expired-accounting',
  '{"status":"accounting","usage":{"inputTokens":12,"outputTokens":3,"costUsd":null},"providerReceiptId":"fixture-response"}')->>'status',
  'issued', 'metering before the original deadline keeps the issue open');
select ok((select (attempts,tokens,spend_usd) = (1::bigint,50::numeric,0.20::numeric)
  from pg_temp.issued_budget_delta('expired-accounting')),
  'a live issue retains both conservative holds even with complete token measurement');
update internal.factory_workflow_foreman_runs invocation
set issued_at = clock_timestamp() - interval '1 minute', deadline_at = clock_timestamp() - interval '1 second'
from root_owner root where root.scenario = 'expired-accounting' and root."sessionId" = invocation.root_session_id;
select ok((select (attempts,tokens,spend_usd) = (1::bigint,15::numeric,0.20::numeric)
  from pg_temp.issued_budget_delta('expired-accounting'))
  and pg_temp.read_foreman('expired-accounting')->>'status' = 'issued',
  'budget reads release a measured axis after its deadline even before the next settlement');
create temp table expired_accounting as select pg_temp.settle_foreman('expired-accounting',
  '{"status":"accounting","usage":{"inputTokens":null,"outputTokens":null,"costUsd":0.04},"providerReceiptId":"fixture-response"}') as result;
select ok((select result->>'status' = 'stale' and result->>'code' = 'inference_deadline_elapsed'
  and result#>>'{usage,inputTokens}' = '12' and result#>>'{usage,outputTokens}' = '3'
  and result#>>'{usage,costUsd}' = '0.04' and result->'commands' = '[]'::jsonb and not result ? 'planJson'
  from expired_accounting), 'accounting after expiry closes the same issue without installing commands');
select ok((select (attempts,tokens,spend_usd) = (1::bigint,15::numeric,0.04::numeric)
  from pg_temp.issued_budget_delta('expired-accounting')),
  'final measured tokens and spend replace their separate holds without releasing the used attempt');
select is(pg_temp.settle_foreman('expired-accounting',
  '{"status":"accounting","usage":{"inputTokens":null,"outputTokens":null,"costUsd":0.04},"providerReceiptId":"fixture-response"}'),
  (select result from expired_accounting), 'expired accounting is an exact idempotent replay');
select is(pg_temp.settle_foreman('expired-accounting', jsonb_set(outcome, '{usage,costUsd}', '0.04')),
  (select result from expired_accounting), 'a delayed accepted plan cannot reopen an expired issue') from planned;

create temp table foreman_handoff as
select owner.* from root_owner root
cross join lateral public.acquire_factory_workflow_ownership(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, gen_random_uuid()) owner
where root.scenario = 'stale-owner';
create temp table stale_foreman as select pg_temp.settle_foreman('stale-owner', outcome) as result from planned;
select ok((select result->>'status' = 'stale' and result->>'code' = 'ownership_lost'
  and result#>>'{usage,inputTokens}' = '12' and result->'commands' = '[]'::jsonb and not result ? 'planJson'
  from stale_foreman), 'an exact old owner settles usage after handoff without appending a domain plan');
update public.sessions session set phase_status = 'rejected' from root_owner root
where root.scenario = 'stale-owner' and session.id = root."sessionId";
create temp table late_foreman as select pg_temp.settle_foreman('stale-owner',
  '{"status":"accounting","usage":{"inputTokens":20,"outputTokens":7,"costUsd":0.09},"providerReceiptId":"fixture-response"}') as result;
select ok((select result->>'status' = 'stale' and result#>>'{usage,inputTokens}' = '20'
  and result#>>'{usage,outputTokens}' = '7' and (result#>>'{usage,costUsd}')::numeric = 0.09
  from late_foreman), 'a later absolute receipt on the same issue can raise debit without changing terminal ownership');
select is((select pg_temp.settle_foreman('stale-owner', outcome) from planned), (select result from late_foreman),
  'reordered receipt cannot reduce measured usage or revive a stale plan');
select is(pg_temp.settle_foreman('unknown-usage',
  '{"status":"blocked","code":"timeout","usage":{"inputTokens":4,"outputTokens":null,"costUsd":null}}')#>>'{status}',
  'blocked', 'provider timeout closes the attempt without a second issue');
select ok((select attempts = 1 and tokens = 50 and spend_usd = 0.20
  from pg_temp.issued_budget_delta('unknown-usage')), 'partial tokens and unknown spend keep the full conservative debit');
select ok(pg_temp.settle_foreman('unknown-usage',
  '{"status":"accounting","usage":{"inputTokens":75,"outputTokens":null,"costUsd":null}}')#>>'{usage,inputTokens}' = '75',
  'late measured input can exceed the reservation while output is unavailable');
select ok((select tokens = 75 and spend_usd = 0.20
  from pg_temp.issued_budget_delta('unknown-usage')), 'the aggregate honors a measured lower bound above the conservative reservation');
select ok(not has_table_privilege('service_role', 'internal.factory_workflow_foreman_runs', 'select')
  and not has_function_privilege('authenticated', 'public.read_factory_workflow_foreman_run(uuid,uuid,uuid,uuid)', 'execute'),
  'foreman rows and invocation identities require the service-only command boundary');

create function pg_temp.dispatch_foreman(p_ordinal integer, p_scenario text default 'narrow') returns jsonb language sql as $$
  select public.dispatch_factory_workflow_foreman_command(root."sessionId", root.workspace_id, root.factory_id,
    root.execution_generation, root.ownership_token, root.entry_occurrence_id, (ticket->>'foremanRunId')::uuid, p_ordinal)
  from root_owner root join foreman_tickets using (scenario) where root.scenario = p_scenario
$$;
select throws_ok($$select pg_temp.dispatch_foreman(2)$$, 'PT409',
  'An earlier foreman command is unresolved.', 'dispatcher refuses a child command before the route receipt');
create temp table dispatched_route as select pg_temp.dispatch_foreman(1) as receipt;
create temp table dispatched_delegate as select pg_temp.dispatch_foreman(2) as receipt;
select ok((select route.receipt->>'status' = 'accepted' and delegate.receipt->>'status' = 'accepted'
  and delegate.receipt->>'targetOccurrenceId' = route.receipt->>'targetOccurrenceId'
  and marker.source_checkpoint_run_id = root.checkpoint_run_id and marker.child_session_id <> root."sessionId"
  from dispatched_route route cross join dispatched_delegate delegate cross join root_owner root
  join internal.factory_workflow_delegations marker on marker.root_session_id = root."sessionId"
  where root.scenario = 'narrow' and marker.child_session_id::text = delegate.receipt->>'childSessionId'),
  'the persisted plan dispatches an exact native route and separately granted child in order');
select is(pg_temp.dispatch_foreman(2), (select receipt from dispatched_delegate),
  'replayed dispatch retains the original child receipt');
select is(pg_temp.settle_foreman('outside-parent-definition', outcome)->>'status', 'accepted',
  'the current owner can settle a plan before the child profile is checked') from planned;
create temp table denied_child_route as select pg_temp.dispatch_foreman(1, 'outside-parent-definition') as receipt;
create temp table denied_child as select pg_temp.dispatch_foreman(2, 'outside-parent-definition') as receipt;
select ok((select route.receipt->>'status' = 'accepted'
  and denied.receipt = '{"ordinal":2,"kind":"delegate","status":"blocked","code":"child_admission_denied"}'::jsonb
  and not exists (select 1 from internal.factory_workflow_delegations marker
    where marker.root_session_id = root."sessionId")
  from denied_child_route route cross join denied_child denied cross join root_owner root
  where root.scenario = 'outside-parent-definition'),
  'the child grant cannot exceed the parent definition and its denied ordinal is recorded');
select is(pg_temp.dispatch_foreman(2, 'outside-parent-definition'), (select receipt from denied_child),
  'a definitively denied command replays the same blocked receipt');
select is(pg_temp.dispatch_foreman(1, 'outside-parent-definition'), (select receipt from denied_child_route),
  'a denied child does not roll back the committed route');
select is(pg_temp.settle_foreman('foreman-only', outcome || jsonb_build_object(
    'planJson', deterministic.plan, 'planDigest', encode(sha256(convert_to(deterministic.plan, 'UTF8')), 'hex')))
    ->>'status', 'accepted', 'the foreman plan can contain a delegate command naming its deterministic route target')
from planned cross join lateral (select replace(plan, 'agent.child', 'policy.check') as plan) deterministic;
create temp table deterministic_route as select pg_temp.dispatch_foreman(1, 'foreman-only') as receipt;
select ok((select receipt->>'status' = 'accepted' and occurrence.node_kind = 'deterministic'
  from deterministic_route join internal.factory_workflow_node_occurrences occurrence
    on occurrence.occurrence_id::text = receipt->>'targetOccurrenceId'),
  'the first ordinal admits the exact deterministic target');
select is(pg_temp.dispatch_foreman(2, 'foreman-only'),
  '{"ordinal":2,"kind":"delegate","status":"blocked","code":"no_authorized_target"}'::jsonb,
  'a deterministic target writes a terminal delegate blocker');
select is(pg_temp.dispatch_foreman(1, 'foreman-only'), (select receipt from deterministic_route),
  'the delegate blocker preserves the deterministic route receipt');

select throws_ok($$select public.dispatch_factory_workflow_foreman_command(
  root."sessionId",root.workspace_id,root.factory_id,root.execution_generation,root.ownership_token,
  other.entry_occurrence_id,(invocation.ticket->>'foremanRunId')::uuid,2)
from root_owner root join foreman_tickets invocation using (scenario)
cross join root_owner other where root.scenario='narrow' and other.scenario='foreman-only'$$,
  'PT409','The accepted foreman run is unavailable.',
  'an accepted plan cannot delegate against a different route occurrence');
select throws_ok($$select public.dispatch_factory_workflow_foreman_command(
  root."sessionId",root.workspace_id,root.factory_id,root.execution_generation,root.ownership_token,
  root.entry_occurrence_id,(other.ticket->>'foremanRunId')::uuid,2)
from root_owner root cross join foreman_tickets other
where root.scenario='narrow' and other.scenario='foreman-only'$$,
  'PT409','The accepted foreman run is unavailable.',
  'another root’s accepted plan cannot supply this route occurrence’s delegate command');

select is(pg_temp.settle_foreman('clarified-delegate',outcome || jsonb_build_object(
  'planJson',low_confidence.plan,'planDigest',encode(sha256(convert_to(low_confidence.plan,'UTF8')),'hex')))->>'status',
  'accepted','a low-confidence plan still has an ordered route and delegate intent')
from planned cross join lateral (
  select jsonb_set(plan::jsonb,'{commands,0,decision,confidence}','0.1')::text as plan
) low_confidence;
select is(pg_temp.dispatch_foreman(1,'clarified-delegate')->>'resolution','clarification',
  'the bounded route records clarification instead of authorizing a child');
select is(pg_temp.dispatch_foreman(2,'clarified-delegate'),
  '{"ordinal":2,"kind":"delegate","status":"blocked","code":"no_authorized_target"}'::jsonb,
  'the guard cannot delegate from a committed clarification with no target');

select is(pg_temp.settle_foreman('moved-checkpoint', outcome)->>'status', 'accepted',
  'the plan pins the original exact parent checkpoint') from planned;
create temp table superseded_route as select pg_temp.dispatch_foreman(1, 'moved-checkpoint') as receipt;
update public.sessions session set archived_at = null, phase_status = 'in_progress'
from root_owner root where root.scenario = 'moved-checkpoint' and session.id = root."sessionId";
create temp table next_parent_source as
select root."sessionId", pg_temp.adopt_source_checkpoint(root."sessionId", enqueued.job_id,
  (select current_artifact_version from public.sessions where id = root."sessionId")) as checkpoint_run_id
from root_owner root
cross join lateral public.enqueue_session_job_with_run(root."sessionId", root.workspace_id,
  pg_temp.op651_id(32), p_run_type => 'code') enqueued
where root.scenario = 'moved-checkpoint';
update public.sessions session set archived_at = clock_timestamp(), phase_status = 'approved'
from next_parent_source next where session.id = next."sessionId";
select ok((select current.run_id <> original.run_id and current.output_sha = original.output_sha
  from next_parent_source next join root_owner root using ("sessionId")
  join public.session_git_checkpoints current on current.run_id = next.checkpoint_run_id
  join public.session_git_checkpoints original on original.run_id = root.checkpoint_run_id),
  'the accepted parent head advances to a new exact checkpoint at the same Git commit');
create temp table stale_source_child as select pg_temp.dispatch_foreman(2, 'moved-checkpoint') as receipt;
select is((select receipt->>'code' from stale_source_child), 'checkpoint_stale',
  'a superseded parent checkpoint terminates the old delegate command');
select is(pg_temp.dispatch_foreman(2, 'moved-checkpoint'), (select receipt from stale_source_child),
  'the exact stale checkpoint denial is retained across retries');
select is(pg_temp.dispatch_foreman(1, 'moved-checkpoint'), (select receipt from superseded_route),
  'moving the checkpoint preserves the first route receipt');

select is(pg_temp.settle_foreman('child-limit', outcome)->>'status', 'accepted',
  'the first child-limit plan settles') from planned;
create temp table first_capped_route as select pg_temp.dispatch_foreman(1, 'child-limit') as receipt;
create temp table first_capped_child as
select child.* from root_owner root cross join first_capped_route route
cross join lateral public.admit_factory_workflow_delegated_session(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, root."sessionId", (route.receipt->>'targetOccurrenceId')::uuid,
  root.checkpoint_run_id, '  Child  ', '  Inspect the checkpoint.  ') child
where root.scenario = 'child-limit';
select is(pg_temp.dispatch_foreman(2, 'child-limit')->>'childSessionId',
  (select child_session_id::text from first_capped_child),
  'a matching prior native child admission can be read already at the root child limit');

-- A second occurrence of the same route exercises a fresh admission at the
-- aggregate limit, with its own real route, invocation and ordinal receipts.
with later as (
  insert into internal.factory_workflow_node_occurrences(root_session_id, node_id, node_kind, admitted_generation)
  select root."sessionId", 'route.choose', 'route', root.execution_generation
  from root_owner root where root.scenario = 'child-limit'
  returning root_session_id, occurrence_id
)
update root_owner root set entry_occurrence_id = later.occurrence_id
from later where root."sessionId" = later.root_session_id;
update foreman_tickets set ticket = pg_temp.begin_foreman('child-limit') where scenario = 'child-limit';
select is(pg_temp.settle_foreman('child-limit', outcome)->>'status', 'accepted',
  'a later route can plan without granting another child') from planned;
create temp table second_capped_route as select pg_temp.dispatch_foreman(1, 'child-limit') as receipt;
create temp table second_capped_child as select pg_temp.dispatch_foreman(2, 'child-limit') as receipt;
select ok((select route.receipt->>'status' = 'accepted' and denied.receipt->>'code' = 'child_limit_reached'
  and (select count(*) from internal.factory_workflow_delegations marker where marker.root_session_id = root."sessionId") = 1
  from second_capped_route route cross join second_capped_child denied cross join root_owner root
  where root.scenario = 'child-limit'),
  'the total child limit durably blocks only the new delegate ordinal');
select is(pg_temp.dispatch_foreman(2, 'child-limit'), (select receipt from second_capped_child),
  'a total-child denial replays its terminal receipt');

select is(pg_temp.settle_foreman('conflicting-intent', outcome)->>'status', 'accepted',
  'the foreman can settle before another caller seals different child work') from planned;
create temp table conflicting_route as select pg_temp.dispatch_foreman(1, 'conflicting-intent') as receipt;
create temp table original_child_intent as
select child.* from root_owner root cross join conflicting_route route
cross join lateral public.admit_factory_workflow_delegated_session(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, root."sessionId", (route.receipt->>'targetOccurrenceId')::uuid,
  root.checkpoint_run_id, 'Different sealed work', 'Inspect the checkpoint.') child
where root.scenario = 'conflicting-intent';
create temp table conflicting_child as select pg_temp.dispatch_foreman(2, 'conflicting-intent') as receipt;
select ok((select denied.receipt = '{"ordinal":2,"kind":"delegate","status":"blocked","code":"child_intent_conflict"}'::jsonb
  and marker.child_session_id = original.child_session_id and marker.title_sha256 =
    encode(sha256(convert_to('Different sealed work', 'UTF8')), 'hex')
  from conflicting_child denied cross join original_child_intent original
  join internal.factory_workflow_delegations marker on marker.child_session_id = original.child_session_id),
  'a differing sealed child intent produces a blocked receipt and preserves the original child');
select is(pg_temp.dispatch_foreman(2, 'conflicting-intent'), (select receipt from conflicting_child),
  'a sealed intent conflict replays the same blocked receipt');
select is(pg_temp.dispatch_foreman(1, 'conflicting-intent'), (select receipt from conflicting_route),
  'a sealed child conflict preserves the original route receipt');

create temp table read_plans as
select scenario, jsonb_build_object('status', 'accepted', 'planJson', raw.plan,
  'planDigest', encode(sha256(convert_to(raw.plan, 'UTF8')), 'hex'),
  'usage', '{"inputTokens":12,"outputTokens":3,"costUsd":0.05}'::jsonb) as outcome
from planned cross join dispatched_delegate child
cross join lateral (
  select jsonb_build_object('kind','read_child','childRef','child-'||(child.receipt->>'childSessionId')) as command
) child_read
cross join lateral (values
  ('read-only', jsonb_build_object('version',1,'commands',jsonb_build_array(child_read.command))::text),
  ('route-and-read', jsonb_build_object('version',1,'commands',
    jsonb_build_array(planned.plan::jsonb#>'{commands,0}',child_read.command))::text)
) raw(scenario, plan);
select throws_ok($$select pg_temp.settle_foreman('read-after-route', outcome) from read_plans
  where scenario = 'read-only'$$, '22023', 'Invalid foreman plan.',
  'a plan that only reads a child cannot consume the route');
select is(pg_temp.settle_foreman('read-after-route', outcome)->>'status', 'accepted',
  'a route-first plan can also inspect an offered child') from read_plans where scenario = 'route-and-read';
create temp table read_first_route as select pg_temp.dispatch_foreman(1, 'read-after-route') as receipt;
select ok((select receipt->>'status' = 'accepted' and receipt->>'targetOccurrenceId' is not null
  from read_first_route), 'the route is committed before child inspection');
select is(pg_temp.dispatch_foreman(2, 'read-after-route'),
  '{"ordinal":2,"kind":"read_child","status":"blocked","code":"child_unavailable"}'::jsonb,
  'a real child from another root in the same factory is not offered or disclosed');
select is(pg_temp.dispatch_foreman(1, 'read-after-route'), (select receipt from read_first_route),
  'a blocked child read leaves the committed route available for continuation');
select is(pg_temp.settle_foreman('late-cost', outcome)->>'status', 'accepted',
  'a plan may settle before its final spend receipt') from planned;
create temp table late_cost_route as select pg_temp.dispatch_foreman(1, 'late-cost') as receipt;
select is((select receipt->>'status' from late_cost_route), 'accepted', 'route commits before the late spend receipt');
select is((pg_temp.settle_foreman('late-cost',
  '{"status":"accounting","usage":{"inputTokens":null,"outputTokens":null,"costUsd":0.21},"providerReceiptId":"fixture-response"}')#>>'{usage,costUsd}')::numeric,
  0.21::numeric, 'exact late spend is retained over the original reservation');
select is(pg_temp.dispatch_foreman(1, 'late-cost'), (select receipt from late_cost_route),
  'known late overrun still returns the already committed route receipt');
create temp table late_cost_delegate as select pg_temp.dispatch_foreman(2, 'late-cost') as receipt;
select ok((select receipt->>'status' = 'blocked' and receipt->>'code' = 'budget_exhausted' from late_cost_delegate)
  and not exists (select 1 from root_owner root join internal.factory_workflow_delegations marker
    on marker.root_session_id = root."sessionId" where root.scenario = 'late-cost'),
  'known late overrun blocks fresh child admission and records its terminal receipt');
select is(pg_temp.dispatch_foreman(2, 'late-cost'), (select receipt from late_cost_delegate),
  'replayed budget denial returns the same receipt');

create temp table fenced_inflight_root as
select 'fenced-inflight'::text as scenario, scope.*, admitted.*,
  pg_temp.adopt_source_checkpoint(admitted."sessionId", admitted."jobId") as checkpoint_run_id
from op651_scope scope
cross join lateral jsonb_to_record(pg_temp.op651_create_service_root(107, 'Grant fence during foreman inference'))
  admitted("sessionId" uuid, "jobId" uuid, "runId" uuid);
insert into root_owner
select root.*, registered.graph_revision_id, started.*
from fenced_inflight_root root
join public.session_factory_admission_inputs pin on pin.session_id = root."sessionId"
cross join route_graph graph
cross join lateral public.register_factory_workflow_graph_revision(
  pin.workspace_id, pin.factory_id, pin.definition_revision_id, pin.definition_digest,
  graph.body, encode(sha256(convert_to(graph.body, 'UTF8')), 'hex')) registered
cross join lateral public.start_factory_workflow_graph_execution(root."sessionId", root.workspace_id, root.factory_id,
  registered.graph_revision_id, root.checkpoint_run_id) started
where graph.scenario = 'narrow';
insert into foreman_tickets select scenario, pg_temp.begin_foreman(scenario)
from root_owner where scenario = 'fenced-inflight';

select is(pg_temp.settle_foreman('revoked-authority', outcome)->>'status', 'accepted',
  'the scoped provider result can settle before a grant revocation')
from planned;
select ok(revoked.revoked_at is not null, 'the factory manager revokes the enrolled grant')
from op651_grant approved cross join lateral public.revoke_factory_execution_grant(
  approved.workspace_id, approved.factory_id, pg_temp.op651_id(1), approved.id, approved.version, 'Foreman fixture revocation') revoked;
select throws_ok($$select pg_temp.dispatch_foreman(1, 'revoked-authority')$$,
  '42501', 'Execution grant is unavailable or does not authorize these resources.',
  'fresh dispatch rechecks the live grant after recording the model plan');
select is(pg_temp.dispatch_foreman(2), (select receipt from dispatched_delegate),
  'previously dispatched child receipts survive the grant revocation');

select throws_ok($$select pg_temp.begin_foreman('outside-parent-grant')$$,
  '42501', 'Execution grant is unavailable or does not authorize these resources.',
  'a new provider issue is denied after the pinned grant revocation');
select ok(pg_temp.read_foreman('outside-parent-grant') is null,
  'denied fresh issuance leaves no provider hold');
select ok((select result->>'status' = 'stale' and result->>'code' = 'ownership_lost'
  and result->'commands' = '[]'::jsonb and result#>>'{usage,inputTokens}' = '12'
  from planned cross join lateral (select pg_temp.settle_foreman('fenced-inflight', outcome) as result) settled),
  'a revoked grant preserves exact in-flight usage while refusing to accept its plan');
select ok((select replay->>'status' = 'existing' and replay#>>'{run,status}' = 'accepted'
    and not (replay->'run' ?| array['issueId', 'encryptedCredential', 'ownershipToken'])
  from (select pg_temp.begin_foreman('narrow') as replay) resumed),
  'a historic foreman enrollment replays its plan and receipts without another permit');
select ok(has_function_privilege('service_role',
    'public.start_factory_workflow_graph_execution(uuid,uuid,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated',
    'public.start_factory_workflow_graph_execution(uuid,uuid,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('service_role',
    'internal.recheck_factory_workflow_delegation_lineage(uuid,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('service_role',
    'internal.is_enrollable_factory_workflow_foreman(uuid,uuid,jsonb)', 'execute'),
  'the service enrollment RPC retains its execute grant while both helpers remain private');

select ok((select not replay.created and replay.ownership_token is null
    and (replay.execution_generation, replay.entry_occurrence_id) =
      (root.execution_generation, root.entry_occurrence_id)
  from root_owner root cross join lateral public.start_factory_workflow_graph_execution(root."sessionId",
    root.workspace_id, root.factory_id, root.graph_revision_id, root.checkpoint_run_id) replay
  where root.scenario = 'narrow'), 'an archived approved root replays the exact enrollment without another token');
select throws_ok($$select replay.* from root_owner root
  cross join lateral public.start_factory_workflow_graph_execution(root."sessionId",
    root.workspace_id, root.factory_id, root.graph_revision_id, gen_random_uuid()) replay
  where root.scenario = 'narrow'$$, 'PT409', 'The root session already has a different workflow or input run.',
  'the exact enrollment replay rejects a conflicting input before fresh enrollment');

-- The foreman model registry: exact Codex models only, written only by migrations.
select is((select array_agg(agent_provider || ':' || model order by agent_provider, model)
    from internal.factory_workflow_foreman_models),
  array['codex:gpt-5.4-mini', 'codex:gpt-5.4-mini-2026-03-17', 'codex:gpt-5.5', 'codex:gpt-5.5-2026-04-23',
    'codex:gpt-6.3-astra', 'codex:gpt-6.3-astra-2026-12-11'],
  'the foreman model registry matches FOREMAN_MODELS in foreman-provider-route.ts');
-- OpenRouter models are gated by pattern and this denylist instead.
select is((select coalesce(array_agg(model order by model), '{}') from internal.factory_workflow_foreman_model_denylist),
  array[]::text[],
  'the foreman OpenRouter denylist matches FOREMAN_OPENROUTER_DENYLIST in foreman-provider-route.ts');
select ok(not has_table_privilege(role_name, 'internal.factory_workflow_foreman_models', privilege),
  format('%s has no %s on the foreman model registry', role_name, privilege))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;

-- Enrollment and issue read the denylist: once its exact model is denied, the
-- activated OpenRouter profile no longer backs a route.
create temp table openrouter_route as
select scope.workspace_id, scope.factory_id, graph.body::jsonb as plan
from op651_scope scope cross join route_graph graph where graph.scenario = 'openrouter-profile';
select ok((select internal.is_enrollable_factory_workflow_foreman(workspace_id, factory_id, plan) from openrouter_route),
  'an OpenRouter foreman profile enrolls');
insert into internal.factory_workflow_foreman_model_denylist (model, reason)
values ('openrouter/anthropic/claude-opus-5.5', 'Denied by the enrollment test.');
select ok((select not internal.is_enrollable_factory_workflow_foreman(workspace_id, factory_id, plan) from openrouter_route),
  'the same activated profile cannot enroll once its model is denylisted');

select * from finish();
rollback;
