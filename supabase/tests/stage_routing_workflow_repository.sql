begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 68120000
\set op653_test_validation_seconds 600
\ir fixtures/factory_workflow_repository_delivery.psql

-- A repository validation attempt starts on the routing of the stage it runs.
-- Pause and resume retire the fixture's validation attempt; maintenance then
-- admits a fresh validation session. Before a worker claims it, that session
-- is repinned to its definition with a version 2 policy, stage scope and a
-- routed decision for its one stage, written as the table owner (as in
-- stage_aware_routing_execution.sql).

create function pg_temp.change_repository_workflow(p_action text, p_request_slot integer)
returns jsonb language sql as $$
  select public.control_factory_workflow_lifecycle(owner."sessionId", owner.workspace_id, owner.factory_id,
    state.generation, pg_temp.op651_id(p_request_slot), p_action)
  from multi_owner owner join internal.factory_workflow_executions state on state.root_session_id = owner."sessionId"
$$;
select is(pg_temp.change_repository_workflow('pause', 460)->>'lifecycleStatus', 'paused',
  'pause retires the fixture''s validation attempt');
select is(pg_temp.change_repository_workflow('resume', 461)->>'lifecycleStatus', 'running',
  'resume returns the workflow to its running state');
select is(public.dispatch_next_factory_workflow_repository_validation(), true,
  'maintenance admits a fresh validation job');

create temp table validated_session as
select marker.session_id from internal.factory_workflow_repository_validation_jobs marker
join multi_join exact on marker.join_id = (exact.receipt->>'joinId')::uuid
order by marker.admitted_generation desc limit 1;
create function pg_temp.with_policy(p_body jsonb) returns jsonb language sql immutable as $$
  select p_body || '{"modelRouting":{"version":2,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}}'::jsonb
$$;
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select pg_temp.op651_id(121), base.workspace_id, base.factory_id, 1, body.text,
  encode(sha256(convert_to(body.text, 'UTF8')), 'hex'), pg_temp.op651_id(21)
from validated_session validated
join public.session_factory_admission_inputs pin on pin.session_id = validated.session_id
join public.factory_definition_revisions base on base.id = pin.definition_revision_id
cross join lateral (select pg_temp.with_policy(base.definition_json::jsonb)::text as text) body;
create temp table routed_revision as
select id, canonical_digest, definition_json::jsonb as body from public.factory_definition_revisions
where id = pg_temp.op651_id(121);

create function pg_temp.routed_execution(p_model text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'configuration', jsonb_build_object('agentId', revision.body#>'{implementationAgent,agentId}',
      'definitionRevisionId', revision.id, 'harness', 'codex', 'modelKey', 'openai/' || p_model, 'workerRuntime', 'node'),
    'modelName', p_model, 'effort', 'low', 'sandboxProvider', 'e2b',
    'sandboxConnectionRevision', connection.connection_revision, 'definitionDigest', revision.canonical_digest,
    'credentialBindingId', revision.body->>'credentialBindingId',
    'implementationAgent', (revision.body->'implementationAgent') - 'promptMd'::text,
    'benchmarkCandidateKey', 'inspect-output-key')
  from routed_revision revision
  cross join public.workspace_e2b_sandbox_connections connection
  where connection.workspace_id = pg_temp.op651_id(11)
$$;

set constraints all immediate;
alter table public.sessions disable trigger preserve_session_factory_definition_pin;
update public.sessions set factory_definition_revision_id = pg_temp.op651_id(121)
where id = (select session_id from validated_session);
alter table public.sessions enable trigger preserve_session_factory_definition_pin;
alter table public.session_factory_admission_inputs disable trigger user;
update public.session_factory_admission_inputs admission
set definition_revision_id = revision.id, definition_digest = revision.canonical_digest, routing_scope = 'stage'
from routed_revision revision where admission.session_id = (select session_id from validated_session);
alter table public.session_factory_admission_inputs enable trigger user;
insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
  activation_number, stage_position, stage_slug, decision, execution)
select admission.session_id, pg_temp.op651_id(32), admission.workspace_id, admission.factory_id,
  admission.activation_number, 1, 'inspect-output',
  jsonb_build_object('version', 1, 'mode', 'active', 'disposition', 'selected',
    'configuration', execution->'configuration', 'benchmarkCandidateKey', execution->'benchmarkCandidateKey'),
  execution
from public.session_factory_admission_inputs admission
cross join pg_temp.routed_execution('gpt-5.5-routed-validation') execution
where admission.session_id = (select session_id from validated_session);
set constraints all deferred;

create temp table routed_claim as select pg_temp.claim_multi_join() as claim;
select is((select claim->>'kind' from routed_claim), 'repository', 'the worker starts the repository validation attempt');
select is((select claim->>'parentSessionId' from routed_claim), (select session_id::text from validated_session),
  'the attempt runs in the repinned validation session');
select is((select format('%s/%s', run.model_provider, run.model_name) from routed_claim
    join public.agent_runs run on run.id = (claim->>'runId')::uuid), 'codex/gpt-5.5-routed-validation',
  'a repository validation starts on the routing of the stage it runs');

select * from finish();
rollback;
