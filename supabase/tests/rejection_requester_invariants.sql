begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(2);
set local "request.jwt.claim.role" = 'service_role';
select public.set_git_continuity_release(true, revision, 'Rejection requester fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.rri_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('cfa1705e-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) select pg_temp.rri_id(1, slot), 'rejection-requester-' || slot || '@example.test' from generate_series(1, 4) slot;
insert into public.workspaces(id, slug, name) values (pg_temp.rri_id(2, 1), 'rejection-requester', 'Rejection requester');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.rri_id(3, slot), pg_temp.rri_id(2, 1), pg_temp.rri_id(1, slot), 'human', (array['owner', 'admin', 'member', 'member'])[slot]::public.member_role
from generate_series(1, 4) slot;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.rri_id(4, 1), workspace_id, id, 'Rejections', true from public.factories where workspace_id = pg_temp.rri_id(2, 1) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.rri_id(5, 1), pg_temp.rri_id(4, 1), pg_temp.rri_id(2, 1), 1, 'build', 'Build', 'Prompt');

-- Claims the session's queued job as claim_next_agent_job does, then starts its run.
create function pg_temp.work(target uuid) returns table(job uuid, attempt integer, run uuid) language plpgsql as $$
begin
  update public.agent_jobs set status = 'running', attempt_count = attempt_count + 1, started_at = now(), scheduled_at = null,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
  where session_id = target and status = 'queued' returning id, attempt_count into strict job, attempt;
  select public.start_session_job_attempt(job, attempt, current_stage_id, current_artifact_version, 'codex', 'gpt-5.5', 'project')
  into strict run from public.sessions where id = target;
  if run is null then raise exception 'fixture did not start a run'; end if;
  return next;
end;
$$;

create temp table rejection(slot integer, creator uuid, reviewer uuid, job_finished boolean, keyed boolean, session_id uuid, job_id uuid, run_id uuid);
do $$
declare slot integer; r rejection; first record; again record;
begin
  for slot in 1..48 loop
    r := (slot, pg_temp.rri_id(3, 1 + pg_temp.pick('creator' || slot, 4)), pg_temp.rri_id(3, 1 + pg_temp.pick('reviewer' || slot, 4)),
      pg_temp.pick('finished' || slot, 2) = 0, pg_temp.pick('keyed' || slot, 2) = 0, null, null, null);
    select created.session_id into strict r.session_id from public.create_session_with_first_job(pg_temp.rri_id(2, 1), r.creator,
      'Session ' || slot, 'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.rri_id(4, 1)) created;
    select * into strict first from pg_temp.work(r.session_id);
    if not public.publish_session_job_attempt(first.job, first.attempt, first.run, 0, 'Artifact') then raise exception 'fixture did not publish'; end if;
    -- Otherwise the reviewer is faster than the worker, whose job still counts as running.
    if r.job_finished then perform public.complete_session_job_attempt(first.job, first.attempt, first.run); end if;
    select rejected.job_id, rejected.run_id into strict r.job_id, r.run_id
    from public.sessions s cross join lateral public.submit_session_follow_up_once(s.id, s.workspace_id, s.factory_id,
      s.current_artifact_version, s.current_stage_id, s.current_artifact_id, 'Try again', case when r.keyed then s.artifact_review_revision end,
      case when r.keyed then gen_random_uuid() end, null, 'codex', 'gpt-5.5', 'project', r.reviewer) rejected
    where s.id = r.session_id;
    insert into rejection select r.*;
    -- The worker loses its first attempt, so the queue runs the same job once more.
    perform pg_temp.work(r.session_id);
    update public.agent_jobs set status = 'queued', started_at = null where id = r.job_id;
    select * into strict again from pg_temp.work(r.session_id);
    if again.job <> r.job_id or again.run = r.run_id then raise exception 'fixture did not start a second run of the rerun'; end if;
  end loop;
end;
$$;

-- Fix: cfa1705e (#125)
select is_empty($$select slot, job_finished, keyed, reviewer, job.requested_by_member_id, run.triggered_by_member_id
  from rejection join public.agent_jobs job on job.id = job_id join public.agent_runs run on run.id = run_id
  where (job.requested_by_member_id, run.triggered_by_member_id) is distinct from (reviewer, reviewer)$$,
  'the job and run a rejection queues belong to the member who rejected, whoever created the session');
select is_empty($$select slot, reviewer, run.attempt_count, run.triggered_by_member_id
  from rejection join public.agent_runs run on run.agent_job_id = job_id
  where run.triggered_by_member_id is distinct from reviewer$$,
  'every attempt at the work a rejection queued belongs to the member who rejected');

select * from finish();
rollback;
