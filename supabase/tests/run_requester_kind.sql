-- `triggered_by_member_id` is null for a deleted member and for Wallie alike, so
-- a run records the kind of its requester when it is queued. Runs of service
-- accounts are covered by factory_machine_session_creation.sql and
-- factory_machine_session_feedback.sql.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
select public.set_git_continuity_release(true, revision, 'Run requester fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.rr_id(slot integer) returns uuid language sql immutable as $$
  select ('57990000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values
  (pg_temp.rr_id(1), 'run-requester-owner@example.test'),
  (pg_temp.rr_id(2), 'run-requester-leaver@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rr_id(10), 'run-requester-fixture', 'Run requester fixture');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rr_id(11), pg_temp.rr_id(10), pg_temp.rr_id(1), 'human', 'owner'),
  (pg_temp.rr_id(12), pg_temp.rr_id(10), pg_temp.rr_id(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, name) values (pg_temp.rr_id(20), pg_temp.rr_id(10), 'Requester pipeline');
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
values (pg_temp.rr_id(21), pg_temp.rr_id(20), pg_temp.rr_id(10), 1, 'build', 'Build');
insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id)
values (pg_temp.rr_id(30), pg_temp.rr_id(10), 1, 'Requested by a member', 'Build it.', pg_temp.rr_id(12),
    pg_temp.rr_id(20), pg_temp.rr_id(21)),
  (pg_temp.rr_id(31), pg_temp.rr_id(10), 2, 'Requested by Wallie', 'Build it.', pg_temp.rr_id(12),
    pg_temp.rr_id(20), pg_temp.rr_id(21));

create temp table queued as
select 'member' label, run.* from public.enqueue_session_job_with_run(pg_temp.rr_id(30), pg_temp.rr_id(10),
  pg_temp.rr_id(21), pg_temp.rr_id(12), 'assignment', 'codex', 'gpt-5.5') run
union all
select 'automatic', run.* from public.enqueue_session_job_with_run(pg_temp.rr_id(31), pg_temp.rr_id(10),
  pg_temp.rr_id(21), null, 'assignment', 'codex', 'gpt-5.5') run;
create function pg_temp.rr_requester(p_label text) returns text language sql stable as $$
  select row(run.triggered_by_member_id, run.requester_kind, run.requester_service_principal_id)::text
  from public.agent_runs run join queued on queued.run_id = run.id where queued.label = p_label
$$;

select is(pg_temp.rr_requester('member'), row(pg_temp.rr_id(12), 'human', null::uuid)::text,
  'a run requested by a member records a human requester');
select is(pg_temp.rr_requester('automatic'), row(null::uuid, 'system', null::uuid)::text,
  'a run that nobody requested records Wallie, not the person who created the session');

-- A run from before the column existed.
insert into public.agent_runs(id, workspace_id, session_id, triggered_by_member_id, run_type, model_provider, model_name, status)
values (pg_temp.rr_id(40), pg_temp.rr_id(10), pg_temp.rr_id(30), pg_temp.rr_id(12), 'project', 'codex', 'gpt-5.5', 'success');
update public.agent_runs set requester_kind = null where id = pg_temp.rr_id(40);

delete from auth.users where id = pg_temp.rr_id(2);

select is(pg_temp.rr_requester('member'), row(null::uuid, 'human', null::uuid)::text,
  'deleting the account leaves a human requester, not Wallie');
select is((select row(triggered_by_member_id, requester_kind)::text from public.agent_runs where id = pg_temp.rr_id(40)),
  row(null::uuid, 'human')::text, 'an earlier run without a recorded kind learns it when its member is deleted');

update public.agent_jobs set status = 'running', attempt_count = 2,
  git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
where id = (select job_id from queued where label = 'member');
update public.agent_runs set status = 'error', attempt_count = 1
where id = (select run_id from queued where label = 'member');
create temp table retried as select public.start_session_job_attempt(job_id, 2, pg_temp.rr_id(21), 0,
  'codex', 'gpt-5.5', 'project', 'wallie/requester-fixture') run_id from queued where label = 'member';
select is((select row(run.attempt_count, run.triggered_by_member_id, run.requester_kind)::text
    from public.agent_runs run join retried on retried.run_id = run.id),
  row(2, null::uuid, 'human')::text, 'a later attempt of the deleted member''s job keeps the human requester');

select * from finish();
rollback;
