-- invariant-oracle: allow ReviewHasArtifact -- each phase is written directly, so a session awaiting review has no artifact
-- Enqueue and the start claim must agree on which sessions can still run.
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);
set local "request.jwt.claim.role" = 'service_role';

create temp table phase_cases as
select row_number() over () as n, phase, archived, null::boolean as accepted, null::text as refusal, null::uuid as started
from unnest(enum_range(null::public.pipeline_phase_status)) phase, unnest(array[false, true]) archived;

do $$
declare c phase_cases%rowtype; target uuid; stage uuid; queued record;
begin
  -- The release switch is a shared row, so wait for another test file instead of deadlocking with it.
  perform set_config('lock_timeout', '100ms', true);
  loop
    begin
      perform public.set_git_continuity_release(true, revision, 'Runnable phase fixture')
      from public.get_git_continuity_release_state() where not enabled;
      exit;
    exception when lock_not_available then perform pg_catalog.pg_sleep(0.02 + random() / 10);
    end;
  end loop;
  perform set_config('lock_timeout', '0', true);
  for c in select * from phase_cases order by n loop
    select created.session_id into strict target from public.create_session_with_first_job(
      'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
      'Runnable phase case ' || c.n, 'Queue this task', 'codex', 'gpt-5.5', null, null, null) created;
    -- The earlier work has ended and the session rests in the phase under test.
    set local session_replication_role = replica;
    update public.agent_runs set status = 'success', finished_at = now() where session_id = target;
    update public.agent_jobs set status = 'success', finished_at = now() where session_id = target;
    update public.sessions set phase_status = c.phase, archived_at = case when c.archived then now() end
    where id = target returning current_stage_id into stage;
    set local session_replication_role = origin;
    begin
      select * into queued from public.enqueue_session_job_with_run(target, 'b1b2c3d4-0001-4000-8000-000000000001', stage,
        'c1b2c3d4-0001-4000-8000-000000000001', 'manual_retry', 'codex', 'gpt-5.5', 'project');
      c.accepted := queued.created;
      update public.agent_jobs set status = 'running', attempt_count = 1, started_at = now(),
        git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
      where id = queued.job_id;
      select public.start_session_job_attempt(queued.job_id, 1, stage, current_artifact_version, 'codex', 'gpt-5.5', 'project')
      into c.started from public.sessions where id = target;
    exception when object_not_in_prerequisite_state then 
      -- A start that raises must not turn an accepted run into a refused one.
      c.accepted := coalesce(c.accepted, false); c.refusal := sqlerrm;
    end;
    update phase_cases set accepted = c.accepted, refusal = c.refusal, started = c.started where n = c.n;
  end loop;
end;
$$;

select ok((select bool_or(accepted) and bool_or(not accepted) and bool_and(accepted is not null) from phase_cases),
  'the generated sessions include runnable and finished ones');

-- Fix: 19c463d6 (#200)
select is(
  (select string_agg(format('%s%s: accepted=%s started=%s', phase, case when archived then ' archived' end, accepted, started is not null), '; ' order by n)
    from phase_cases where accepted is distinct from (started is not null)),
  null,
  'for every session phase, archived or not, every run that enqueue accepts can be started by its claim');

select * from finish();
rollback;
