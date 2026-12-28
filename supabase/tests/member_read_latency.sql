begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
-- What each kind of caller gets from internal.can_access_session, the policies built on it,
-- the run catalog, the session list and the pipeline dashboard.
set local request.jwt.claim.role = 'service_role';

-- Fixture identities ----------------------------------------------------------------
create function pg_temp.tid(category integer, slot integer default 1) returns uuid
language sql immutable as $$
  select ('1a7e0000-' || lpad(category::text, 4, '0') || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid;
$$;

-- Users (category 0): 1 owner, 2 admin, 3 default-factory member, 4 revoked factory
-- member, 5 inactive member, 6 no membership, 7 other-workspace owner,
-- 8 sibling-factory-only member.
insert into auth.users(id, email)
select pg_temp.tid(0, slot), 'member-read-latency-' || slot || '@example.test' from generate_series(1, 8) slot;

insert into public.workspaces(id, slug, name) values
  (pg_temp.tid(1, 1), 'member-read-latency', 'Member read latency'),
  (pg_temp.tid(1, 2), 'member-read-latency-other', 'Member read latency other');
insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.tid(2, 2), pg_temp.tid(1, 1), 'Sibling factory', 'latency-sibling', false);
-- Factory slots: 1 main default, 2 main sibling, 3 other workspace default.
create temp table fixture_factories as
select 1 as slot, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 1) and is_default
union all select 2, pg_temp.tid(2, 2), pg_temp.tid(1, 1)
union all select 3, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 2) and is_default;
grant select on fixture_factories to authenticated;

-- Members (category 3). Active human members inherit the default factory.
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.tid(3, 1), pg_temp.tid(1, 1), pg_temp.tid(0, 1), 'human', 'owner'),
  (pg_temp.tid(3, 2), pg_temp.tid(1, 1), pg_temp.tid(0, 2), 'human', 'admin'),
  (pg_temp.tid(3, 3), pg_temp.tid(1, 1), pg_temp.tid(0, 3), 'human', 'member'),
  (pg_temp.tid(3, 4), pg_temp.tid(1, 1), pg_temp.tid(0, 4), 'human', 'member'),
  (pg_temp.tid(3, 5), pg_temp.tid(1, 1), pg_temp.tid(0, 5), 'human', 'member'),
  (pg_temp.tid(3, 7), pg_temp.tid(1, 2), pg_temp.tid(0, 7), 'human', 'owner'),
  (pg_temp.tid(3, 8), pg_temp.tid(1, 1), pg_temp.tid(0, 8), 'human', 'member');
update public.factory_members set revoked_at = clock_timestamp(), revoked_by_member_id = pg_temp.tid(3, 1),
  revoke_reason = 'Member read latency fixture'
where member_id in (pg_temp.tid(3, 4), pg_temp.tid(3, 8)) and revoked_at is null;
insert into public.factory_members(workspace_id, factory_id, member_id, role, granted_by_member_id)
values (pg_temp.tid(1, 1), pg_temp.tid(2, 2), pg_temp.tid(3, 8), 'member', pg_temp.tid(3, 1));

-- Pipelines (category 4) and stages (category 5): plan (10 * factory + 1) and build (10 * factory + 2).
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.tid(4, slot), workspace_id, id, 'Latency ' || slot, slot <> 2 from fixture_factories;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, slug, name, position, prompt_template_md)
select pg_temp.tid(5, factory.slot * 10 + stage.position), factory.workspace_id, pg_temp.tid(4, factory.slot),
  stage.slug, stage.name, stage.position, stage.name
from fixture_factories factory
cross join (values (1, 'plan', 'Plan'), (2, 'build', 'Build')) stage(position, slug, name);

-- Repositories (category 9): 1 in the default factory, 2 in the sibling factory.
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions)
values (pg_temp.tid(8, 1), pg_temp.tid(1, 1), 1741, 'https://github.com/settings/installations/1741', 1740,
  'Organization', 'Fixture', '{}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name,
  private, html_url, default_branch)
select pg_temp.tid(9, repository.slot), pg_temp.tid(1, 1), factory.id, pg_temp.tid(8, 1), 17410 + repository.slot,
  'repo-' || repository.slot, 'fixture/repo-' || repository.slot, true,
  'https://github.com/fixture/repo-' || repository.slot, 'main'
from (values (1, 1), (2, 2)) repository(slot, factory_slot)
join fixture_factories factory on factory.slot = repository.factory_slot;

-- Sessions (category 6). Session 5 is a benchmark trial in the default factory.
create temp table fixture_sessions(slot integer primary key, factory_slot integer, number integer, title text,
  phase text, stage_position integer, archived boolean, age_hours integer, purpose text, repository_slot integer);
insert into fixture_sessions values
  (1, 1, 1, 'Alpha login fix', 'awaiting_review', 1, false, 1, 'production', 1),
  (2, 1, 2, 'Beta search speed', 'in_progress', 2, false, 2, 'production', null),
  (3, 1, 3, 'Gamma export', 'approved', 2, true, 3, 'production', null),
  (4, 1, 4, 'Delta retry', 'rejected', 1, false, 4, 'production', null),
  (5, 1, -1, 'Benchmark trial', 'in_progress', 1, false, 5, 'benchmark', null),
  (6, 2, 6, 'Epsilon sibling', 'awaiting_review', 1, false, 6, 'production', 2),
  (7, 3, 1, 'Foreign session', 'in_progress', 1, false, 7, 'production', null);
grant select on fixture_sessions to authenticated;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, execution_purpose, archived_at, created_at, updated_at, github_repository_id, linear_issue_id,
  linear_issue_url, rejection_count)
select pg_temp.tid(6, session.slot), factory.workspace_id, factory.id, session.number, session.title, 'Prompt',
  pg_temp.tid(4, session.factory_slot), pg_temp.tid(5, session.factory_slot * 10 + session.stage_position),
  -- Review sessions start in progress and enter review once their artifact exists.
  (case when session.phase = 'awaiting_review' then 'in_progress' else session.phase end)::public.pipeline_phase_status,
  session.purpose,
  case when session.archived then '2026-06-01T00:00:00Z'::timestamptz end,
  '2026-06-01T00:00:00Z'::timestamptz - make_interval(hours => 10 + session.age_hours),
  '2026-06-02T00:00:00Z'::timestamptz - make_interval(hours => session.age_hours),
  pg_temp.tid(9, session.repository_slot),
  case when session.purpose = 'production' then 'LAT-' || session.slot end,
  case session.slot when 1 then 'https://linear.app/fixture/issue/LAT-1' end, case session.slot when 1 then 2 else 0 end
from fixture_sessions session join fixture_factories factory on factory.slot = session.factory_slot;
-- Artifacts (category 12): a session in review names its artifact
-- (zz_enforce_session_review_artifact_*). Replica mode keeps updated_at as fixed above.
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.tid(12, session.slot), factory.workspace_id, pg_temp.tid(6, session.slot),
  pg_temp.tid(5, session.factory_slot * 10 + session.stage_position),
  case session.stage_position when 1 then 'plan' else 'build' end, 1, to_jsonb(session.title)
from fixture_sessions session join fixture_factories factory on factory.slot = session.factory_slot
where session.phase = 'awaiting_review';
set local session_replication_role = replica;
update public.sessions target set phase_status = 'awaiting_review', current_artifact_id = pg_temp.tid(12, session.slot),
  current_artifact_version = 1
from fixture_sessions session
where session.phase = 'awaiting_review' and target.id = pg_temp.tid(6, session.slot);
set local session_replication_role = origin;

-- Runs (category 7). Runs 6 and 13 share a timestamp, so pages break the tie by id; run 10
-- has two later runs in its stage, so its newer run must be the earliest of them.
create temp table fixture_runs(slot integer primary key, session_slot integer, stage_position integer, status text,
  minute integer, provider text);
insert into fixture_runs values
  (1, 1, 1, 'success', 1, 'codex'), (2, 1, 1, 'error', 2, 'opencode'),
  (3, 2, 1, 'success', 3, 'codex'), (4, 2, 2, 'running', 4, 'codex'),
  (5, 3, 1, 'success', 5, 'opencode'), (6, 3, 2, 'success', 6, 'codex'),
  (7, 4, 1, 'error', 7, 'codex'), (8, 4, 1, 'queued', 8, 'opencode'),
  (9, 5, 1, 'success', 9, 'codex'), (10, 6, 1, 'canceled', 10, 'codex'),
  (11, 6, 1, 'success', 11, 'opencode'), (12, 7, 1, 'success', 12, 'codex'),
  (13, 3, 2, 'canceled', 6, 'codex'), (14, 6, 1, 'success', 13, 'codex');
grant select on fixture_runs to authenticated;
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, stage_name, model_provider,
  model_name, run_type, status, created_at, attempt_count)
select pg_temp.tid(7, run.slot), factory.workspace_id, pg_temp.tid(6, run.session_slot),
  pg_temp.tid(5, session.factory_slot * 10 + run.stage_position),
  case run.stage_position when 1 then 'plan' else 'build' end, case run.stage_position when 1 then 'Plan' else 'Build' end,
  run.provider, 'fixture-model', 'project', run.status::public.agent_run_status,
  '2026-06-03T00:00:00Z'::timestamptz + make_interval(mins => run.minute), 1
from fixture_runs run
join fixture_sessions session on session.slot = run.session_slot
join fixture_factories factory on factory.slot = session.factory_slot;

-- Transcript metadata: run 1 complete, run 2 interrupted with a failure receipt, run 5
-- expired (its events stay hidden), run 7 an unreadable receipt.
insert into public.agent_run_events(agent_run_id, workspace_id, attempt_count, sequence, kind, payload)
select pg_temp.tid(7, event.run_slot), pg_temp.tid(1, 1), 1, event.sequence, event.kind, event.payload::jsonb
from (values (1, 1, 'text', '{"text":"one"}'), (1, 2, 'capture_end', '{"status":"complete"}'),
  (2, 1, 'capture_end', '{"status":"interrupted"}'), (5, 1, 'text', '{"text":"expired"}'),
  (5, 2, 'capture_end', '{"status":"complete"}'), (11, 1, 'text', '{"text":"sibling"}')
) event(run_slot, sequence, kind, payload);
insert into public.agent_run_messages(workspace_id, agent_run_id, kind, message_md) values
  (pg_temp.tid(1, 1), pg_temp.tid(7, 2), 'run_failure', '{"version":1,"category":"timeout","code":"timeout"}'),
  (pg_temp.tid(1, 1), pg_temp.tid(7, 7), 'run_failure', 'not a receipt');
insert into public.agent_run_transcript_expirations(run_id, workspace_id, expired_at)
values (pg_temp.tid(7, 5), pg_temp.tid(1, 1), '2026-06-04T00:00:00Z');

-- Pull requests (category 10): session 1 has one with its factory's repository and one
-- without a repository; session 6 one in the sibling repository; session 7 is foreign.
insert into public.session_pull_requests(id, workspace_id, session_id, branch_name, pull_request_number,
  pull_request_url, github_repository_id, created_at)
select pg_temp.tid(10, pr.slot), factory.workspace_id, pg_temp.tid(6, pr.session_slot), 'latency-' || pr.slot,
  pr.number, 'https://github.com/fixture/repo/pull/' || pr.number, pg_temp.tid(9, pr.repository_slot),
  '2026-06-05T00:00:00Z'::timestamptz + make_interval(mins => pr.slot)
from (values (1, 1, 11, 1), (2, 1, 12, null), (3, 6, 61, 2), (4, 7, 71, null)) pr(slot, session_slot, number, repository_slot)
join fixture_sessions session on session.slot = pr.session_slot
join fixture_factories factory on factory.slot = session.factory_slot;

-- User 5 is an inactive member: membership rows stay, access does not.
update public.workspace_members set is_active = false where id = pg_temp.tid(3, 5);

-- Read helpers -------------------------------------------------------------------------
create temp table fixture_probe_sessions as
select 's' || slot as label, pg_temp.tid(6, slot) as id from fixture_sessions
union all select 'null', null::uuid
union all select 'unknown', 'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid;
grant select on fixture_probe_sessions to authenticated;

-- The helper's answer for every fixture session, a null and an unknown id.
create function pg_temp.session_access() returns text language sql stable as $$
  select string_agg(probe.label || '=' || internal.can_access_session(probe.id)::text, ' ' order by probe.label)
  from fixture_probe_sessions probe;
$$;

-- Rows the caller sees through policies that call internal.can_access_session.
create function pg_temp.visible_rows() returns text language sql stable as $$
  select 'runs:' || coalesce((select string_agg(run.slot::text, ',' order by run.slot) from fixture_runs run
      where exists (select 1 from public.agent_runs visible where visible.id = pg_temp.tid(7, run.slot))), '')
    || ' prs:' || coalesce((select string_agg(pr.slot::text, ',' order by pr.slot) from generate_series(1, 4) pr(slot)
      where exists (select 1 from public.session_pull_requests visible where visible.id = pg_temp.tid(10, pr.slot))), '')
    || ' expiries:' || (select count(*) from public.agent_run_transcript_expirations expiry
      where expiry.run_id = pg_temp.tid(7, 5));
$$;

create function pg_temp.run_slot(run uuid) returns integer language sql immutable as $$
  select nullif(regexp_replace(run::text, '^.*-', ''), '')::bigint::integer;
$$;

-- Catalog cases: workspace, cursor run, session, status, provider, stage, run, limit, factory.
create temp table catalog_cases(label text primary key, workspace_slot integer, cursor_run integer,
  session_slot integer, status public.agent_run_status, provider text, stage_slot integer, run_slot integer,
  page_limit integer, factory_slot integer);
insert into catalog_cases values
  ('default', 1, null, null, null, null, null, null, 20, null),
  ('limit-null', 1, null, null, null, null, null, null, null, null),
  ('limit-3', 1, null, null, null, null, null, null, 3, null),
  ('cursor-run-6', 1, 6, null, null, null, null, null, 4, null),
  ('cursor-run-13', 1, 13, null, null, null, null, null, 4, null),
  ('cursor-run-10', 1, 10, null, null, null, null, null, 2, 1),
  ('factory-1', 1, null, null, null, null, null, null, 20, 1),
  ('factory-2', 1, null, null, null, null, null, null, 20, 2),
  ('factory-foreign', 1, null, null, null, null, null, null, 20, 3),
  ('session-1', 1, null, 1, null, null, null, null, 20, null),
  ('session-6', 1, null, 6, null, null, null, null, 20, null),
  ('session-benchmark', 1, null, 5, null, null, null, null, 20, null),
  ('session-foreign', 1, null, 7, null, null, null, null, 20, null),
  ('status-error', 1, null, null, 'error', null, null, null, 20, null),
  ('status-canceled', 1, null, null, 'canceled', null, null, null, 20, null),
  ('provider-codex', 1, null, null, null, 'codex', null, null, 20, null),
  ('stage-build', 1, null, null, null, null, 12, null, 20, null),
  ('run-11', 1, null, null, null, null, null, 11, 1, null),
  ('run-benchmark', 1, null, null, null, null, null, 9, 1, null),
  ('run-foreign', 1, null, null, null, null, null, 12, 1, null),
  ('other-workspace', 2, null, null, null, null, null, null, 20, null);
grant select on catalog_cases to authenticated;

-- The runs on the page of every non-empty case, in order.
create function pg_temp.catalog_case(c catalog_cases) returns text language plpgsql as $$
begin
  return (select string_agg(pg_temp.run_slot(page.run_id)::text, ',' order by page.ordinality)
    from public.list_workspace_run_catalog(pg_temp.tid(1, c.workspace_slot),
      '2026-06-03T00:00:00Z'::timestamptz + make_interval(mins => (select minute from fixture_runs where slot = c.cursor_run)),
      pg_temp.tid(7, c.cursor_run), pg_temp.tid(6, c.session_slot), c.status, c.provider, pg_temp.tid(5, c.stage_slot),
      pg_temp.tid(7, c.run_slot), c.page_limit,
      (select factory.id from fixture_factories factory where factory.slot = c.factory_slot)) with ordinality page);
exception when sqlstate 'P0002' then
  return 'unavailable: ' || sqlerrm;
end;
$$;
create function pg_temp.catalog_runs() returns text language sql as $$
  select string_agg(c.label || '=' || pg_temp.catalog_case(c), ' ' order by c.label) from catalog_cases c;
$$;

-- The default page as "run:events/capture end/interrupted/expired/stage ordinal/newer run".
create function pg_temp.catalog_page(workspace_slot integer default 1) returns text language plpgsql as $$
begin
  return (select coalesce(string_agg(pg_temp.run_slot(page.run_id) || ':' ||
      case when page.has_events then 'h' else '-' end || case when page.capture_ended then 'e' else '-' end ||
      case when page.capture_interrupted then 'i' else '-' end ||
      case when page.transcript_expired_at is not null then 'x' else '-' end || '/' ||
      page.stage_ordinal || '/' || coalesce(pg_temp.run_slot(page.newer_run_id)::text, '-'),
    ' ' order by page.ordinality), '')
  from public.list_workspace_run_catalog(pg_temp.tid(1, workspace_slot)) with ordinality page);
exception when sqlstate 'P0002' then
  return 'unavailable';
end;
$$;

-- Session list cases. Each case is read twice: the first page and, when it has more, the
-- page after its last row.
create temp table list_cases(label text primary key, workspace_slug text, scope text, stage text, search text,
  page_limit integer, sort text, factory_slot integer, status text);
insert into list_cases values
  ('all-updated', 'member-read-latency', 'all', null, null, 50, 'updated', null, null),
  ('all-oldest', 'member-read-latency', 'all', null, null, 50, 'oldest', null, null),
  ('all-number', 'member-read-latency', 'all', null, null, 50, 'number', null, null),
  ('active', 'member-read-latency', 'active', null, null, 50, 'updated', null, null),
  ('archived', 'member-read-latency', 'archived', null, null, 50, 'updated', null, null),
  ('bad-scope-and-sort', 'member-read-latency', 'bogus', null, null, null, 'bogus', null, null),
  ('stage-plan', 'member-read-latency', 'all', 'plan', null, 50, 'updated', null, null),
  ('stage-build-active', 'member-read-latency', 'active', 'build', null, 50, 'updated', null, null),
  ('stage-absent', 'member-read-latency', 'all', 'review', null, 50, 'updated', null, null),
  ('search-text', 'member-read-latency', 'all', null, 'alpha', 50, 'updated', null, null),
  ('search-number', 'member-read-latency', 'all', null, '#2', 50, 'updated', null, null),
  ('search-number-paged', 'member-read-latency', 'all', null, '3', 1, 'updated', null, null),
  ('search-prefix', 'member-read-latency', 'all', null, 'LAT', 50, 'number', null, null),
  ('status-awaiting', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'awaiting_review'),
  ('status-in-progress', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'in_progress'),
  ('status-approved', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'approved'),
  ('status-rejected', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'rejected'),
  ('status-failed', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'failed'),
  ('page-2-updated', 'member-read-latency', 'all', null, null, 2, 'updated', null, null),
  ('page-2-oldest', 'member-read-latency', 'all', null, null, 2, 'oldest', null, null),
  ('page-2-number', 'member-read-latency', 'all', null, null, 2, 'number', null, null),
  ('page-1-status', 'member-read-latency', 'all', null, null, 1, 'updated', null, 'in_progress'),
  ('factory-1', 'member-read-latency', 'all', null, null, 50, 'updated', 1, null),
  ('factory-2', 'member-read-latency', 'all', null, null, 50, 'updated', 2, null),
  ('factory-foreign', 'member-read-latency', 'all', null, null, 50, 'updated', 3, null),
  ('other-workspace', 'member-read-latency-other', 'all', null, null, 50, 'updated', null, null),
  ('unknown-workspace', 'member-read-latency-missing', 'all', null, null, 50, 'updated', null, null);
grant select on list_cases to authenticated;

create function pg_temp.list_page(c list_cases, cursor_row jsonb default null) returns jsonb
language plpgsql as $$
declare
  factory uuid := (select factory.id from fixture_factories factory where factory.slot = c.factory_slot);
  cursor_updated timestamptz := (cursor_row->>'updatedAt')::timestamptz;
  cursor_session uuid := (cursor_row->>'id')::uuid;
  cursor_session_number integer := (cursor_row->>'number')::integer;
begin
  return public.get_session_list_page(c.workspace_slug, c.scope, c.stage, c.search, c.page_limit,
    cursor_updated, cursor_session, c.sort, cursor_session_number, factory, c.status);
end;
$$;

create function pg_temp.page_numbers(page jsonb) returns text language sql immutable as $$
  select string_agg(session->>'number', ',' order by ordinality)
  from jsonb_array_elements(page->'sessions') with ordinality item(session, ordinality);
$$;
-- Session numbers of every non-empty case, with the page after its last row when it has more.
create function pg_temp.list_numbers() returns text language sql as $$
  select string_agg(c.label || '=' || pg_temp.page_numbers(first.page)
      || case when (first.page->>'hasMore')::boolean
        then '/' || pg_temp.page_numbers(pg_temp.list_page(c, first.page->'sessions'->-1)) else '' end,
    ' ' order by c.label)
  from list_cases c cross join lateral (select pg_temp.list_page(c) as page) first
  where jsonb_array_length(coalesce(first.page->'sessions', '[]')) > 0;
$$;

-- What surrounds the rows, as "any session/active/archived/all stage:count,...", with the cases that share it.
create function pg_temp.list_facets() returns text language sql as $$
  select string_agg(envelope || ' = ' || labels, E'\n' order by labels) from (
    select envelope, string_agg(label, ' ' order by label) as labels from (
      select c.label, coalesce((page->>'hasAnySession') || '/' || (page#>>'{scopeFacets,active}') || '/'
          || (page#>>'{scopeFacets,archived}') || '/' || (page#>>'{scopeFacets,all}') || ' '
          || coalesce((select string_agg((facet->>'slug') || ':' || (facet->>'count'), ',' order by ordinality)
            from jsonb_array_elements(page->'stageFacets') with ordinality item(facet, ordinality)), '-'), 'no page') as envelope
      from list_cases c cross join lateral (select pg_temp.list_page(c) as page) read) cases
    group by envelope) grouped;
$$;

-- One page row as "number:latest run status:pull request numbers:repository".
create function pg_temp.list_cards(slug text default 'member-read-latency') returns text language sql as $$
  select coalesce(string_agg((session->>'number') || ':' || coalesce(session->>'latestRunStatus', '-') || ':' ||
      coalesce((select string_agg(pr->>'pullRequestNumber' || coalesce('@' || (pr->>'repositoryFullName'), ''), ',' order by ordinality)
        from jsonb_array_elements(session->'pullRequests') with ordinality pull(pr, ordinality)), '-') || ':' ||
      coalesce(session->>'repositoryFullName', '-'),
    ' ' order by ordinality), '')
  from jsonb_array_elements(public.get_session_list_page(slug, sort_key => 'number')->'sessions')
    with ordinality item(session, ordinality);
$$;

-- Helper hardening ---------------------------------------------------------------------
select ok(prosecdef and provolatile = 's' and proconfig = array['search_path=""']
    and prolang = (select oid from pg_language where lanname = 'plpgsql')
    and prorettype = 'boolean'::regtype and pg_get_userbyid(proowner) = 'postgres',
  'internal.can_access_session is a stable PL/pgSQL definer owned by postgres with an empty search path')
from pg_proc where oid = 'internal.can_access_session(uuid)'::regprocedure;
select is((select pg_get_function_arguments('internal.can_access_session(uuid)'::regprocedure)),
  'target_session_id uuid', 'internal.can_access_session keeps its argument');
select is((select array_agg(acl.grantee::regrole::text order by acl.grantee::regrole::text)
    from pg_proc, aclexplode(proacl) acl where oid = 'internal.can_access_session(uuid)'::regprocedure),
  array['authenticated', 'postgres', 'service_role'], 'internal.can_access_session keeps its grants');
select ok(not prosecdef and proconfig @> array['search_path=""', 'plan_cache_mode=force_custom_plan'],
  'the run catalog stays invoker with its configuration')
from pg_proc where oid = 'public.list_workspace_run_catalog(uuid,timestamptz,uuid,uuid,public.agent_run_status,text,uuid,uuid,integer,uuid,uuid,uuid)'::regprocedure;
select ok(not prosecdef and proconfig = array['search_path=public, pg_temp'],
  'the session list stays invoker with its search path')
from pg_proc where oid = 'public.get_session_list_page(text,text,text,text,integer,timestamptz,uuid,text,integer,uuid,text)'::regprocedure;
select is((select array_agg(acl.grantee::regrole::text order by acl.grantee::regrole::text)
    from pg_proc, aclexplode(proacl) acl where oid = signature::regprocedure),
  array['authenticated', 'postgres'], signature || ' keeps its grants')
from (values ('public.list_workspace_run_catalog(uuid,timestamptz,uuid,uuid,public.agent_run_status,text,uuid,uuid,integer,uuid,uuid,uuid)'),
  ('public.get_session_list_page(text,text,text,text,integer,timestamptz,uuid,text,integer,uuid,text)')) rpc(signature);
select is((select indexdef from pg_indexes where schemaname = 'public'
    and indexname = 'agent_runs_workspace_session_created_id_idx'),
  'CREATE INDEX agent_runs_workspace_session_created_id_idx ON public.agent_runs USING btree (workspace_id, session_id, created_at DESC, id DESC)',
  'latest-run lookups have a workspace and session ordered index');
-- Session-only run reads (timeline, run pages, active run) need an index led
-- by session_id; the workspace-led one cannot serve them.
select is((select indexdef from pg_indexes where schemaname = 'public'
    and indexname = 'agent_runs_session_created_id_idx'),
  'CREATE INDEX agent_runs_session_created_id_idx ON public.agent_runs USING btree (session_id, created_at DESC, id DESC)',
  'session-scoped run lookups keep their session ordered index');

-- Dashboard cards as "number:latest run:status", lane by lane.
create function pg_temp.dashboard_cards(factory_slot integer, workspace_slot integer default 1) returns text
language sql as $$
  select coalesce(string_agg((card->>'number') || ':' || coalesce(pg_temp.run_slot((card->>'latestRunId')::uuid)::text, '-')
      || ':' || coalesce(card->>'latestRunStatus', '-'), ' ' order by lane_ordinality, card_ordinality), '')
  from jsonb_array_elements(public.get_filtered_pipeline_dashboard_page(pg_temp.tid(1, workspace_slot),
      target_factory_id => (select factory.id from fixture_factories factory where factory.slot = factory_slot))->'lanes')
    with ordinality lane(lane, lane_ordinality)
  cross join lateral jsonb_array_elements(lane->'cards') with ordinality card(card, card_ordinality);
$$;

-- Identity matrix ------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
-- Every read as one caller.
create function pg_temp.check_identity(who text, expected_access text, expected_rows text,
  expected_catalog text, expected_cards text, expected_dashboard text)
returns setof text language plpgsql as $$
begin
  return next is(pg_temp.session_access(), expected_access, who || ': internal.can_access_session answers');
  return next is(pg_temp.visible_rows(), expected_rows, who || ': runs, pull requests and expiries visible through policies');
  return next is(pg_temp.catalog_page(), expected_catalog, who || ': run catalog default page');
  return next is(pg_temp.list_cards(), expected_cards, who || ': session list rows by number');
  return next is(pg_temp.dashboard_cards(1) || ' | ' || pg_temp.dashboard_cards(2), expected_dashboard,
    who || ': pipeline dashboard cards and latest runs');
end;
$$;

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000001';
select * from pg_temp.check_identity('owner',
  'null=false s1=true s2=true s3=true s4=true s5=false s6=true s7=false unknown=false',
  'runs:1,2,3,4,5,6,7,8,10,11,13,14 prs:1,2,3 expiries:1',
  '14:----/3/- 11:h---/2/- 10:----/1/11 8:----/2/- 7:----/1/8 13:----/2/- 6:----/1/- 5:---x/1/- 4:----/1/- 3:----/1/- 2:hei-/2/- 1:he--/1/-',
  '6:success:61@fixture/repo-2:fixture/repo-2 4:queued:-:- 3:canceled:-:- 2:running:-:- 1:error:12,11@fixture/repo-1:fixture/repo-1',
  '1:2:error 4:8:queued 2:4:running | 6:14:success');
select is(pg_temp.list_numbers(),
  'active=1,2,4,6 all-number=6,4,3,2,1 all-oldest=6,4,3,2,1 all-updated=1,2,3,4,6 archived=3 bad-scope-and-sort=1,2,3,4,6 '
  'factory-1=1,2,3,4 factory-2=6 page-1-status=2/4 page-2-number=6,4/3,2 '
  'page-2-oldest=6,4/3,2 page-2-updated=1,2/3,4 search-number=2 search-number-paged=3 search-prefix=6,4,3,2,1 '
  'search-text=1 stage-build-active=2 stage-plan=1,4,6 status-approved=3 status-awaiting=6 '
  'status-failed=1 status-in-progress=2,4',
  'owner: every session list case returns the expected sessions in order');
select is(pg_temp.list_facets(), $$true/4/1/5 plan:3,build:1 = active
true/4/1/5 plan:3,build:2 = all-number all-oldest all-updated bad-scope-and-sort page-2-number page-2-oldest page-2-updated search-prefix
true/4/1/5 build:1 = archived
true/3/1/4 plan:2,build:2 = factory-1
true/1/0/1 plan:1 = factory-2 search-text status-awaiting status-failed
false/0/0/0 - = factory-foreign
no page = other-workspace unknown-workspace
true/2/0/2 plan:1,build:1 = page-1-status status-in-progress
true/1/0/1 build:1 = search-number
true/0/1/1 build:1 = search-number-paged status-approved
true/0/0/0 plan:3,build:2 = stage-absent
true/1/1/2 plan:3,build:1 = stage-build-active
true/3/0/3 plan:3,build:2 = stage-plan
true/0/0/0 - = status-rejected$$,
  'owner: every session list case returns its scope and stage counts');
select is(pg_temp.catalog_runs(),
  'cursor-run-10=8,7 cursor-run-13=6,5,4,3 cursor-run-6=5,4,3,2 default=14,11,10,8,7,13,6,5,4,3,2,1 '
  'factory-1=8,7,13,6,5,4,3,2,1 factory-2=14,11,10 limit-3=14,11,10 limit-null=14,11,10,8,7,13,6,5,4,3,2,1 '
  'other-workspace=unavailable: Run catalog workspace is unavailable. provider-codex=14,10,7,13,6,4,3,1 '
  'run-11=11 session-1=2,1 session-6=14,11,10 stage-build=13,6,4 status-canceled=10,13 status-error=7,2',
  'owner: every run catalog case returns the expected runs in order, and another workspace fails closed');
select is((select to_jsonb(page) from public.list_workspace_run_catalog(pg_temp.tid(1, 1), p_run_id => pg_temp.tid(7, 2)) page),
  $${"job_id": null, "run_id": "1a7e0000-0007-4000-8000-000000000002", "status": "error", "stage_id":
    "1a7e0000-0005-4000-8000-000000000011", "created_at": "2026-06-03T00:02:00+00:00", "has_events": true,
    "model_name": "fixture-model", "session_id": "1a7e0000-0006-4000-8000-000000000001", "stage_name": "Plan",
    "started_at": null, "finished_at": null, "input_tokens": null, "newer_run_id": null, "attempt_count": 1,
    "capture_ended": true, "output_tokens": null, "session_title": "Alpha login fix", "stage_ordinal": 2,
    "model_provider": "opencode", "session_number": 1, "total_cost_usd": null, "cost_provenance": "unavailable",
    "failure_receipt": "{\"code\": \"timeout\", \"version\": 1, \"category\": \"timeout\"}", "token_provenance":
    "unavailable", "usage_finalized_at": null, "capture_interrupted": true, "transcript_expired_at": null,
    "source_recovery_required": false}$$::jsonb
    || jsonb_build_object('last_activity_at', now(), 'factory_id', (select id from fixture_factories where slot = 1)),
  'owner: a run catalog row carries every column');
select is(pg_temp.list_page((select c from list_cases c where label = 'search-text'))->'sessions'->0,
  $${"id": "1a7e0000-0006-4000-8000-000000000001", "title": "Alpha login fix", "number": 1, "createdAt":
    "2026-05-31T13:00:00+00:00", "updatedAt": "2026-06-01T23:00:00+00:00", "archivedAt": null, "pipelineId":
    "1a7e0000-0004-4000-8000-000000000001", "phaseStatus": "awaiting_review", "workspaceId":
    "1a7e0000-0001-4000-8000-000000000001", "linearIssueId": "LAT-1", "currentStageId":
    "1a7e0000-0005-4000-8000-000000000011", "linearIssueUrl": "https://linear.app/fixture/issue/LAT-1",
    "rejectionCount": 2, "latestRunStatus": "error", "currentStageName": "Plan", "currentStageSlug": "plan",
    "pullRequestCount": 2, "repositoryFullName": "fixture/repo-1", "currentStagePosition": 1,
    "currentArtifactVersion": 1}$$::jsonb
    || jsonb_build_object('pullRequests', (select jsonb_agg(pr || jsonb_build_object('updatedAt', now()) order by ordinality)
      from jsonb_array_elements($$[{"id": "1a7e0000-0010-4000-8000-000000000002", "isDraft": null, "branchName": "latency-2", "pullRequestUrl":
        "https://github.com/fixture/repo/pull/12", "pullRequestState": null, "pullRequestNumber": 12,
        "repositoryHtmlUrl": null, "repositoryFullName": null}, {"id": "1a7e0000-0010-4000-8000-000000000001",
        "isDraft": null, "branchName": "latency-1", "pullRequestUrl": "https://github.com/fixture/repo/pull/11",
        "pullRequestState": null, "pullRequestNumber": 11, "repositoryHtmlUrl":
        "https://github.com/fixture/repo-1", "repositoryFullName": "fixture/repo-1"}]$$) with ordinality item(pr, ordinality))),
  'owner: a session list row carries every field');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000002';
select * from pg_temp.check_identity('admin',
  'null=false s1=true s2=true s3=true s4=true s5=false s6=true s7=false unknown=false',
  'runs:1,2,3,4,5,6,7,8,10,11,13,14 prs:1,2,3 expiries:1',
  '14:----/3/- 11:h---/2/- 10:----/1/11 8:----/2/- 7:----/1/8 13:----/2/- 6:----/1/- 5:---x/1/- 4:----/1/- 3:----/1/- 2:hei-/2/- 1:he--/1/-',
  '6:success:61@fixture/repo-2:fixture/repo-2 4:queued:-:- 3:canceled:-:- 2:running:-:- 1:error:12,11@fixture/repo-1:fixture/repo-1',
  '1:2:error 4:8:queued 2:4:running | 6:14:success');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000003';
select * from pg_temp.check_identity('default-factory member',
  'null=false s1=true s2=true s3=true s4=true s5=false s6=false s7=false unknown=false',
  'runs:1,2,3,4,5,6,7,8,13 prs:1,2 expiries:1',
  '8:----/2/- 7:----/1/8 13:----/2/- 6:----/1/- 5:---x/1/- 4:----/1/- 3:----/1/- 2:hei-/2/- 1:he--/1/-',
  '4:queued:-:- 3:canceled:-:- 2:running:-:- 1:error:12,11@fixture/repo-1:fixture/repo-1',
  '1:2:error 4:8:queued 2:4:running | ');
select is(pg_temp.list_numbers(),
  'active=1,2,4 all-number=4,3,2,1 all-oldest=4,3,2,1 all-updated=1,2,3,4 archived=3 bad-scope-and-sort=1,2,3,4 '
  'factory-1=1,2,3,4 page-1-status=2/4 page-2-number=4,3/2,1 page-2-oldest=4,3/2,1 '
  'page-2-updated=1,2/3,4 search-number=2 search-number-paged=3 search-prefix=4,3,2,1 search-text=1 stage-build-active=2 '
  'stage-plan=1,4 status-approved=3 status-failed=1 status-in-progress=2,4',
  'default-factory member: every session list case returns only their factory''s sessions in order');
select is(pg_temp.list_facets(), $$true/3/1/4 plan:2,build:1 = active
true/3/1/4 plan:2,build:2 = all-number all-oldest all-updated bad-scope-and-sort factory-1 page-2-number page-2-oldest page-2-updated search-prefix
true/3/1/4 build:1 = archived
false/0/0/0 - = factory-2 factory-foreign
no page = other-workspace unknown-workspace
true/2/0/2 plan:1,build:1 = page-1-status status-in-progress
true/1/0/1 build:1 = search-number
true/0/1/1 build:1 = search-number-paged status-approved
true/1/0/1 plan:1 = search-text status-failed
true/0/0/0 plan:2,build:2 = stage-absent
true/1/1/2 plan:2,build:1 = stage-build-active
true/2/0/2 plan:2,build:2 = stage-plan
true/0/0/0 - = status-awaiting status-rejected$$,
  'default-factory member: scope and stage counts cover only their factory');
select is(pg_temp.catalog_runs(),
  'cursor-run-10=8,7 cursor-run-13=6,5,4,3 cursor-run-6=5,4,3,2 default=8,7,13,6,5,4,3,2,1 '
  'factory-1=8,7,13,6,5,4,3,2,1 limit-3=8,7,13 limit-null=8,7,13,6,5,4,3,2,1 other-workspace=unavailable: '
  'Run catalog workspace is unavailable. provider-codex=7,13,6,4,3,1 session-1=2,1 stage-build=13,6,4 '
  'status-canceled=13 status-error=7,2',
  'default-factory member: every run catalog case returns only their factory''s runs in order');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000008';
select * from pg_temp.check_identity('sibling-factory member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=true s7=false unknown=false',
  'runs:10,11,14 prs:3 expiries:0',
  '14:----/3/- 11:h---/2/- 10:----/1/11',
  '6:success:61@fixture/repo-2:fixture/repo-2',
  ' | 6:14:success');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000004';
select * from pg_temp.check_identity('revoked factory member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', '', '', ' | ');
select is(public.get_session_list_page('member-read-latency'),
  '{"hasAnySession":false,"hasMore":false,"scopeFacets":{"active":0,"archived":0,"all":0},"sessions":[],"stageFacets":[],
    "workspaceId":"1a7e0000-0001-4000-8000-000000000001"}'::jsonb,
  'revoked factory member: gets an empty session list');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000005';
select * from pg_temp.check_identity('inactive member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', 'unavailable', '', ' | ');
select is(public.get_session_list_page('member-read-latency'), null, 'inactive member: gets no session list page');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000006';
select * from pg_temp.check_identity('non-member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', 'unavailable', '', ' | ');
select is(public.get_session_list_page('member-read-latency'), null, 'non-member: gets no session list page');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000007';
select * from pg_temp.check_identity('other workspace owner',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=true unknown=false',
  'runs:12 prs:4 expiries:0', 'unavailable', '', ' | ');
select is(public.get_session_list_page('member-read-latency'), null, 'other workspace owner: gets no session list page');
select is(pg_temp.catalog_page(2), '12:----/1/-', 'other workspace owner: reads their own run catalog');
select is(pg_temp.list_cards('member-read-latency-other'), '1:success:71:-',
  'other workspace owner: reads their own session list');

-- A service-role claim sees every production session; benchmark trials stay hidden.
set local request.jwt.claim.sub = '';
set local request.jwt.claim.role = 'service_role';
select is(pg_temp.session_access(), 'null=false s1=true s2=true s3=true s4=true s5=false s6=true s7=true unknown=false',
  'service-role claim: internal.can_access_session admits every production session');
set local request.jwt.claim.role = 'authenticated';

-- Realtime evaluates policies with request.jwt.claims and a primary-key probe.
set local request.jwt.claims = '{"sub":"1a7e0000-0000-4000-8000-000000000003","role":"authenticated"}';
select is(pg_temp.session_access(), 'null=false s1=true s2=true s3=true s4=true s5=false s6=false s7=false unknown=false',
  'realtime-style claims: internal.can_access_session answers like the member''s own session');
select ok(exists(select 1 from public.agent_runs where id = pg_temp.tid(7, 1)),
  'a realtime-style probe admits a factory member''s run');
select ok(not exists(select 1 from public.agent_runs where id = pg_temp.tid(7, 10)),
  'a realtime-style probe refuses another factory''s run');
select ok(not exists(select 1 from public.session_pull_requests where id = pg_temp.tid(10, 3)),
  'a realtime-style probe refuses another factory''s pull request');
set local request.jwt.claims = '';
reset role;

-- Anonymous callers reach none of it.
set local role anon;
select throws_ok($$select * from public.list_workspace_run_catalog('1a7e0000-0001-4000-8000-000000000001')$$,
  '42501', 'permission denied for function list_workspace_run_catalog', 'anonymous callers cannot read the run catalog');
select throws_ok($$select public.get_session_list_page('member-read-latency')$$,
  '42501', 'permission denied for function get_session_list_page', 'anonymous callers cannot read the session list');
select throws_ok($$select internal.can_access_session('1a7e0000-0006-4000-8000-000000000001')$$,
  '42501', null, 'anonymous callers cannot evaluate the session helper');
select throws_ok($$select 1 from public.agent_runs$$, '42501', 'permission denied for table agent_runs',
  'anonymous callers cannot read runs');
reset role;

-- Deletion requested: the owner loses access.
update public.workspaces set deletion_requested_at = clock_timestamp() where id = pg_temp.tid(1, 1);
set local role authenticated;
set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000001';
select * from pg_temp.check_identity('owner of a workspace with deletion requested',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', 'unavailable', '', ' | ');
reset role;

select * from finish();
rollback;
