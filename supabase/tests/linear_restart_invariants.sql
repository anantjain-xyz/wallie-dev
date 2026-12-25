-- A Linear issue that asks for work again must get it.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

create function pg_temp.observe(target uuid, span integer, status text) returns text language sql as $$
  select applied.outcome from public.sessions session cross join lateral public.apply_linear_session_transition(session.id,
    session.workspace_id, session.linear_issue_id, session.updated_at,
    (select updated_at from public.workspace_linear_routing where workspace_id = session.workspace_id), 'span-' || span,
    session.created_at + span * interval '1 second', 'state-' || status, session.created_at + span * interval '1 second',
    status, 'codex', 'gpt-5.5', 'project') applied
  where session.id = target
$$;

-- Every way the rework of a rejected artifact ended, and what Wallie last saw of the issue.
create temp table repeated(shape text, outcome text, active bigint, stage_kept boolean);
do $$
declare shape record; target uuid; stage uuid; answer text;
begin
  for shape in select ended, seen, asked, stages from unnest(array['error', 'canceled', 'queued']::public.agent_job_status[]) ended,
    unnest(array['none', 'In Review', 'Todo']) seen, unnest(array['Todo', 'In Progress']) asked, generate_series(1, 2) stages loop
    target := pg_temp.new_session('Repeat ' || shape::text, issue => 'REPEAT-' || md5(shape::text));
    if shape.stages = 2 then
      perform pg_temp.work_to_review(target);
      perform pg_temp.approve(target);
    end if;
    perform pg_temp.work_to_review(target);
    if shape.seen <> 'none' then perform pg_temp.observe(target, 1, shape.seen); end if;
    perform pg_temp.reject(target, 'Not this');
    if shape.ended <> 'queued' then
      update public.agent_runs set status = case shape.ended when 'error' then 'error' else 'canceled' end::public.agent_run_status
      where session_id = target and status in ('queued', 'started', 'running');
      update public.agent_jobs set status = shape.ended where session_id = target and status in ('queued', 'started', 'running');
    end if;
    select current_stage_id into strict stage from public.sessions where id = target and phase_status = 'rejected' and archived_at is null;
    answer := pg_temp.observe(target, 2, shape.asked);
    insert into repeated select shape::text, answer, (select count(*) from public.agent_jobs job
        where job.session_id = target and job.stage_id = stage and job.status in ('queued', 'started', 'running')),
      (select current_stage_id = stage from public.sessions where id = target);
  end loop;
end;
$$;

select is((select count(*) from repeated), 36::bigint, 'every ending, earlier status, requested status and stage was tried');
-- Fix: e3005de6
select is_empty($$select * from repeated where active <> 1 or not stage_kept$$,
  'moving a Linear issue to Todo or In Progress again leaves its rejected session with one job for its stage, however the last attempt ended, while its budget lasts');

select * from finish();
rollback;
