-- A repository validation is stored as a session so that a worker can run it. Nobody requested, reviews or
-- approves it, so analytics, the Sessions page, the board, the sidebar, the bot's session list and the factory
-- API's list leave it out.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 65350000
\set op653_test_validation_seconds 600
\ir fixtures/factory_workflow_repository_delivery.psql

create temp table validation as
select marker.session_id, owner."sessionId" as root_session_id, owner.workspace_id, owner.factory_id
from multi_owner owner
join internal.factory_workflow_repository_validation_jobs marker on marker.root_session_id = owner."sessionId";
grant select on validation, multi_owner to authenticated, service_role;
select is((select count(*) from validation), 1::bigint, 'fixture: the workflow admitted one repository validation');

-- Delivery analytics ----------------------------------------------------------

update internal.factory_outcome_capture_coverage set live_from = clock_timestamp() - interval '30 days'
where source in ('lifecycle', 'pull_requests', 'deployments');
create function pg_temp.drain_flow() returns void language plpgsql as $$
begin
  for attempt in 1..40 loop
    if not (public.process_factory_flow_projection(50)->>'hasMore')::boolean then return; end if;
  end loop;
  raise exception 'Could not drain the flow projection queue.';
end;
$$;
create function pg_temp.delivery_samples() returns table(session_id uuid, merge_status text) language sql as $$
  select sample.session_id, sample.merge_status from validation
  cross join lateral internal.factory_flow_delivery_samples(validation.workspace_id, validation.factory_id,
    now() - interval '1 day', now() + interval '1 day', null) sample
$$;
create function pg_temp.flow_summary() returns jsonb language sql as $$
  select internal.get_factory_flow_summary(workspace_id, factory_id, now() - interval '1 day', now() + interval '1 day')
  from validation
$$;
select ok(exists (select 1 from internal.factory_flow_projection_dirty_sessions dirty join validation using (session_id)),
  'the validation session still records its lifecycle facts');
select pg_temp.drain_flow();
select set_eq($$select session_id from pg_temp.delivery_samples()$$,
  $$select session.id from public.sessions session join validation using (workspace_id, factory_id)
    where session.id <> validation.session_id$$,
  'every session except the repository validation is a delivery request');
select is((select merge_status from pg_temp.delivery_samples() join validation on validation.root_session_id = delivery_samples.session_id),
  'censored', 'the request that started the workflow still waits for its merge');
select is((pg_temp.flow_summary()#>>'{merge,total}')::bigint,
  (select count(*) - 1 from public.sessions session join validation using (workspace_id, factory_id)),
  'the request-to-merge total does not count the validation');
select is((pg_temp.flow_summary()#>>'{deployment,total}')::bigint,
  (select count(*) - 1 from public.sessions session join validation using (workspace_id, factory_id)),
  'the request-to-deployment total does not count the validation');

-- Validations projected before this rule leave at their next rebuild.
insert into internal.factory_flow_projection_sessions
  (session_id, workspace_id, factory_id, requested_at, request_observation_id, source_snapshot_at, open_phases)
select validation.session_id, validation.workspace_id, validation.factory_id, fact.occurred_at, fact.id, now(), '{}'
from validation join internal.factory_outcome_observations fact
  on fact.session_id = validation.session_id and fact.event_type = 'session.created'
on conflict do nothing;
insert into internal.factory_flow_projection_segments
  (session_id, workspace_id, factory_id, phase, started_at, ended_at, observation_ids)
select session_id, workspace_id, factory_id, 'active', requested_at, requested_at + interval '1 minute',
  array[request_observation_id]
from internal.factory_flow_projection_sessions projected join validation using (session_id, workspace_id, factory_id)
on conflict do nothing;
select ok(exists (select 1 from pg_temp.delivery_samples() join validation using (session_id)),
  'fixture: the validation was projected as a request');
insert into internal.factory_flow_projection_dirty_sessions (session_id, workspace_id, factory_id, queued_at)
select session_id, workspace_id, factory_id, now() from validation;
select pg_temp.drain_flow();
select ok(not exists (select 1 from internal.factory_flow_projection_sessions projected join validation using (session_id))
    and not exists (select 1 from internal.factory_flow_projection_segments segment join validation using (session_id)),
  'a rebuild removes a validation that was projected as a request');

-- Session lists ---------------------------------------------------------------

-- The most recently updated session of the workspace, where the lists would show it first.
select is((select count(*) from public.sessions session join validation on validation.session_id = session.id
  where session.archived_at is null), 1::bigint, 'fixture: the validation is running and not archived');

create temp table bot_turn as
select null::uuid as turn_id, null::uuid as attempt_id, null::uuid as lease_id where false;
select set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claim.sub', pg_temp.op651_id(1)::text, true);
set local role authenticated;
create temp table sidebar as
select public.list_sidebar_sessions(workspace_id, 100) as page, public.list_sidebar_sessions(workspace_id, 1) as first_page
from validation;
select ok((select count(*) = 1 from public.sessions session join validation on validation.session_id = session.id),
  'a member can still open the validation session from its workflow');
select public.post_bot_message((public.ensure_my_bot(workspace_id)).id, 'Hello', gen_random_uuid()) is not null as posted
from validation;
reset role;
select set_eq($$select (item->>'id')::uuid from sidebar cross join lateral jsonb_array_elements(page->'recent') item$$,
  $$select session.id from public.sessions session join validation using (workspace_id)
    where session.archived_at is null and session.id <> validation.session_id$$,
  'the sidebar lists every unarchived session except the validation');
select is((select jsonb_array_length(first_page->'recent') from sidebar), 1, 'a sidebar page is filled without the validation');

-- The Sessions page and the board, as a member reads them.
create function pg_temp.as_member(p_query text) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.op651_id(1)::text, true);
  set local role authenticated;
  execute p_query into result;
  reset role;
  return result;
end;
$$;
create function pg_temp.list_page(p_search text default null, p_limit integer default 100, p_after public.sessions default null)
returns jsonb language sql as $$
  select pg_temp.as_member(format('select public.get_session_list_page(%L, search_query => %L, page_limit => %s,
      cursor_updated_at => %L, cursor_id => %L, cursor_number => %L, target_factory_id => %L)',
    workspace.slug, p_search, p_limit, p_after.updated_at, p_after.id, p_after.number, validation.factory_id))
  from validation join public.workspaces workspace on workspace.id = validation.workspace_id
$$;
create function pg_temp.list_ids(p_page jsonb) returns setof uuid language sql as $$
  select (item->>'id')::uuid from jsonb_array_elements(p_page->'sessions') item
$$;
create function pg_temp.walk_list(p_limit integer) returns setof uuid language plpgsql as $$
declare page jsonb; after public.sessions;
begin
  for attempt in 1..20 loop
    page := pg_temp.list_page(null, p_limit, after);
    return query select pg_temp.list_ids(page);
    if not (page->>'hasMore')::boolean then return; end if;
    select session.* into after from public.sessions session where session.id = (page#>>'{sessions,-1,id}')::uuid;
  end loop;
  raise exception 'The session list never ended.';
end;
$$;
create temp table requests as
select session.id, session.number, session.archived_at, session.updated_at
from public.sessions session join validation using (workspace_id, factory_id) where session.id <> validation.session_id;
select set_eq($$select pg_temp.list_ids(pg_temp.list_page())$$, $$select id from requests$$,
  'the Sessions page lists every session of the factory except the validation');
select results_eq($$select pg_temp.walk_list(1)$$, $$select id from requests order by updated_at desc, id desc$$,
  'one session per page reaches every session except the validation, once');
select is(pg_temp.list_page()->'scopeFacets', (select jsonb_build_object('all', count(*),
    'active', count(*) filter (where archived_at is null), 'archived', count(*) filter (where archived_at is not null)) from requests),
  'the Sessions page totals do not count the validation');
select is((select sum((stage->>'count')::integer) from jsonb_array_elements(pg_temp.list_page()->'stageFacets') stage),
  (select count(*) from requests), 'the stage counts do not count the validation');
select is((select jsonb_build_array(page->'sessions', page#>'{scopeFacets,all}')
    from pg_temp.list_page('Workflow repository validation') page), '[[], 0]'::jsonb,
  'a search on the Sessions page does not find the validation');
select ok(not exists (select 1 from validation join public.sessions session on session.id = validation.session_id
    cross join lateral pg_temp.list_ids(pg_temp.list_page('#' || session.number)) found where found = session.id),
  'nor does a search for its number');

create function pg_temp.board(p_search text default null) returns table(pipeline_id uuid, id uuid, cards jsonb, total integer, active integer)
language sql as $$
  select (lane#>>'{pipeline,id}')::uuid, (lane->>'id')::uuid, lane->'cards', (lane->>'totalCount')::integer, (lane->>'activeCount')::integer
  from validation cross join lateral jsonb_array_elements(pg_temp.as_member(format(
    'select public.get_filtered_pipeline_dashboard_page(%L, target_factory_id => %L, search_query => %L)',
    workspace_id, factory_id, p_search))->'lanes') lane
$$;
select set_eq($$select (card->>'id')::uuid from pg_temp.board() lane cross join lateral jsonb_array_elements(lane.cards) card$$,
  $$select id from requests where archived_at is null$$, 'the board shows every unarchived session of the factory except the validation');
select results_eq($$select sum(total), sum(active) from pg_temp.board()$$,
  $$select count(*), count(*) from requests where archived_at is null$$, 'the lane totals do not count the validation');
select is((select sum(total) from pg_temp.board('Workflow repository validation')), 0::bigint,
  'a board search does not find the validation');

-- A pipeline that is not the factory's own shows while a session is in it. A validation does not count as one.
insert into public.pipelines (id, workspace_id, factory_id, name, is_default)
select '65350000-0000-4000-8000-00000000fff0', workspace_id, factory_id, 'Older pipeline', false from validation;
insert into public.pipeline_stages (id, workspace_id, pipeline_id, slug, name, position, prompt_template_md)
select '65350000-0000-4000-8000-00000000fff1', workspace_id, '65350000-0000-4000-8000-00000000fff0', 'older', 'Older', 1, 'Older'
from validation;
create temp table home as
select session.id, session.pipeline_id, session.current_stage_id from public.sessions session join validation using (workspace_id);
create function pg_temp.move(p_session uuid, p_pipeline uuid, p_stage uuid) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.sessions set pipeline_id = p_pipeline, current_stage_id = p_stage where id = p_session;
  set local session_replication_role = origin;
end;
$$;
select pg_temp.move(session_id, '65350000-0000-4000-8000-00000000fff0', '65350000-0000-4000-8000-00000000fff1') from validation;
select is_empty($$select id from pg_temp.board() where pipeline_id = '65350000-0000-4000-8000-00000000fff0'$$,
  'a validation alone does not bring its pipeline onto the board');
select pg_temp.move(root_session_id, '65350000-0000-4000-8000-00000000fff0', '65350000-0000-4000-8000-00000000fff1') from validation;
select results_eq($$select total, active from pg_temp.board() where pipeline_id = '65350000-0000-4000-8000-00000000fff0'$$,
  $$values (1, 1)$$, 'a requested session does');
select pg_temp.move(id, pipeline_id, current_stage_id) from home;

select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claim.sub', '', true);
insert into bot_turn select turn_id, attempt_id, lease_id from public.claim_bot_turn();
create function pg_temp.bot_sessions(p_search text) returns setof uuid language sql as $$
  select (item->>'id')::uuid from bot_turn
  cross join lateral jsonb_array_elements(public.list_bot_owner_sessions(turn_id, attempt_id, lease_id,
    p_search => p_search, p_include_archived => true, p_limit => 25)->'sessions') item
$$;
select set_eq($$select pg_temp.bot_sessions(null)$$,
  $$select session.id from public.sessions session join validation using (workspace_id)
    where session.id <> validation.session_id$$,
  'the bot lists every session except the validation');
select is_empty($$select pg_temp.bot_sessions('Workflow repository validation')$$,
  'a bot search does not find the validation');

create function pg_temp.api_read(p_operation public.factory_session_read_operation, p_session uuid default null)
returns jsonb language sql as $$
  select internal.project_factory_session_read(session.workspace_id, session.factory_id, session.github_repository_id,
    p_operation, p_session, null, null, 25, null, null, null, null, null)
  from validation join public.sessions session on session.id = validation.session_id
$$;
select is(pg_temp.api_read('sessions')->>'status', 'ok', 'fixture: the factory API can list the repository''s sessions');
select set_eq($$select (item->>'id')::uuid from jsonb_array_elements(pg_temp.api_read('sessions')#>'{data,items}') item$$,
  $$select reader.id from internal.factory_session_read_owners reader join validation using (workspace_id, factory_id)
    join public.sessions checked on checked.id = validation.session_id
    where reader.github_repository_id = checked.github_repository_id and reader.id <> checked.id$$,
  'the factory API lists every session of the repository except the validation');
select is((select pg_temp.api_read('session', session_id)#>>'{data,id}' from validation), (select session_id::text from validation),
  'the factory API can still read the validation session by its id');

select is(internal.repository_validation_session_ids(gen_random_uuid()), '{}'::uuid[],
  'a workspace without validations has none to leave out');
select is((select internal.repository_validation_session_ids(workspace_id) from validation),
  (select array[session_id] from validation), 'a workspace names exactly its validation sessions');

insert into auth.users(id, email) values ('65350000-0000-4000-8000-00000000fffe', 'validation-stranger@example.test');
create function pg_temp.validations_seen_by(p_user uuid) returns uuid[] language plpgsql as $$
declare seen uuid[];
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
  select internal.repository_validation_session_ids(workspace_id) into seen from validation;
  reset role;
  return seen;
end;
$$;
select is(pg_temp.validations_seen_by(pg_temp.op651_id(1)), (select array[session_id] from validation),
  'a member can name the validation sessions of the workspace');
select is(pg_temp.validations_seen_by('65350000-0000-4000-8000-00000000fffe'), '{}'::uuid[],
  'someone outside the workspace cannot');

select * from finish();
rollback;
