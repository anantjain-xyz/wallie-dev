begin;
create extension if not exists pgtap with schema extensions;
select plan(3);
set local "request.jwt.claim.role" = 'service_role';

-- Seed sessions have fixed numbers beyond the allocation counter; number the fixtures above them.
insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update
set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);

create temp table proof_pipeline as
with inserted as (
  insert into public.pipelines(workspace_id, name)
  values ('b1b2c3d4-0001-4000-8000-000000000001', 'Linear terminal status proof') returning id
) select id from inserted;
insert into public.pipeline_stages(pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select id, 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, position, slug, slug, slug
from proof_pipeline cross join (values (1, 'plan'), (2, 'build')) stages(position, slug);

-- Every session phase, active job status and active run status, for a canceled and a done issue.
create temp table cases as
select row_number() over ()::integer as n, phase, job_status, run_status, status_name,
  null::uuid as session_id, null::text as outcome
from unnest(enum_range(null::public.pipeline_phase_status)) phase
cross join unnest(array['queued', 'started', 'running']::public.agent_job_status[]) job_status
cross join unnest(array['queued', 'started', 'running']::public.agent_run_status[]) run_status
cross join (
  select route.value ->> 0 as status_name
  from public.workspace_linear_routing routing
  cross join jsonb_each(routing.status_mappings) route
  where routing.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
    and route.key in ('canceled', 'done')
) terminal;

do $$
declare c record; made record; artifact uuid; routed record;
begin
  for c in select * from cases order by n loop
    select * into made from public.create_session_with_first_job(
      'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
      'Terminal case ' || c.n, 'Proof', 'codex', 'gpt-5.5', 'TERMINAL-' || c.n, null, null,
      (select id from proof_pipeline));
    insert into public.session_artifacts(
      session_id, workspace_id, stage_id, stage_slug, version, artifact_json)
    select session.id, session.workspace_id, stage.id, stage.slug, 1, '"plan"'
    from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
    where session.id = made.session_id returning id into artifact;
    update public.sessions set phase_status = c.phase, current_artifact_version = 1,
      current_artifact_id = case when c.phase = 'awaiting_review' then artifact end
    where id = made.session_id;
    update public.agent_jobs set status = c.job_status,
      attempt_count = case when c.job_status = 'queued' then 0 else 1 end,
      git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
    where id = made.job_id;
    update public.agent_runs set status = c.run_status,
      attempt_count = case when c.job_status = 'queued' then null else 1 end
    where id = made.run_id;

    select applied.outcome into routed from public.sessions session
    cross join lateral public.apply_linear_session_transition(
      session.id, session.workspace_id, session.linear_issue_id, session.updated_at,
      (select updated_at from public.workspace_linear_routing where workspace_id = session.workspace_id),
      'span-' || c.n, now() + interval '1 second', 'state-end', now() + interval '1 second',
      c.status_name) applied
    where session.id = made.session_id;
    update cases set session_id = made.session_id, outcome = routed.outcome where n = c.n;
  end loop;
end;
$$;

select ok(
  (select count(*) >= 4 * 3 * 3 * 2 and count(distinct status_name) = 2 and bool_and(outcome in ('archived', 'completed')) from cases),
  'every phase, job status and run status is covered and applied for canceled and done issues');
-- Fix: 23a31f13 (#57)
select is(
  (select count(*) from cases where
    exists (select 1 from public.agent_jobs job
      where job.session_id = cases.session_id and job.status in ('queued', 'started', 'running'))
    or exists (select 1 from public.agent_runs run
      where run.session_id = cases.session_id and run.status in ('queued', 'started', 'running'))),
  0::bigint,
  'a canceled or done Linear issue leaves no job or run active, whatever the phase and status it met');
select is(
  (select count(*) from cases join public.sessions session on session.id = cases.session_id
    where session.archived_at is null),
  0::bigint,
  'a canceled or done Linear issue leaves no session open, whatever its phase');

select * from finish();
rollback;
