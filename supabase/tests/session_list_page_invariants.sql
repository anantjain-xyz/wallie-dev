-- What the session list and the pipeline board return, over generated sessions, searches,
-- pages and repository owners. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

-- Rows are written without triggers so that they can carry any number and any repository owner.
create function pg_temp.add_session(id uuid, number integer, title text, factory uuid, pipeline uuid, stage uuid,
  repository uuid default null, prompt text default '', archived boolean default false, age integer default 0)
returns void language sql as $$
  insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
    github_repository_id, archived_at, created_at, updated_at)
  values (id, pg_temp.fx(2), factory, number, title, prompt, pipeline, stage, repository,
    case when archived then '2026-01-01'::timestamptz end, '2026-01-01', '2026-06-01'::timestamptz - make_interval(hours => age))
$$;
create temp table home as select id from public.factories where workspace_id = pg_temp.fx(2) and is_default;
set local session_replication_role = replica;
-- The titles and prompts of other sessions mention these numbers, on both sides in time and number.
select pg_temp.add_session(pg_temp.fx(100 + slot), number,
  case when slot = 3 then 'Inline comments' else 'Release ' || (array[42, 7, 1, 1007, 2147483647])[1 + slot % 5] end,
  (select id from home), pg_temp.fx(4), pg_temp.fx(11 + slot % 2), null,
  case when slot % 3 = 0 then '' else 'Follow up of #42 and 1234567' end, slot % 4 = 0, pg_temp.pick('age' || slot, 5))
from (values (1, 1), (2, 7), (3, 42), (4, 70), (5, 142), (6, 420), (7, 1007), (8, 65536), (9, 1234567), (10, 2147483647)) session(slot, number);
set local session_replication_role = origin;

create temp table wanted as select session.id, session.number, session.archived_at is not null as archived, stage.slug
from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
where session.workspace_id = pg_temp.fx(2);
set local "request.jwt.claim.role" = 'authenticated';
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(1), 'role', 'authenticated')::text, true);
create function pg_temp.list_page(query text, sort text, size integer, last_row jsonb default null, scope text default 'all',
  stage text default null) returns jsonb language sql security invoker set role = authenticated as $$
  select public.get_session_list_page('pipeline-invariants', session_scope => scope, stage_filter_slug => stage,
    search_query => query, sort_key => sort, page_limit => size, cursor_id => (last_row ->> 'id')::uuid,
    cursor_number => (last_row ->> 'number')::integer, cursor_updated_at => (last_row ->> 'updatedAt')::timestamptz)
$$;
-- The session numbers of every page, in the order a reader sees them.
create function pg_temp.walk(query text, sort text, size integer) returns integer[] language plpgsql as $$
declare page jsonb; seen integer[] := '{}';
begin
  for step in 1..30 loop
    page := pg_temp.list_page(query, sort, size, page -> 'sessions' -> -1);
    seen := seen || array(select (item ->> 'number')::integer from jsonb_array_elements(page -> 'sessions') with ordinality rows(item, place) order by place);
    exit when not (page ->> 'hasMore')::boolean;
  end loop;
  return seen;
end;
$$;

-- Fix: 78f55d0e (#612)
do $$
declare target record; sort text; spelling text; size integer; seen integer[]; matching integer[]; page jsonb; example text;
begin
  for target in select * from wanted loop
    -- Independent of the RPC: the session itself and every session whose text mentions the number.
    select array_agg(number order by number) into matching from public.sessions
    where workspace_id = pg_temp.fx(2) and (number = target.number or concat(title, ' ', prompt_md) like '%' || target.number || '%');
    foreach sort in array array['updated', 'oldest', 'number'] loop
      foreach spelling in array array['%s', '#%s', '00%s', '#000%s', E' \t#%s\n'] loop
        size := (array[1, 2, 3, 50])[1 + pg_temp.pick(target.number || sort || spelling, 4)];
        example := format('%s sorted by %s, %s per page', to_json(format(spelling, target.number)), sort, size);
        seen := pg_temp.walk(format(spelling, target.number), sort, size);
        if seen[1] is distinct from target.number then
          insert into violation values ('search', example, 'first is ' || coalesce(seen[1]::text, 'nothing'));
        elsif array(select unnest(seen) order by 1) is distinct from matching then
          insert into violation values ('search', example, format('pages hold %s instead of %s', seen, matching));
        end if;
        insert into tried values ('search', size::text);
      end loop;
    end loop;
    page := pg_temp.list_page('#' || target.number, 'updated', 50, null, case when target.archived then 'archived' else 'active' end, target.slug);
    if page #>> '{sessions,0,number}' is distinct from target.number::text
      or (page #>> '{scopeFacets,all}')::integer is distinct from (select count(*) from wanted where number = any(matching) and slug = target.slug)
      or (select sum((facet ->> 'count')::integer) from jsonb_array_elements(page -> 'stageFacets') facet)
        is distinct from (select count(*) from wanted where number = any(matching) and archived = target.archived) then
      insert into violation values ('search', '#' || target.number || ' with its scope and stage selected', 'the session or a count is missing');
    end if;
  end loop;
  foreach spelling in array array['#', '0', '#0', '2147483648', '#99999999999999999999'] loop
    if jsonb_array_length(pg_temp.list_page(spelling, 'updated', 50) -> 'sessions') <>
      (select count(*) from public.sessions where workspace_id = pg_temp.fx(2) and concat(title, ' ', prompt_md) like '%' || spelling || '%') then
      insert into violation values ('search', spelling, 'a query that is no session number is not a text search');
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'search'$$,
  'searching a session number, with or without # and zeros, lists that session first and once over all pages, then the sessions that mention it');
select is((select count(distinct example) from tried where rule = 'search'), 4::bigint, 'searches used every page size');

set local "request.jwt.claim.role" = 'service_role';
-- Two factories, each with a repository; sessions and pull requests name either repository or none.
insert into public.factories(id, workspace_id, name, slug, is_default) values (pg_temp.fx(30), pg_temp.fx(2), 'Other', 'other', false);
insert into public.pipelines(id, workspace_id, factory_id, name, is_default) values (pg_temp.fx(31), pg_temp.fx(2), pg_temp.fx(30), 'Other', false);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.fx(32), pg_temp.fx(31), pg_temp.fx(2), 1, 'other', 'Other', 'Prompt');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
values (pg_temp.fx(33), pg_temp.fx(2), pg_temp.fx(30), pg_temp.fx(5), 1067003, 'other', 'fixture/other', true, 'https://github.test/other', 'main');
insert into auth.users(id, email) select pg_temp.fx(slot), slot || '-list-invariants@example.test' from generate_series(34, 35) slot;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.fx(slot + 10), pg_temp.fx(2), pg_temp.fx(slot), 'human', 'member' from generate_series(34, 35) slot;
delete from public.factory_members where member_id in (pg_temp.fx(44), pg_temp.fx(45));
insert into public.factory_members(workspace_id, factory_id, member_id, role)
values (pg_temp.fx(2), (select id from home), pg_temp.fx(44), 'member'), (pg_temp.fx(2), pg_temp.fx(30), pg_temp.fx(45), 'member');

create temp table world as
select 200 + row_number() over () as slot, home_session, own_repository, linked::text[] as linked
from unnest(array[true, false]) home_session, unnest(array['none', 'home', 'other']) own_repository,
  unnest(array['{}', '{none}', '{home}', '{other}', '{none,home}', '{home,other}', '{other,other}', '{none,home,other}']) linked;
create function pg_temp.repository_of(owner text) returns uuid language sql immutable as $$
  select case owner when 'home' then pg_temp.fx(6) when 'other' then pg_temp.fx(33) end
$$;
set local session_replication_role = replica;
delete from public.sessions where workspace_id = pg_temp.fx(2);
select pg_temp.add_session(pg_temp.fx(slot::integer), slot::integer, 'Session ' || slot,
  case when home_session then (select id from home) else pg_temp.fx(30) end,
  case when home_session then pg_temp.fx(4) else pg_temp.fx(31) end,
  case when home_session then pg_temp.fx(11) else pg_temp.fx(32) end, pg_temp.repository_of(own_repository)) from world;
insert into public.session_pull_requests(id, session_id, workspace_id, branch_name, github_repository_id, pull_request_number, pull_request_url)
select pg_temp.fx((slot * 10 + place)::integer), pg_temp.fx(slot::integer), pg_temp.fx(2), 'branch-' || slot || '-' || place, pg_temp.repository_of(owner),
  slot * 10 + place, 'https://github.test/pull/' || slot * 10 + place
from world, unnest(linked) with ordinality link(owner, place);
set local session_replication_role = origin;

set local "request.jwt.claim.role" = 'authenticated';
create function pg_temp.board_cards(query text default null) returns setof jsonb language sql security invoker set role = authenticated as $$
  select card from jsonb_array_elements(public.get_filtered_pipeline_dashboard_page('1a7e0000-0000-4000-8000-000000000002',
    page_limit => 25, search_query => query) -> 'lanes') lane, jsonb_array_elements(lane -> 'cards') card
$$;
-- Fix: 4fb8bc38 (#660)
do $$
declare viewer integer; shown record; expected jsonb; page jsonb; found bigint[];
begin
  -- The owner reads both factories; each member reads one.
  foreach viewer in array array[1, 34, 35] loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(viewer), 'role', 'authenticated')::text, true);
    page := pg_temp.list_page(null, 'number', 100);
    for shown in
      select 'list' as source, world.*, item ->> 'repositoryFullName' as repository, item -> 'pullRequests' as pulls,
        (item ->> 'pullRequestCount')::integer as pull_count
      from jsonb_array_elements(page -> 'sessions') item join world on slot = (item ->> 'number')::integer
      union all
      select 'board', world.*, null, card -> 'pullRequests', null from pg_temp.board_cards() card join world on slot = (card ->> 'number')::integer
    loop
      insert into tried values (shown.source, viewer || ' ' || shown.slot);
      select coalesce(jsonb_agg(shown.slot * 10 + place order by place), '[]') into expected
      from unnest(shown.linked) with ordinality link(owner, place) where owner in ('none', case when shown.home_session then 'home' else 'other' end);
      if (select coalesce(jsonb_agg(pull -> 'pullRequestNumber' order by pull -> 'pullRequestNumber'), '[]') from jsonb_array_elements(shown.pulls) pull) is distinct from expected
        or shown.pull_count <> jsonb_array_length(expected) then
        insert into violation values ('factory', shown.source || ' for viewer ' || viewer || ', ' || shown::text, 'expected pull requests ' || expected::text);
      end if;
      if shown.source = 'list' and shown.repository is distinct from (case
        when shown.home_session and shown.own_repository = 'home' then 'fixture/generated'
        when not shown.home_session and shown.own_repository = 'other' then 'fixture/other' end) then
        insert into violation values ('factory', 'list for viewer ' || viewer || ', ' || shown::text, 'a repository of another factory is named');
      end if;
    end loop;
    -- Finding a card by pull request number is another way to learn that the link exists.
    select array_agg(distinct (card ->> 'number')::bigint order by (card ->> 'number')::bigint) into found from pg_temp.board_cards('pr #2') card;
    if found is distinct from (select array_agg(slot order by slot) from world
      where (viewer = 1 or (viewer = 34) = home_session) and linked && array['none', case when home_session then 'home' else 'other' end]) then
      insert into violation values ('factory', 'board search for viewer ' || viewer, 'found ' || coalesce(found::text, 'nothing'));
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'factory'$$,
  'a session row on the list or the board names only repositories and pull requests of its own factory, or without a repository');
select results_eq($$select rule, count(distinct example) from tried where rule in ('list', 'board') group by rule order by rule$$,
  $$values ('board', 96::bigint), ('list', 96::bigint)$$, 'the owner saw every generated session and each member those of one factory');

select * from finish();
rollback;
