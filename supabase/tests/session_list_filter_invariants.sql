-- Every page of the session list, over generated sessions, scopes, stages, searches and page
-- sizes, against a plain scan of the sessions table. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

-- More sessions than any page tried below holds; most share an update time with others.
create temp table listed as
select slot as number, pg_temp.fx(100 + slot) as id, pg_temp.pick('archived' || slot, 3) = 0 as archived,
  1 + pg_temp.pick('stage' || slot, 3) as stage, pg_temp.pick('age' || slot, 12) as age,
  (array['Alpha launch', 'beta ALPHA', 'Tax at 50% off', 'Gamma', 'alphabet'])[1 + pg_temp.pick('title' || slot, 5)] as title,
  (array['', 'rename snake_case', 'ask about alpha', 'nothing here'])[1 + pg_temp.pick('prompt' || slot, 4)] as prompt,
  case when pg_temp.pick('issue' || slot, 3) = 0 then 'OP-' || 500 + slot end as issue,
  (array[null, 'queued', 'started', 'running', 'success', 'error', 'canceled'])[1 + pg_temp.pick('latest' || slot, 7)] as latest_run,
  (array[null, 'error', 'success', 'canceled'])[1 + pg_temp.pick('earlier' || slot, 4)] as earlier_run
from generate_series(1, 40) slot;
update listed set earlier_run = null where latest_run is null;

set local session_replication_role = replica;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, linear_issue_id, pipeline_id,
  current_stage_id, archived_at, created_at, updated_at)
select listed.id, pg_temp.fx(2), factory.id, number, title, prompt, issue, pg_temp.fx(4), pg_temp.fx(10 + stage),
  case when archived then '2026-01-01'::timestamptz end, '2026-01-01', '2026-06-01'::timestamptz - make_interval(hours => age)
from listed cross join public.factories factory where factory.workspace_id = pg_temp.fx(2) and factory.is_default;
insert into public.agent_runs(workspace_id, agent_id, agent_prompt_revision_id, session_id, run_type, model_provider, model_name, status, created_at)
select pg_temp.fx(2), gen_random_uuid(), gen_random_uuid(), id, 'stage', 'codex', 'fixture', status::public.agent_run_status,
  '2026-02-01'::timestamptz + make_interval(mins => place)
from listed cross join lateral (values (earlier_run, 0), (latest_run, 1)) run(status, place) where status is not null;
set local session_replication_role = origin;

set local "request.jwt.claim.role" = 'authenticated';
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(1), 'role', 'authenticated')::text, true);
create function pg_temp.page(scope text, stage text, query text, sort text, size integer, last_row jsonb) returns jsonb
language sql security invoker set role = authenticated as $$
  select public.get_session_list_page('pipeline-invariants', session_scope => scope, stage_filter_slug => stage,
    search_query => query, sort_key => sort, page_limit => size, cursor_id => (last_row ->> 'id')::uuid,
    cursor_number => (last_row ->> 'number')::integer, cursor_updated_at => (last_row ->> 'updatedAt')::timestamptz)
$$;

do $$
declare choice record; page jsonb; rows jsonb; seen integer[]; expected integer[]; example text;
begin
  for choice in
    select scope, stage, query, sort, (array[1, 4, 7, 25])[1 + pg_temp.pick(concat_ws('/', scope, stage, query, sort), 4)] as size
    from unnest(array['all', 'active', 'archived']) scope, unnest(array[null, 1, 2, 3]) stage,
      unnest(array[null, 'alpha', 'LAUNCH', '50%', 'snake_case', 'op-5', 'absent']) query, unnest(array['updated', 'oldest', 'number']) sort
  loop
    example := format('%s, stage %s, search %s, sorted by %s, %s per page', choice.scope, coalesce(choice.stage::text, 'any'),
      coalesce(choice.query, 'nothing'), choice.sort, choice.size);
    rows := '[]';
    page := null;
    for step in 1..45 loop
      page := pg_temp.page(choice.scope, 'stage-' || choice.stage, choice.query, choice.sort, choice.size, page -> 'sessions' -> -1);
      rows := rows || (page -> 'sessions');
      exit when not (page ->> 'hasMore')::boolean;
    end loop;
    seen := array(select (item ->> 'number')::integer from jsonb_array_elements(rows) item order by 1);
    expected := array(select number from listed
      where (choice.scope = 'all' or archived = (choice.scope = 'archived')) and (choice.stage is null or stage = choice.stage)
        and (choice.query is null or strpos(lower(concat_ws(E'\n', title, prompt, issue)), lower(choice.query)) > 0) order by 1);
    if seen is distinct from expected then
      insert into violation values ('pages', example, format('all pages hold %s instead of %s', seen, expected));
    end if;
    insert into violation select 'latest run', example, item::text from jsonb_array_elements(rows) item
      join listed on number = (item ->> 'number')::integer where item ->> 'latestRunStatus' is distinct from latest_run;
    insert into tried values ('pages', case when cardinality(expected) > choice.size then 'several pages' when expected = '{}' then 'none' else 'one page' end);
  end loop;
end;
$$;
-- Fix: f2c3e9db (#232)
select is_empty($$select * from violation where rule = 'pages'$$,
  'following the cursor to the end lists every session that matches the scope, stage and search exactly once, however many sessions there are');
-- Fix: 04295d99 (#459)
select is_empty($$select * from violation where rule = 'latest run'$$,
  'every session list row carries the status of the session''s newest run, or none without a run');
select cmp_ok((select count(*) from tried where example = 'several pages'), '>', 40::bigint, 'many of the filters span several pages');

select * from finish();
rollback;
