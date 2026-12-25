-- The Board's status filter against every phase and run history. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.psf_id(slot integer) returns uuid language sql immutable as $$
  select ('18431815-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.psf_id(1), 'pipeline-status@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.psf_id(2), 'pipeline-status-invariants', 'Pipeline status invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.psf_id(3), pg_temp.psf_id(2), pg_temp.psf_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.psf_id(4), workspace_id, id, 'Statuses' from public.factories
where workspace_id = pg_temp.psf_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
values (pg_temp.psf_id(5), pg_temp.psf_id(4), pg_temp.psf_id(2), 1, 'only', 'Only');

-- Every phase with no run and with every latest run status, behind an older run of another status.
create temp table shape as
select row_number() over (order by phase, latest)::integer as number, phase, latest
from unnest(enum_range(null::public.pipeline_phase_status)) phase
cross join (
  select unnest(enum_range(null::public.agent_run_status)) union all select null
) runs(latest);
set local session_replication_role = replica; -- phases without their artifacts: only the read is tested
insert into public.sessions(
  id, workspace_id, factory_id, pipeline_id, current_stage_id, number, title, phase_status, creator_member_id
)
select pg_temp.psf_id(100 + number), pg_temp.psf_id(2), pipeline.factory_id, pipeline.id, pg_temp.psf_id(5),
  number, 'Session ' || number, phase, pg_temp.psf_id(3)
from shape join public.pipelines pipeline on pipeline.id = pg_temp.psf_id(4);
insert into public.agent_runs(
  workspace_id, session_id, stage_id, model_provider, model_name, run_type, status,
  agent_id, agent_prompt_revision_id, triggered_by_member_id, created_at
)
select pg_temp.psf_id(2), pg_temp.psf_id(100 + number), pg_temp.psf_id(5), 'codex', 'generated', 'research',
  run.status, revision.agent_id, revision.id, pg_temp.psf_id(3), now() + run.age
from shape
cross join lateral (values
  ((case when latest = 'error' then 'success' else 'error' end)::public.agent_run_status, interval '0'),
  (latest, interval '1 minute')
) run(status, age)
join public.factory_agents agent on agent.workspace_id = pg_temp.psf_id(2) and agent.is_default
join public.factory_agent_prompt_revisions revision on revision.agent_id = agent.id and revision.revision_number = 1
where latest is not null;

set local session_replication_role = origin;

create temp table shown(filter text, number integer, run_id uuid, run_status text);
grant insert on shown to authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.psf_id(1), 'role', 'authenticated')::text, true);
set local role authenticated;
insert into shown
select filter, (card ->> 'number')::integer, (card ->> 'latestRunId')::uuid, card ->> 'latestRunStatus'
from unnest(array['awaiting_review', 'in_progress', 'approved', 'rejected', 'failed']) filter
cross join lateral jsonb_array_elements(
  public.get_filtered_pipeline_dashboard_page('18431815-0000-4000-8000-000000000002', status_filter => filter) -> 'lanes'
) lane
cross join lateral jsonb_array_elements(lane -> 'cards') card;
reset role;

-- Fix: 18431815 (#354)
select results_eq(
  'select filter, number from shown order by filter, number',
  $$
    select case
      when latest = 'error' then 'failed'
      when phase = 'rejected' and latest in ('queued', 'started', 'running') then 'in_progress'
      else phase::text
    end as filter, number
    from shape order by filter, number
  $$,
  'every session is found by exactly one Board status filter: Failed when its latest run failed, whatever its phase'
);
-- Fix: 18431815 (#354)
select results_eq(
  'select number, run_id, run_status from shown order by number',
  $$
    select shape.number, run.id, shape.latest::text
    from shape
    -- A session's older run always has another status, so the status picks the newest one.
    left join public.agent_runs run
      on run.session_id = pg_temp.psf_id(100 + shape.number) and run.status = shape.latest
    order by shape.number
  $$,
  'every Board card carries the id and status of its session''s newest run, or neither without a run'
);
select * from finish();
rollback;
