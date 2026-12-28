begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set workflow_fixture_namespace 65070000
\ir fixtures/factory_workflow_lifecycle.psql

-- Stopping a workflow only retires active jobs, so a child that waits for review stays reviewable.
create temp table reviewed_children as
select child.scenario, child.child_session_id,
  public.adopt_session_checkpoint_publication(publication.run_id, publication.claim_id, null, null) as adopted
from lifecycle_children child
cross join lateral pg_temp.prepare_child_publication(child.scenario) publication;

create function pg_temp.request_changes(p_scenario text)
returns table(state text, detail text, phase public.pipeline_phase_status, batches bigint) language plpgsql as $$
declare
  child public.sessions;
begin
  select session.* into strict child from reviewed_children reviewed
  join public.sessions session on session.id = reviewed.child_session_id where reviewed.scenario = p_scenario;
  begin
    perform public.submit_session_follow_up_once(
      p_session_id => child.id, p_workspace_id => child.workspace_id, p_factory_id => child.factory_id,
      p_artifact_version => child.current_artifact_version, p_expected_stage_id => child.current_stage_id,
      p_expected_artifact_id => child.current_artifact_id, p_expected_review_revision => child.artifact_review_revision,
      p_request_id => gen_random_uuid(), p_selected_thread_ids => '{}'::uuid[],
      p_feedback_text => 'Revise this.', p_agent_model_provider => 'codex', p_agent_model_name => 'gpt-5.5',
      p_run_type => 'code', p_requested_by_member_id => pg_temp.workflow_fixture_id(21));
    state := 'accepted';
  exception when others then
    get stacked diagnostics state = returned_sqlstate, detail = pg_exception_detail;
  end;
  select session.phase_status into phase from public.sessions session where session.id = child.id;
  select count(*) into batches from public.artifact_feedback_batches batch where batch.session_id = child.id;
  return next;
end;
$$;
create function pg_temp.control(p_scenario text, p_generation bigint, p_action text)
returns text language sql as $$
  select public.control_factory_workflow_lifecycle(root."sessionId", root.workspace_id,
    root.factory_id, p_generation, gen_random_uuid(), p_action)->>'lifecycleStatus'
  from lifecycle_roots root where root.scenario = p_scenario
$$;

select is(pg_temp.control('running-child', 1, 'pause'), 'paused', 'a workflow pauses while its child waits for review');
select is(pg_temp.control('queued-child', 1, 'cancel'), 'canceled', 'a workflow is canceled while its child waits for review');
select results_eq($$select * from pg_temp.request_changes('running-child')$$,
  $$values ('PT409'::text, 'workflow_paused'::text, 'awaiting_review'::public.pipeline_phase_status, 0::bigint)$$,
  'a request for changes names the paused workflow, saves nothing and leaves the review open');
select results_eq($$select * from pg_temp.request_changes('queued-child')$$,
  $$values ('PT409'::text, 'workflow_canceled'::text, 'awaiting_review'::public.pipeline_phase_status, 0::bigint)$$,
  'a request for changes names the canceled workflow, saves nothing and leaves the review open');
select is(pg_temp.control('running-child', 2, 'resume'), 'running', 'the paused workflow resumes');
select results_eq($$select state, phase, batches from pg_temp.request_changes('running-child')$$,
  $$values ('accepted'::text, 'rejected'::public.pipeline_phase_status, 1::bigint)$$,
  'the same request is accepted once the workflow runs again');

select * from finish();
rollback;
