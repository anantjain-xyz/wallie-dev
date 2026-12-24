-- The status filter of the session list and the pipeline board against the status badge, over
-- every phase, latest run and earlier run. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- What the badge shows (sessionDisplayStatus) for each phase and latest run, one row per phase.
create temp table badge(phase text, no_run text, queued text, started text, running text, success text, error text, canceled text);
insert into badge values
  ('in_progress', 'in_progress', 'in_progress', 'in_progress', 'in_progress', 'in_progress', 'failed', 'in_progress'),
  ('awaiting_review', 'awaiting_review', 'awaiting_review', 'awaiting_review', 'awaiting_review', 'awaiting_review', 'failed', 'awaiting_review'),
  ('approved', 'approved', 'approved', 'approved', 'approved', 'approved', 'failed', 'approved'),
  ('rejected', 'rejected', 'in_progress', 'in_progress', 'in_progress', 'rejected', 'failed', 'canceled');

create temp table status_case as
select 940000 + (row_number() over (order by phase, latest.key, earlier))::integer as number, phase, latest.key as latest, latest.value as shown,
  earlier, 'Status mix ' || phase || ' after ' || earlier as title, gen_random_uuid() as id
from badge cross join lateral jsonb_each_text(to_jsonb(badge) - 'phase') latest
cross join unnest(array['no_run', 'error', 'success', 'canceled', 'running']) earlier
where case latest.key when 'no_run' then earlier = 'no_run' when 'queued' then earlier <> 'running'
  when 'started' then earlier <> 'running' when 'running' then earlier <> 'running' else true end;

set local session_replication_role = replica;
insert into public.sessions(id, workspace_id, factory_id, pipeline_id, current_stage_id, number, title, phase_status)
select status_case.id, pipeline.workspace_id, pipeline.factory_id, pipeline.id, stage.id, number, title, phase::public.pipeline_phase_status
from status_case cross join public.pipelines pipeline
join public.pipeline_stages stage on stage.pipeline_id = pipeline.id and stage.slug = 'plan'
where pipeline.id = 'd1b2c3d4-0001-4000-8000-000000000001';
insert into public.agent_runs(workspace_id, agent_id, agent_prompt_revision_id, session_id, run_type, model_provider, model_name, status, created_at)
select 'b1b2c3d4-0001-4000-8000-000000000001', gen_random_uuid(), gen_random_uuid(), id, 'stage', 'codex', 'fixture', status::public.agent_run_status,
  '2026-11-01'::timestamptz + make_interval(mins => age)
from status_case cross join lateral (values (earlier, 0), (latest, 1)) run(status, age) where status <> 'no_run';
set local session_replication_role = origin;

grant select on status_case to authenticated;
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'a1b2c3d4-0001-4000-8000-000000000001';
create temp table filter_answer as
select status, title, surface, array(select (row ->> 'number')::integer from jsonb_array_elements(rows) row order by 1) as numbers
from (select distinct title from status_case) mix
cross join unnest(array['in_progress', 'awaiting_review', 'approved', 'rejected', 'failed', null]) status
cross join lateral (values
  ('board', jsonb_path_query_array(public.get_filtered_pipeline_dashboard_page('b1b2c3d4-0001-4000-8000-000000000001',
    search_query => title, status_filter => status, page_limit => 20), '$.lanes[*].cards[*]')),
  ('list', public.get_session_list_page('acme-corp', search_query => title, status_filter => status, page_limit => 20) -> 'sessions')
) answer(surface, rows);
reset role;

-- Fix: 82eb72de (#1048)
-- The rejected filter is labelled "Changes requested or stopped", so it also lists the stopped badge.
select is_empty($$
  select surface, coalesce(status, 'unfiltered'), title, numbers, expected
  from filter_answer cross join lateral (
    select array(select number from status_case where status_case.title = filter_answer.title
      and (status is null or shown = status or (status = 'rejected' and shown = 'canceled')) order by 1) as expected
  ) badge_rows
  where numbers is distinct from expected
$$, 'a status filter on the board and the session list returns exactly the sessions whose badge shows that status');

select * from finish();
rollback;
