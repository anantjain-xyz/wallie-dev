-- How long a review waited when a Linear status, not a decision, ended it.
-- All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.rw_id(slot integer) returns uuid language sql immutable as $$
  select ('c0880000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.rw_id(1), 'flow-rework-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rw_id(4), 'flow-rework', 'Flow rework');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.rw_id(11), pg_temp.rw_id(4), pg_temp.rw_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.rw_id(20), workspace_id, id, 'Flow rework', true from public.factories
where workspace_id = pg_temp.rw_id(4) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.rw_id(21), pg_temp.rw_id(20), pg_temp.rw_id(4), 1, 'plan', 'Plan', 'Plan.'),
  (pg_temp.rw_id(22), pg_temp.rw_id(20), pg_temp.rw_id(4), 2, 'build', 'Build', 'Build.');

-- Each session was requested ten hours ago and its artifact has been ready for four.
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
  linear_issue_id, created_at)
select pg_temp.rw_id(100 + slot), pipeline.workspace_id, pipeline.factory_id, 100 + slot, 'Rework ' || slot, pg_temp.rw_id(11),
  pipeline.id, pg_temp.rw_id(22), 'RW-' || slot, now() - interval '10 hours'
from generate_series(1, 7) slot cross join public.pipelines pipeline where pipeline.id = pg_temp.rw_id(20);
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select pg_temp.rw_id(100 + slot), pg_temp.rw_id(4), stage from generate_series(1, 7) slot
cross join unnest(array[pg_temp.rw_id(21), pg_temp.rw_id(22)]) stage on conflict do nothing;
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.rw_id(200 + slot), pg_temp.rw_id(4), pg_temp.rw_id(100 + slot), pg_temp.rw_id(22), 'build', 1, to_jsonb('Artifact'::text)
from generate_series(1, 7) slot;
update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.rw_id(200 + number - 100),
  current_artifact_version = 1 where workspace_id = pg_temp.rw_id(4);

create function pg_temp.happen(slot integer, hours_ago numeric, event text, p_kind text, p_key text,
  p_artifact boolean default false, p_job uuid default null, p_trigger text default null, p_mode text default 'live')
returns void language sql as $$
  select internal.record_factory_outcome_observation(session.workspace_id, session.factory_id, event, p_kind, p_key,
    now() - hours_ago * interval '1 hour', p_session_id => session.id, p_job_id => p_job, p_stage_id => session.current_stage_id,
    p_artifact_id => case when p_artifact then pg_temp.rw_id(200 + slot) end, p_trigger_type => p_trigger, p_capture_mode => p_mode)
  from public.sessions session where session.id = pg_temp.rw_id(100 + slot)
$$;
create function pg_temp.move_linear_issue(slot integer, status text) returns text language sql as $$
  select applied.outcome from public.sessions session
  join public.workspace_linear_routing config on config.workspace_id = session.workspace_id
  cross join lateral public.apply_linear_session_transition(session.id, session.workspace_id, session.linear_issue_id,
    session.updated_at, config.updated_at, 'span-' || slot, now(), 'state-' || status, now(), status, 'codex', 'gpt-5.5',
    'project') applied
  where session.id = pg_temp.rw_id(100 + slot)
$$;
create function pg_temp.hours_in(slot integer) returns jsonb language plpgsql as $$
begin
  set constraints all immediate;
  perform internal.rebuild_factory_flow_session(session.workspace_id, session.factory_id, session.id, now())
  from public.sessions session where session.id = pg_temp.rw_id(100 + slot);
  -- The six hours before the review have no execution evidence here.
  return (select coalesce(jsonb_object_agg(phase, hours), '{}'::jsonb) from (
    select segment.phase, round(sum(extract(epoch from segment.ended_at - segment.started_at)) / 3600, 2)::float as hours
    from internal.factory_flow_projection_segments segment
    where segment.session_id = pg_temp.rw_id(100 + slot) and segment.started_at >= now() - interval '4 hours'
    group by segment.phase
  ) phases);
end;
$$;

select pg_temp.happen(slot, 4, 'review.ready', 'artifact', pg_temp.rw_id(200 + slot)::text, true,
  p_mode => case when slot = 5 then 'backfill' else 'live' end) from generate_series(1, 7) slot;

select is(pg_temp.move_linear_issue(1, 'Rework'), 'routed', 'a Linear Rework reruns a session that waits in review');
select is(pg_temp.hours_in(1), '{"review": 4}', 'a Linear Rework ends the review, so the whole wait counts as review');
select ok(exists (
  select 1 from internal.factory_flow_projection_segments segment
  join internal.factory_outcome_observations queued on queued.id = any(segment.observation_ids)
  where segment.session_id = pg_temp.rw_id(101) and segment.phase = 'review' and queued.event_type = 'job.queued'
), 'the review keeps the queued rerun that ended it as evidence');

-- A question asked for the last three hours was still unanswered.
select pg_temp.happen(2, 3, 'review.clarification_requested', 'clarification', pg_temp.rw_id(302)::text, true);
select is(pg_temp.move_linear_issue(2, 'Rework'), 'routed', 'a Linear Rework reruns a session with an open question');
select is(pg_temp.hours_in(2), '{"review": 1, "blocked": 3}', 'a Linear Rework also ends the wait for an answer');

-- A workflow can queue integration work for a parent that returns to the same review.
select pg_temp.happen(3, 3, 'job.queued', 'job', pg_temp.rw_id(403)::text || ':1', p_job => pg_temp.rw_id(403), p_trigger => 'assignment');
select pg_temp.happen(3, 1, 'review.approved', 'approval_receipt', pg_temp.rw_id(503)::text, true);
select is(pg_temp.hours_in(3), '{"review": 3}', 'a decision still ends its review, whatever was queued before it');

-- The same integration work does not end a review that a Linear Rework ends later.
select pg_temp.happen(7, 3, 'job.queued', 'job', pg_temp.rw_id(407)::text || ':1', p_job => pg_temp.rw_id(407), p_trigger => 'assignment');
set local session_replication_role = replica;
insert into internal.factory_workflow_join_jobs(job_id, queued_run_id, root_session_id, join_id, expected_generation, workspace_id,
  factory_id, parent_session_id, stage_id, artifact_id, artifact_version, previous_phase)
select pg_temp.rw_id(407), pg_temp.rw_id(507), session.id, pg_temp.rw_id(607), 1, session.workspace_id, session.factory_id,
  session.id, session.current_stage_id, session.current_artifact_id, 1, 'awaiting_review'
from public.sessions session where session.id = pg_temp.rw_id(107);
set local session_replication_role = origin;
select is(pg_temp.move_linear_issue(7, 'Rework'), 'routed', 'a Linear Rework reruns a parent whose join returned to review');
select is(pg_temp.hours_in(7), '{"review": 4}', 'a workflow join does not end the review it returns to');

-- An automatic repair replaces an artifact that was held back from review.
select pg_temp.happen(4, 1, 'job.queued', 'job', pg_temp.rw_id(404)::text || ':1', p_job => pg_temp.rw_id(404), p_trigger => 'comment_retry');
select pg_temp.happen(4, 0, 'job.queued', 'job', pg_temp.rw_id(405)::text || ':1', p_job => pg_temp.rw_id(405), p_trigger => 'assignment');
select is(pg_temp.hours_in(4), '{"unknown": 4}', 'an artifact that an automatic repair replaced never waited for a person');

-- Retained history can lack the job that ended the review.
select pg_temp.happen(5, 1, 'job.queued', 'job', pg_temp.rw_id(406)::text || ':1', p_job => pg_temp.rw_id(406), p_trigger => 'assignment');
select is(pg_temp.hours_in(5), '{"unknown": 3}', 'a backfilled review without a recorded end stays unknown');

-- Nothing ended the last review.
select is(pg_temp.hours_in(6), '{}', 'a review that still waits has no measured time');
select * from finish();
rollback;
