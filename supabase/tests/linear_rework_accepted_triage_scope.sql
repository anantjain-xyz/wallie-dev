-- The first approval of a triage session freezes its accepted scope, so a rerun
-- could never be approved. Linear Rework must leave the approved session alone.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

\ir fixtures/session_specification_setup.psql
\ir fixtures/factory_workflow_triage_graph.psql
select public.set_git_continuity_release(true, revision, 'accepted triage rework') from public.get_git_continuity_release_state() where not enabled;
select pg_temp.spec_activate(1, true, pg_temp.spec_id(30), single_stage=>true);
select * from pg_temp.configure_op649_graph('scope.continue', 0);
select public.save_factory_linear_stage_routing(pg_temp.spec_id(2),pg_temp.spec_factory(),pg_temp.spec_id(1),'investigate');
create temp table main_spec as
select created.* from (select definition.canonical_digest from public.factory_definition_activations activation
    join public.factory_definition_revisions definition on definition.id=activation.revision_id
    where activation.factory_id=pg_temp.spec_factory() order by activation.activation_number desc limit 1) active
  cross join lateral public.create_session_command_once(pg_temp.spec_id(2),pg_temp.spec_id(3),pg_temp.spec_id(101),repeat('a',64),
    active.canonical_digest,'Linear triage','Build the direct request.','codex','gpt-5.5','{}',
    session_linear_issue_id=>'SPEC-101', session_linear_issue_url=>'https://linear.app/fixture/issue/SPEC-101',
    selected_stage_ids=>array[pg_temp.spec_id(11)],target_factory_id=>pg_temp.spec_factory(),draft_specification=>true) created;
create temp table spec_targets(label text primary key, session_id uuid not null);
insert into spec_targets select 'main', session_id from main_spec;
\ir fixtures/session_specification_publication.psql
create function pg_temp.approve_main() returns text language sql as $$
  select approved.phase_status::text from public.sessions session cross join lateral public.approve_session_stage(
    session.id,session.workspace_id,session.current_stage_id,session.current_artifact_id,session.current_artifact_version,
    pg_temp.spec_id(3),'codex','gpt-5.5','code',session.artifact_review_revision) approved
  where session.id=(select session_id from main_spec)
$$;
create temp table first_run as select pg_temp.spec_start('main') id;
select pg_temp.freeze_op649_context(id) from first_run;
select ok(pg_temp.spec_publish(id,pg_temp.op649_scope_artifact('Produce the CSV.','Include dates.')),'the triage run publishes') from first_run;

create function pg_temp.move_main(p_slot integer, p_status text) returns text language sql as $$
  select transition.outcome from public.sessions session join public.workspace_linear_routing routing using (workspace_id)
  cross join lateral public.apply_observed_linear_session_transition(session.workspace_id,jsonb_build_object(
    'sessionId',session.id,'linkedIssueId',session.linear_issue_id,'issueId',pg_temp.spec_id(901),
    'spanId',pg_temp.spec_id(910+p_slot),'startedAt',now()+p_slot*interval '1 minute','issueUpdatedAt',now()+p_slot*interval '1 minute',
    'stateId',pg_temp.spec_id(930+p_slot),'teamId',pg_temp.spec_id(904),'projectId',null),
    session.updated_at,routing.updated_at,p_status,false,'codex','gpt-5.5','code') transition
  where session.id=(select session_id from main_spec)
$$;
create function pg_temp.main_state() returns jsonb language sql as $$
  select jsonb_build_object('session',to_jsonb(session)-'updated_at',
    'jobs',(select jsonb_agg(jsonb_build_array(job.id,job.status) order by job.id) from public.agent_jobs job where job.session_id=session.id),
    'completions',(select count(*) from public.session_phase_completions completion where completion.session_id=session.id))
  from public.sessions session where session.id=(select session_id from main_spec)
$$;

savepoint before_acceptance;
select is(pg_temp.move_main(1,'Rework'),'routed','Rework before the scope is accepted still reruns the stage');
rollback to savepoint before_acceptance;

select is(pg_temp.approve_main(),'approved','the first triage approval accepts the scope');
select ok(exists(select 1 from internal.factory_workflow_accepted_scopes where session_id=(select session_id from main_spec)),
  'the accepted scope is recorded');
create temp table accepted as select pg_temp.main_state() state;
select is(pg_temp.move_main(1,'Rework'),'scope_accepted','Rework after acceptance is refused');
select is(pg_temp.main_state(),(select state from accepted),'the refusal keeps the approval, artifact, completions and jobs');
select is(pg_temp.move_main(1,'Rework'),'duplicate','the refused span is recorded and applies once');
select is(pg_temp.move_main(2,'In Progress'),'observed','a continue status is still only observed');
select is(pg_temp.move_main(3,'Rework'),'scope_accepted','a later Rework span is refused too');
select is(pg_temp.main_state(),(select state from accepted),'repeated moves leave the approved session unchanged');
-- The worker role may also call the transition without its observing wrapper.
select format('select outcome from public.apply_linear_session_transition(%L,%L,%L,%L,%L,%L,now()+interval ''210 seconds'',%L,now()+interval ''210 seconds'',''Rework'',''codex'',''gpt-5.5'',''code'')',
  session.id,session.workspace_id,session.linear_issue_id,session.updated_at,routing.updated_at,'direct-span','direct-state') as direct_call
from public.sessions session join public.workspace_linear_routing routing using (workspace_id)
where session.id=(select session_id from main_spec) \gset
savepoint direct_call;
set local role service_role;
select is(outcome,'scope_accepted','a direct service-role call is refused the same way') from (:direct_call) direct;
rollback to savepoint direct_call;

select is(pg_temp.move_main(4,'Canceled'),'archived','Canceled still archives the session');
select ok((select archived_at is not null from public.sessions where id=(select session_id from main_spec)),
  'the canceled session is archived');
select * from finish();
rollback;
