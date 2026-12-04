begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 68110000
\set op651_open_groups true
\set op651_parallel_only true
\set op652_join_evidence true
\ir fixtures/factory_workflow_branch.psql
\ir fixtures/stage_routing_lifecycle_legacy.psql

-- Stage-scoped routing in workflow children and joins. A stage routing
-- decision is written as the table owner here, as in
-- stage_aware_routing_execution.sql; this suite checks what the workflow does
-- with it.

create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then return sqlstate || ' ' || sqlerrm;
end;
$$;

-- A routed execution of p_revision's own implementation agent on another model.
create function pg_temp.routed_execution(p_revision uuid, p_model text, p_key text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'configuration', jsonb_build_object('agentId', revision.definition_json::jsonb#>'{implementationAgent,agentId}',
      'definitionRevisionId', revision.id, 'harness', 'codex', 'modelKey', 'openai/' || p_model, 'workerRuntime', 'node'),
    'modelName', p_model, 'effort', 'low', 'sandboxProvider', 'e2b',
    'sandboxConnectionRevision', connection.connection_revision, 'definitionDigest', revision.canonical_digest,
    'credentialBindingId', revision.definition_json::jsonb->>'credentialBindingId',
    'implementationAgent', (revision.definition_json::jsonb->'implementationAgent') - 'promptMd'::text,
    'benchmarkCandidateKey', p_key)
  from public.factory_definition_revisions revision
  cross join public.workspace_e2b_sandbox_connections connection
  where revision.id = p_revision and connection.workspace_id = revision.workspace_id
$$;
create function pg_temp.routed_decision(p_execution jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'mode', 'active', 'disposition', 'selected',
    'configuration', p_execution->'configuration', 'benchmarkCandidateKey', p_execution->'benchmarkCandidateKey')
$$;
-- Writes an active decision for one unrouted stage of a stage-scoped session.
create function pg_temp.route_stage(p_session uuid, p_stage uuid, p_position integer, p_slug text, p_model text)
returns void language plpgsql as $$
declare admission public.session_factory_admission_inputs;
begin
  select * into strict admission from public.session_factory_admission_inputs where session_id = p_session;
  insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
    activation_number, stage_position, stage_slug, decision, execution)
  values (p_session, p_stage, admission.workspace_id, admission.factory_id, admission.activation_number, p_position,
    p_slug, pg_temp.routed_decision(pg_temp.routed_execution(admission.definition_revision_id, p_model, p_slug || '-key')),
    pg_temp.routed_execution(admission.definition_revision_id, p_model, p_slug || '-key'));
end;
$$;
create function pg_temp.with_policy(p_body jsonb) returns jsonb language sql immutable as $$
  select p_body || '{"modelRouting":{"version":2,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}}'::jsonb
$$;
create function pg_temp.add_revision(p_slot integer, p_body jsonb) returns uuid language sql as $$
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.op651_id(p_slot), workspace_id, factory_id, 1, p_body::text,
    encode(sha256(convert_to(p_body::text, 'UTF8')), 'hex'), pg_temp.op651_id(21)
  from op651_scope
  returning id
$$;

-- Workflow children ---------------------------------------------------------------------------------
--
-- A child target with a second stage and a version 2 policy. Its admission is
-- stage-scoped. A test trigger can route the second stage as the admission
-- is written, as a reviewed policy would.

-- The root is created first, on the active definition.
create temp table child_root as
select scope.*, session.*, pg_temp.adopt_source_checkpoint(session."sessionId", session."jobId") as checkpoint_run_id
from op651_scope scope
cross join lateral jsonb_to_record(pg_temp.op651_create_service_root(130, 'Two-stage child root')) session(
  "sessionId" uuid, "jobId" uuid, "runId" uuid);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
values (pg_temp.op651_id(320), pg_temp.op651_id(31), pg_temp.op651_id(11), 2, 'verify-output', 'Verify output');
select pg_temp.add_revision(120, pg_temp.with_policy(jsonb_set(body::jsonb, '{stages}', (body::jsonb->'stages')
  || jsonb_build_array((body::jsonb#>'{stages,0}') || jsonb_build_object('id', pg_temp.op651_id(320),
    'slug', 'verify-output', 'name', 'Verify output', 'promptTemplateMd', 'Verify the admitted output.')))))
from scoped_revisions where scenario = 'narrow';
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, pg_temp.op651_id(120), 6, pg_temp.op651_id(21) from op651_scope;

create temp table child_routing(enabled boolean not null);
insert into child_routing values (false);
create function pg_temp.route_child_stage() returns trigger language plpgsql as $$
begin
  if (select enabled from child_routing) and new.definition_revision_id = pg_temp.op651_id(120) then
    perform pg_temp.route_stage(new.session_id, pg_temp.op651_id(320), 2, 'verify-output', 'gpt-5.5-routed-child');
  end if;
  return null;
end;
$$;
create trigger zz_stage_routing_workflow_child after insert on public.session_factory_admission_inputs
for each row execute function pg_temp.route_child_stage();

-- A root whose graph delegates both branches to the two-stage child target.
-- Graph registration refuses a child target that holds a routing policy, so
-- the stage check at child admission is defence in depth. The registration
-- guard is lifted for this graph only.
create temp table enrollable_delegation as
select pg_get_functiondef('internal.is_enrollable_factory_workflow_delegation(uuid,uuid,jsonb)'::regprocedure) as body;
create function pg_temp.lift_policy_guard(p_lift boolean) returns void language plpgsql as $$
declare
  guard text := 'and not (revision.definition_json::jsonb ? ''modelRouting'')';
  original text := (select body from enrollable_delegation);
begin
  if strpos(original, guard) = 0 then raise exception 'The registration guard moved.'; end if;
  execute case when p_lift then replace(original, guard, '') else original end;
end;
$$;
select pg_temp.lift_policy_guard(true);
create temp table child_owner as
select root.*, started.*
from child_root root
join public.session_factory_admission_inputs pin on pin.session_id = root."sessionId"
cross join branch_graphs graph
cross join lateral (select jsonb_set(jsonb_set(graph.body::jsonb,
    '{delegationPolicy,targets,agent.required}', jsonb_build_object('definitionRevisionId', revision.id,
      'definitionDigest', revision.canonical_digest)),
    '{delegationPolicy,targets,agent.optional}', jsonb_build_object('definitionRevisionId', revision.id,
      'definitionDigest', revision.canonical_digest))::text as body
  from public.factory_definition_revisions revision where revision.id = pg_temp.op651_id(120)) child_graph
cross join lateral public.register_factory_workflow_graph_revision(
  pin.workspace_id, pin.factory_id, pin.definition_revision_id, pin.definition_digest,
  child_graph.body, encode(sha256(convert_to(child_graph.body, 'UTF8')), 'hex')) registered
cross join lateral public.start_factory_workflow_graph_execution(root."sessionId", root.workspace_id, root.factory_id,
  registered.graph_revision_id, root.checkpoint_run_id) started
where graph.scenario = 'parallel';
select pg_temp.lift_policy_guard(false);
create temp table child_group as
select opened.* from child_owner owner
cross join lateral public.open_factory_workflow_branch_group(owner."sessionId", owner.workspace_id, owner.factory_id,
  owner.execution_generation, owner.ownership_token, owner.entry_occurrence_id, owner.checkpoint_run_id) opened;
create function pg_temp.admit_child(p_edge text) returns text language sql as $$
  select pg_temp.try(format('select * from public.admit_factory_workflow_branch_slot(%L, %L, %L, %L, %L, %L, %L)',
    owner."sessionId", owner.workspace_id, owner.factory_id, owner.execution_generation, owner.ownership_token,
    grp.group_id, p_edge))
  from child_owner owner cross join child_group grp
$$;
create function pg_temp.child_of(p_edge text) returns public.sessions language sql stable as $$
  select session.* from internal.factory_workflow_branch_slots slot
  join child_group grp on grp.group_id = slot.group_id
  join internal.factory_workflow_delegations child on child.source_branch_slot_id = slot.slot_id
  join public.sessions session on session.id = child.child_session_id
  where slot.branch_edge_id = p_edge
$$;
-- Runs p_sql once with the previous child admission body, rolled back.
create function pg_temp.with_legacy_child(p_sql text) returns text language plpgsql as $$
declare outcome text;
begin
  begin
    execute (select body from stage_routing_legacy_bodies where name = 'internal.create_factory_workflow_child');
    outcome := pg_temp.try(p_sql);
    raise exception using errcode = 'P7777', message = 'Roll back the previous body.';
  exception when sqlstate 'P7777' then
    null;
  end;
  return outcome;
end;
$$;

update child_routing set enabled = true;
select is(pg_temp.with_legacy_child($$select pg_temp.admit_child('run.required')$$), 'ok',
  'the previous child admission admitted a child whose later stage was routed');
select is(pg_temp.admit_child('run.required'),
  'PT422 The admitted child must retain the exact frozen execution profile.',
  'a workflow child is refused when any selected stage would run on a routed execution');
update child_routing set enabled = false;
select is(pg_temp.admit_child('run.required'), 'ok', 'a stage-scoped child with no routed stage is admitted');
select is((select format('%s:%s', admission.routing_scope, admission.selected_stage_ids)
    from public.session_factory_admission_inputs admission where admission.session_id = (pg_temp.child_of('run.required')).id),
  format('stage:{%s,%s}', pg_temp.op651_id(32), pg_temp.op651_id(320)),
  'the admitted child is stage-scoped over both stages');
select is((select count(*) from public.session_factory_stage_routing_decisions
    where session_id = (pg_temp.child_of('run.required')).id), 0::bigint,
  'the admitted child has no routed stage');

drop trigger zz_stage_routing_workflow_child on public.session_factory_admission_inputs;

-- Joins ----------------------------------------------------------------------------------------------
--
-- The parent's integration attempt starts on the routing of the stage it runs.

create function pg_temp.retain_join_branch(p_edge text, p_sha text) returns uuid language plpgsql as $$
declare slot record; owner record; group_id uuid; retained uuid;
begin
  select * into strict slot from pg_temp.admit_slot('parallel', p_edge);
  update public.agent_jobs set status = 'running', attempt_count = 1,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
  where id = slot.job_id;
  perform pg_temp.adopt_branch_code(slot.child_session_id, slot.job_id, p_sha);
  perform pg_temp.approve_branch(slot.child_session_id);
  select * into strict owner from branch_owner root where root.scenario = 'parallel';
  select groups.group_id into strict group_id from branch_groups groups where groups.scenario = 'parallel';
  select outcome.outcome_id into strict retained from public.record_factory_workflow_branch_outcome(
    owner."sessionId", owner.workspace_id, owner.factory_id, owner.execution_generation, owner.ownership_token,
    group_id, p_edge, slot.job_id, 1, slot.run_id) outcome;
  return retained;
end;
$$;
create temp table join_outcomes as
select pg_temp.retain_join_branch('run.required', repeat('b', 40)) as required,
  pg_temp.retain_join_branch('run.optional', repeat('c', 40)) as optional;

-- Repin the parent to the same definition with a version 2 policy, stage
-- scope, and a routed decision for its one stage.
select pg_temp.add_revision(121, pg_temp.with_policy(body::jsonb)) from scoped_revisions where scenario = 'root';
set constraints all immediate;
alter table public.sessions disable trigger preserve_session_factory_definition_pin;
update public.sessions set factory_definition_revision_id = pg_temp.op651_id(121)
where id = (select "sessionId" from branch_owner where scenario = 'parallel');
alter table public.sessions enable trigger preserve_session_factory_definition_pin;
alter table public.session_factory_admission_inputs disable trigger user;
update public.session_factory_admission_inputs admission
set definition_revision_id = revision.id, definition_digest = revision.canonical_digest, routing_scope = 'stage'
from public.factory_definition_revisions revision
where revision.id = pg_temp.op651_id(121) and admission.session_id = (select "sessionId" from branch_owner where scenario = 'parallel');
alter table public.session_factory_admission_inputs enable trigger user;
select pg_temp.route_stage("sessionId", pg_temp.op651_id(32), 1, 'inspect-output', 'gpt-5.5-routed-join')
from branch_owner where scenario = 'parallel';
set constraints all deferred;

create temp table join_receipt as
select public.enqueue_factory_workflow_join_for_user(root."sessionId", root.workspace_id, root.factory_id,
  pg_temp.op651_id(1), root.execution_generation, pg_temp.op651_id(222), groups.group_id, root.checkpoint_run_id,
  array[outcome.required, outcome.optional]) as receipt
from branch_owner root join branch_groups groups using (scenario) cross join join_outcomes outcome
where root.scenario = 'parallel';
-- Keep the queued child jobs out of the way of the join claim.
update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 day'
where workspace_id = pg_temp.op651_id(11) and status = 'queued'
  and id <> (select (receipt->>'jobId')::uuid from join_receipt);
create temp table join_claim as
select public.start_factory_workflow_join_attempt(job.id, job.workspace_id, job.session_id, job.attempt_count,
  clock_timestamp() + interval '10 minutes') as claim
from public.claim_next_agent_job(false, 3, 'node') job;
select is((select claim->>'kind' from join_claim), 'started', 'the routed parent starts its integration attempt');
select is((select claim->>'runId' from join_claim), (select receipt->>'runId' from join_receipt),
  'the attempt starts the admitted join run');
select is((select format('%s/%s', run.model_provider, run.model_name) from join_claim
    join public.agent_runs run on run.id = (claim->>'runId')::uuid), 'codex/gpt-5.5-routed-join',
  'a workflow join starts on the routing of its marker stage');

select * from finish();
rollback;
