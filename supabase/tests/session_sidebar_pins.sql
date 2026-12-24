-- Sidebar session list and personal pins (migration
-- 20261223221500_session_sidebar_pins): list_sidebar_sessions shows the
-- caller's unarchived production sessions in factories they can access,
-- their own pins first, then cursor-paged recents; set_session_pin is the
-- only writer, idempotent, personal, and refuses sessions the caller cannot
-- open. Pins survive archive and come back on unarchive; cascades on delete.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('5e5b0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;

-- W1 (101): 1 owner, 3 member (no access to the Payments factory). W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'session-pins-' || n || '@example.test' from generate_series(1, 4) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'session-pins-one', 'Session pins one'),
  (pg_temp.id(102), 'session-pins-two', 'Session pins two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true);

set local role service_role;
select lives_ok($$select public.create_factory('5e5b0000-0000-4000-8000-000000000101',
  '5e5b0000-0000-4000-8000-000000000001', 'Payments', 'payments')$$, 'fixture: a second factory');
reset role;
create temp table fixture_factories as
select factory.slug, factory.id, factory.workspace_id from public.factories factory
where factory.workspace_id in (pg_temp.id(101), pg_temp.id(102));
grant select on fixture_factories to authenticated, service_role;
create function pg_temp.factory(ws integer, slug text) returns uuid language sql stable as $$
  select id from fixture_factories where workspace_id = pg_temp.id(ws) and fixture_factories.slug = $2
$$;

select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.factory(101, 'default'), 'Default pipeline'),
  (pg_temp.id(202), pg_temp.id(101), pg_temp.factory(101, 'payments'), 'Payments pipeline'),
  (pg_temp.id(203), pg_temp.id(102), pg_temp.factory(102, 'default'), 'Foreign pipeline');
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve) values
  (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'plan', 'Plan', true),
  (pg_temp.id(212), pg_temp.id(101), pg_temp.id(202), 1, 'plan', 'Plan', true),
  (pg_temp.id(213), pg_temp.id(102), pg_temp.id(203), 1, 'plan', 'Plan', true);

-- W1 default factory: #1..#5 active, #6 archived. Payments: #7. W2: #1.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, archived_at)
select pg_temp.id(300 + n), pg_temp.id(101), pg_temp.factory(101, 'default'), n, 'Session ' || n, 'p',
  pg_temp.id(201), pg_temp.id(211), 'in_progress', case when n = 6 then now() end
from generate_series(1, 6) n;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id)
values
  (pg_temp.id(307), pg_temp.id(101), pg_temp.factory(101, 'payments'), 7, 'Payments seven', 'p',
    pg_temp.id(202), pg_temp.id(212)),
  (pg_temp.id(311), pg_temp.id(102), pg_temp.factory(102, 'default'), 1, 'Foreign one', 'p',
    pg_temp.id(203), pg_temp.id(213));
reset role;
-- A benchmark session in the default factory: never listed, never pinnable.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  execution_purpose)
values (pg_temp.id(309), pg_temp.id(101), pg_temp.factory(101, 'default'), -9, 'Benchmark nine', 'Trial',
  pg_temp.id(201), pg_temp.id(211), 'benchmark');

-- Grants: members read their own pins and call the two functions; nobody writes the table.
select ok(
  has_function_privilege('authenticated', 'public.set_session_pin(uuid,boolean)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.set_session_pin(uuid,boolean)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.list_sidebar_sessions(uuid,integer,timestamp with time zone,uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.list_sidebar_sessions(uuid,integer,timestamp with time zone,uuid)', 'EXECUTE')
  and has_table_privilege('authenticated', 'public.session_pins', 'SELECT')
  and not has_table_privilege('authenticated', 'public.session_pins', 'INSERT')
  and not has_table_privilege('authenticated', 'public.session_pins', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.session_pins', 'DELETE')
  and not has_table_privilege('anon', 'public.session_pins', 'SELECT'),
  'members only read pins; set_session_pin is the only writer');

create function pg_temp.numbers(list jsonb, key text) returns integer[] language sql immutable as $$
  select coalesce(array_agg((item.value->>'number')::integer order by item.position), '{}')
  from jsonb_array_elements(list->key) with ordinality as item(value, position)
$$;

set local role authenticated;
select pg_temp.login(1);

-- The owner sees every factory's unarchived production sessions, not W2's.
select is(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent')::text,
  (select array_agg(s.number order by s.updated_at desc, s.id desc)::text from public.sessions s
    where s.workspace_id = pg_temp.id(101) and s.archived_at is null),
  'owner: recents are every unarchived session by updated_at desc, id desc');
select ok(not (pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent') && array[6, -9]),
  'archived and benchmark sessions are not listed');
select is(public.list_sidebar_sessions(pg_temp.id(101))->'pinned', '[]'::jsonb, 'no pins yet');
select is(public.list_sidebar_sessions(pg_temp.id(102)),
  '{"pinned": [], "recent": [], "hasMore": false}'::jsonb, 'another workspace lists nothing');

-- Pinning: idempotent, moves the session from recents into pinned.
create temp table first_pin as select public.set_session_pin(pg_temp.id(302), true) as answer;
select is((select answer->>'sessionId' from first_pin), pg_temp.id(302)::text, 'pin answers the session id');
select isnt((select answer->>'pinnedAt' from first_pin), null, 'pin answers pinnedAt');
select is(public.set_session_pin(pg_temp.id(302), true)->>'pinnedAt', (select answer->>'pinnedAt' from first_pin),
  'pinning again keeps the first pinnedAt');
select is(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'pinned'), array[2], 'pinned holds #2');
select ok(not (2 = any(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent'))),
  'a pinned session leaves recents');
select is((public.list_sidebar_sessions(pg_temp.id(101))#>>'{pinned,0,title}'), 'Session 2',
  'pinned items carry the title');

-- Paging: 2 per page with no gaps or duplicates.
create temp table pages(page integer, answer jsonb);
insert into pages values (1, public.list_sidebar_sessions(pg_temp.id(101), 2));
insert into pages
select 2, public.list_sidebar_sessions(pg_temp.id(101), 2,
  (answer#>>'{recent,1,updatedAt}')::timestamptz, (answer#>>'{recent,1,id}')::uuid) from pages where page = 1;
insert into pages
select 3, public.list_sidebar_sessions(pg_temp.id(101), 2,
  (answer#>>'{recent,1,updatedAt}')::timestamptz, (answer#>>'{recent,1,id}')::uuid) from pages where page = 2;
select is((select array_agg((answer->>'hasMore')::boolean order by page) from pages), array[true, true, false],
  'hasMore until the last page');
select is((select array_agg(n order by page, position) from pages,
    unnest(pg_temp.numbers(answer, 'recent')) with ordinality as listed(n, position))::text,
  pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101), 100), 'recent')::text,
  'pages join up without gaps or duplicates');
select throws_ok($$select public.list_sidebar_sessions('5e5b0000-0000-4000-8000-000000000101', 2, now(), null)$$,
  '22023', null, 'a cursor needs both parts');

-- Pins are personal: member 3 does not see the owner's pin.
select pg_temp.login(3);
select is(public.list_sidebar_sessions(pg_temp.id(101))->'pinned', '[]'::jsonb, 'member 3 sees no pins of the owner');
select ok(2 = any(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent')),
  'member 3 sees #2 in recents');
select is((select count(*) from public.session_pins), 0::bigint, 'member 3 reads no pin rows');
select ok(not (7 = any(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent'))),
  'member 3 does not see the Payments session');
select throws_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000307', true)$$,
  'P0002', 'Session not found.', 'member 3 cannot pin a session in a factory they cannot access');
select throws_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000309', true)$$,
  'P0002', 'Session not found.', 'a benchmark session cannot be pinned');
select throws_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000999', true)$$,
  'P0002', 'Session not found.', 'a missing session answers the same');
select throws_ok($$insert into public.session_pins(member_id, session_id, workspace_id)
  values ('5e5b0000-0000-4000-8000-000000000003', '5e5b0000-0000-4000-8000-000000000301',
    '5e5b0000-0000-4000-8000-000000000101')$$,
  '42501', null, 'members cannot write the table directly');
select lives_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000301', true)$$,
  'member 3 pins #1');
select is((select array_agg(session_id) from public.session_pins), array[pg_temp.id(301)],
  'member 3 reads their own pin and no one else''s');

select pg_temp.login(4);
select throws_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000301', true)$$,
  'P0002', 'Session not found.', 'another workspace cannot pin the session');

-- Archive hides the pin; unarchive brings it back with its pinnedAt.
select pg_temp.login(1);
reset role;
update public.sessions set archived_at = now() where id = pg_temp.id(302);
set local role authenticated;
select pg_temp.login(1);
select is(public.list_sidebar_sessions(pg_temp.id(101))->'pinned', '[]'::jsonb, 'an archived pin is hidden');
select ok(not (2 = any(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent'))),
  'an archived session is not in recents either');
reset role;
update public.sessions set archived_at = null where id = pg_temp.id(302);
set local role authenticated;
select pg_temp.login(1);
select is(public.list_sidebar_sessions(pg_temp.id(101))#>>'{pinned,0,pinnedAt}', (select answer->>'pinnedAt' from first_pin),
  'unarchive brings the pin back unchanged');

-- Unpin: idempotent, back to recents.
select is(public.set_session_pin(pg_temp.id(302), false)->'pinnedAt', 'null'::jsonb, 'unpin answers pinnedAt null');
select is(public.set_session_pin(pg_temp.id(302), false)->'pinnedAt', 'null'::jsonb, 'unpinning again is a no-op');
select ok(2 = any(pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101)), 'recent')), 'unpinned #2 is back in recents');
select throws_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000301', null)$$,
  '22023', null, 'pinned must be true or false');
select lives_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000303', true)$$, 'owner pins #3');

-- Pin cap: 50 live pins per member; archived pins do not count; the list shows every pin.
reset role;
select pg_temp.as_service();
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id)
select pg_temp.id(1000 + n), pg_temp.id(101), pg_temp.factory(101, 'default'), 100 + n, 'Cap ' || n, 'p',
  pg_temp.id(201), pg_temp.id(211)
from generate_series(1, 50) n;
reset role;
set local role authenticated;
select pg_temp.login(1);
select lives_ok($$select public.set_session_pin(('5e5b0000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid, true)
  from generate_series(1, 49) n$$, 'owner pins 49 more, 50 in all');
select throws_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000001050', true)$$,
  'PT409', 'You can pin up to 50 sessions. Unpin one first.', 'a 51st live pin is refused');
select lives_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000303', true)$$,
  'pinning an already pinned session at the cap is a no-op');
select lives_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000303', false)$$,
  'unpinning at the cap works');
select lives_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000000303', true)$$,
  'after an unpin there is room again');
reset role;
update public.sessions set archived_at = now() where id = pg_temp.id(1001);
set local role authenticated;
select pg_temp.login(1);
select lives_ok($$select public.set_session_pin('5e5b0000-0000-4000-8000-000000001050', true)$$,
  'an archived pin does not count toward the cap');
reset role;
update public.sessions set archived_at = null where id = pg_temp.id(1001);
set local role authenticated;
select pg_temp.login(1);
select is(jsonb_array_length(public.list_sidebar_sessions(pg_temp.id(101))->'pinned'), 51,
  'an unarchive past the cap still lists every pin');
select ok(not (pg_temp.numbers(public.list_sidebar_sessions(pg_temp.id(101), 100), 'recent')
    && (select array_agg(100 + n) from generate_series(1, 50) n)),
  'no pinned session is in recents');

-- Cascades: deleting the session, the member or the workspace deletes the pins.
reset role;
select is((select count(*) from public.session_pins where session_id = pg_temp.id(301)), 1::bigint,
  'fixture: member 3 pinned #1');
select is(
  (select string_agg(attribute.attname::text || ':' || con.confdeltype::text, ',' order by attribute.attname)
    from pg_constraint con
    join pg_attribute attribute on attribute.attrelid = con.conrelid and attribute.attnum = con.conkey[1]
    where con.conrelid = 'public.session_pins'::regclass and con.contype = 'f'),
  'member_id:c,session_id:c,workspace_id:c',
  'every pin reference cascades on delete');

select * from finish();
rollback;
