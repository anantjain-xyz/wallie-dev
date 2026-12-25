-- invariant-oracle: allow RetryLimitExceeded -- sets attempt counts past the retry limit by direct writes to prove such attempts are not requeued
-- What the database does with an attempt the stall sweep reports. Drives the real RPC over
-- every attempt count, retry limit and run shape below. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
select public.set_git_continuity_release(true, revision, 'Stall recovery fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.stl_id(slot integer) returns uuid language sql immutable as $$
  select ('04fd262f-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.stl_id(1), 'stall-invariants@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.stl_id(2), 'stall-invariants', 'Stall invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.stl_id(3), pg_temp.stl_id(2), pg_temp.stl_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.stl_id(4), workspace_id, id, 'Stall', true from public.factories where workspace_id = pg_temp.stl_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.stl_id(5), pg_temp.stl_id(4), pg_temp.stl_id(2), 1, 'build', 'Build', 'Prompt');

create temp table violation(example text, problem text);
create temp table tried(expected text);

-- Fix: 04fd262f (#42)
do $$
declare shape record; target uuid; job public.agent_jobs; run uuid; outcome text; expected text; after public.agent_jobs;
begin
  for shape in select attempt, max_retries, started from generate_series(1, 6) attempt,
    generate_series(0, 6) max_retries, unnest(array[true, false]) started loop
    select session_id into target from public.create_session_with_first_job(pg_temp.stl_id(2), pg_temp.stl_id(3),
      'Session ' || shape::text, 'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.stl_id(4),
      selected_stage_ids => array[pg_temp.stl_id(5)]);
    update public.agent_jobs set status = 'running', attempt_count = shape.attempt, started_at = now() - interval '2 hours',
      git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
    where session_id = target returning * into job;
    run := null;
    if shape.started then
      select public.start_session_job_attempt(job.id, job.attempt_count, session.current_stage_id,
        session.current_artifact_version, 'codex', 'gpt-5.5', 'project') into run
      from public.sessions session where session.id = target;
    end if;
    outcome := public.fail_stalled_session_job_attempt(job.id, job.attempt_count, 'Stalled: no activity', true, shape.max_retries, run);
    select * into after from public.agent_jobs where id = job.id;
    expected := case when shape.attempt < shape.max_retries then 'queued' else 'error' end;
    insert into tried values (expected);
    if (outcome, after.status::text) is distinct from (expected, expected) then
      insert into violation values (shape::text, 'expected ' || expected || ', job became ' || after.status);
    elsif (after.finished_at is null) <> (expected = 'queued') or (after.scheduled_at is null) <> (expected = 'error') then
      insert into violation values (shape::text, expected || ' job has the wrong schedule');
    end if;
  end loop;
exception when others then
  insert into violation values ('fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation$$,
  'a stalled attempt of a live session is requeued while attempts used are below the retry limit, and ends the job otherwise');
select ok((select count(*) = 84 and count(*) filter (where expected = 'queued') = 30 from tried),
  'every generated attempt was tried, some with retries left and some without');
select * from finish();
rollback;
