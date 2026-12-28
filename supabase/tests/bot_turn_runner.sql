-- Bot turn runner RPCs (migration 20261220203600_bot_turn_runner,
-- docs/architecture/bots.md): the lease fence, owner-scoped session reads that
-- match the owner's RLS visibility, revoked authority, and the workspace
-- OpenRouter key resolution.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0710000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
\ir fixtures/bot_login.psql

-- Users 1-5. W1 (101): 1 owner, 2 admin, 3 member, 5 member (deactivated
-- later). W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-runner-' || n || '@example.test' from generate_series(1, 5) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-runner-one', 'Bot runner one'),
  (pg_temp.id(102), 'bot-runner-two', 'Bot runner two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One'),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'admin', true, null),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true, 'Member Three'),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true, null),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, null);

-- W1 gets a second factory. Its creator (user 1) manages it; members 3 and 5
-- hold grants only on the default factory.
set local role service_role;
select lives_ok($$select public.create_factory('b0710000-0000-4000-8000-000000000101',
  'b0710000-0000-4000-8000-000000000001', 'Payments', 'payments')$$, 'fixture: a second factory');
reset role;

create temp table fixture_factories as
select factory.slug, factory.id, factory.workspace_id from public.factories factory
where factory.workspace_id in (pg_temp.id(101), pg_temp.id(102));
grant select on fixture_factories to authenticated, service_role;
create function pg_temp.factory(ws integer, slug text) returns uuid language sql stable as $$
  select id from fixture_factories where workspace_id = pg_temp.id(ws) and fixture_factories.slug = $2
$$;

-- Fixture rows are written as the database owner with service-role claims.
select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.factory(101, 'default'), 'Default pipeline'),
  (pg_temp.id(202), pg_temp.id(101), pg_temp.factory(101, 'payments'), 'Payments pipeline'),
  (pg_temp.id(203), pg_temp.id(102), pg_temp.factory(102, 'default'), 'Foreign pipeline');
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name) values
  (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'plan', 'Plan'),
  (pg_temp.id(212), pg_temp.id(101), pg_temp.id(202), 1, 'plan', 'Plan'),
  (pg_temp.id(213), pg_temp.id(102), pg_temp.id(203), 1, 'plan', 'Plan');

-- Sessions: W1 #1 default (failed run, PR), #2 payments, #3 default archived,
-- #4 default approved, #5-#7 default filler; W2 #1.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, archived_at, updated_at) values
  (pg_temp.id(301), pg_temp.id(101), pg_temp.factory(101, 'default'), 1, 'Alpha login fix', 'Fix the alpha login flow',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null, '2026-12-01 00:00Z'),
  (pg_temp.id(302), pg_temp.id(101), pg_temp.factory(101, 'payments'), 2, 'Payments alpha secret', 'Rotate keys',
    pg_temp.id(202), pg_temp.id(212), 'in_progress', null, '2026-12-02 00:00Z'),
  (pg_temp.id(303), pg_temp.id(101), pg_temp.factory(101, 'default'), 3, 'Archived beta', 'Old work',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', now(), '2026-12-03 00:00Z'),
  (pg_temp.id(304), pg_temp.id(101), pg_temp.factory(101, 'default'), 4, 'Approved gamma', 'Done work',
    pg_temp.id(201), pg_temp.id(211), 'approved', null, '2026-12-04 00:00Z'),
  (pg_temp.id(305), pg_temp.id(101), pg_temp.factory(101, 'default'), 5, 'Filler five', 'x',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null, '2026-11-05 00:00Z'),
  (pg_temp.id(306), pg_temp.id(101), pg_temp.factory(101, 'default'), 6, 'Filler six', 'x',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null, '2026-11-06 00:00Z'),
  (pg_temp.id(307), pg_temp.id(101), pg_temp.factory(101, 'default'), 7, 'Filler seven', 'x',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null, '2026-11-07 00:00Z'),
  (pg_temp.id(311), pg_temp.id(102), pg_temp.factory(102, 'default'), 1, 'Foreign alpha', 'Fix the alpha login flow',
    pg_temp.id(203), pg_temp.id(213), 'in_progress', null, '2026-12-05 00:00Z');
insert into public.agent_runs(workspace_id, session_id, run_type, model_provider, model_name, status, stage_slug, created_at)
values
  (pg_temp.id(101), pg_temp.id(301), 'stage', 'codex', 'fixture', 'success', 'plan', '2026-12-01 00:00Z'),
  (pg_temp.id(101), pg_temp.id(301), 'stage', 'codex', 'fixture', 'error', 'plan', '2026-12-01 01:00Z');
insert into public.session_pull_requests(workspace_id, session_id, branch_name, pull_request_number,
  pull_request_url, pull_request_state, is_draft)
values (pg_temp.id(101), pg_temp.id(301), 'wallie/alpha', 17, 'https://github.com/acme/app/pull/17', 'open', false);
-- Restore the fixture update time that the run and PR triggers touched.
set local session_replication_role = replica;
update public.sessions set updated_at = '2026-12-01 00:00Z' where id = pg_temp.id(301);
set local session_replication_role = origin;

-- Secrets: W1 has a different secret; W2 has its OpenRouter key.
insert into public.workspace_secrets(workspace_id, key, encrypted_value) values
  (pg_temp.id(101), 'OPENROUTER_API_KEY_BACKUP', 'cipher-w1-other'),
  (pg_temp.id(102), 'OPENROUTER_API_KEY', 'cipher-w2-openrouter');

-- Each member provisions a bot and posts; claims are kept here.
create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role;
create function pg_temp.post_and_claim(n integer, ws integer, label text) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  perform public.post_bot_message((public.ensure_my_bot(pg_temp.id(ws))).id, 'Hello', gen_random_uuid());
  reset role;
  perform pg_temp.as_service();
  set local role service_role;
  insert into claims select label, * from public.claim_bot_turn();
  reset role;
end;
$$;
select pg_temp.post_and_claim(3, 101, 'member');
select pg_temp.post_and_claim(1, 101, 'owner');
select pg_temp.post_and_claim(4, 102, 'foreign');
select pg_temp.post_and_claim(5, 101, 'revoked');
select pg_temp.post_and_claim(2, 101, 'archived');
select is((select array_agg(label order by label) from claims c
    join public.bots bot on bot.id = c.bot_id and bot.owner_member_id = c.owner_member_id
    where c.turn_id is not null),
  array['archived', 'foreign', 'member', 'owner', 'revoked'], 'fixture: each bot has a claimed turn');

create function pg_temp.list(label text, status text default null, search text default null,
  factory_slug text default null, include_archived boolean default false, page_limit integer default 10)
returns jsonb language sql as $$
  select public.list_bot_owner_sessions(c.turn_id, c.attempt_id, c.lease_id, status, search, factory_slug,
    include_archived, page_limit)
  from claims c where c.label = $1
$$;
create function pg_temp.numbers(page jsonb) returns integer[] language sql immutable as $$
  select coalesce(array_agg((item.value->>'number')::integer order by item.ordinality), '{}')
  from jsonb_array_elements(page->'sessions') with ordinality item(value, ordinality)
$$;
create function pg_temp.get(label text, session_number integer default null, session_id uuid default null)
returns jsonb language sql as $$
  select public.get_bot_owner_session(c.turn_id, c.attempt_id, c.lease_id, session_number, session_id)
  from claims c where c.label = $1
$$;

-- ===========================================================================
-- Catalog
-- ===========================================================================
select ok(bool_and(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')),
  'the bot turn runner RPCs are executable only by the service role')
from unnest(array[
  'public.begin_bot_turn(uuid,uuid,uuid)',
  'public.list_bot_owner_sessions(uuid,uuid,uuid,text,text,text,boolean,integer)',
  'public.get_bot_owner_session(uuid,uuid,uuid,integer,uuid)'
]::regprocedure[]) signature;
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the runner''s internal helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.member_can_access_factory(uuid,uuid,uuid)',
  'internal.bot_turn_owner(uuid,uuid,uuid)',
  'internal.bot_session_display_status(public.pipeline_phase_status,public.agent_run_status)'
]::regprocedure[]) signature;

-- ===========================================================================
-- member_can_access_factory matches can_access_factory for every fixture user
-- ===========================================================================
create temp table rls_access(user_n integer, factory_id uuid, allowed boolean);
grant all on rls_access to authenticated;
create function pg_temp.record_rls_access(n integer) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  insert into rls_access select n, f.id, internal.can_access_factory(f.workspace_id, f.id) from fixture_factories f;
  reset role;
end;
$$;
select pg_temp.record_rls_access(n) from generate_series(1, 5) n;
select is_empty($$
  select access.user_n, access.factory_id from rls_access access
  join fixture_factories f on f.id = access.factory_id
  join public.workspace_members member on member.user_id = pg_temp.id(access.user_n)
  where access.allowed is distinct from internal.member_can_access_factory(f.workspace_id, f.id, member.id)
$$, 'member_can_access_factory agrees with can_access_factory for every fixture member and factory');
select ok((select count(*) from rls_access where allowed) between 5 and 8
  and not (select allowed from rls_access where user_n = 3 and factory_id = pg_temp.factory(101, 'payments')),
  'the comparison covers granted and refused factories');
select ok(not internal.member_can_access_factory(pg_temp.id(101), pg_temp.factory(101, 'default'), pg_temp.id(4)),
  'a member of another workspace has no access');

-- ===========================================================================
-- begin_bot_turn
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
create temp table begun as
select label, public.begin_bot_turn(turn_id, attempt_id, lease_id) as context from claims;
reset role;
select ok((select context->>'bot_name' = 'Wallie' and context->>'owner_name' = 'Member Three'
    and context->>'owner_role' = 'member' and context->>'workspace_slug' = 'bot-runner-one'
    and context->>'instructions_md' = '' and (context->>'deadline_at')::timestamptz > now()
    from begun where label = 'member'),
  'begin_bot_turn returns the bot''s context');
select is((select context->'encrypted_openrouter_api_key' from begun where label = 'member'), 'null'::jsonb,
  'a workspace without an OPENROUTER_API_KEY secret has no key; other secret names are ignored');
select is((select context->>'encrypted_openrouter_api_key' from begun where label = 'foreign'), 'cipher-w2-openrouter',
  'the workspace''s own OPENROUTER_API_KEY secret is returned still encrypted');
select is((select array_agg(item->>'slug' order by item->>'slug') from begun, jsonb_array_elements(context->'factories') item
    where label = 'member'), array['default'],
  'the factory list holds only factories the owner can access');
select is((select array_agg(item->>'slug' order by item->>'slug') from begun, jsonb_array_elements(context->'factories') item
    where label = 'owner'), array['default', 'payments'],
  'a workspace owner sees every factory');
select pg_temp.as_service();
set local role service_role;
select is(public.begin_bot_turn(turn_id, attempt_id, gen_random_uuid()), null,
  'begin_bot_turn returns null for a stale lease') from claims where label = 'member';
select is(public.begin_bot_turn(turn_id, gen_random_uuid(), lease_id), null,
  'begin_bot_turn returns null for another attempt') from claims where label = 'member';
reset role;
insert into public.workspace_secrets(workspace_id, key, encrypted_value)
values (pg_temp.id(101), 'OPENROUTER_API_KEY', 'cipher-w1-openrouter');
select pg_temp.as_service();
set local role service_role;
select is(public.begin_bot_turn(turn_id, attempt_id, lease_id)->>'encrypted_openrouter_api_key', 'cipher-w1-openrouter',
  'a key added later is returned on the next begin') from claims where label = 'member';
reset role;

-- ===========================================================================
-- Owner-scoped reads
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select is(pg_temp.numbers(pg_temp.list('member')), array[4, 1, 7, 6, 5],
  'a member lists active sessions in their factories, newest first; archived, payments and W2 sessions are hidden');
select is(pg_temp.numbers(pg_temp.list('owner')), array[4, 2, 1, 7, 6, 5],
  'the workspace owner also lists the payments factory');
select is(pg_temp.numbers(pg_temp.list('foreign')), array[1], 'another workspace lists only its own sessions');
select is((pg_temp.list('foreign')->'sessions'->0->>'id')::uuid, pg_temp.id(311), 'W2 sees its own #1');
select is(pg_temp.numbers(pg_temp.list('member', include_archived => true)), array[4, 3, 1, 7, 6, 5],
  'archived sessions are listed on request');
select is(pg_temp.numbers(pg_temp.list('member', search => 'alpha')), array[1],
  'search matches visible sessions only');
select is(pg_temp.numbers(pg_temp.list('owner', search => 'alpha')), array[2, 1],
  'the owner''s search includes payments');
select is(pg_temp.numbers(pg_temp.list('member', search => '#6')), array[6], 'a #number search finds the session');
select is(pg_temp.numbers(pg_temp.list('member', search => '#2')), '{}'::integer[],
  'a #number search cannot reach a session in an inaccessible factory');
select is(pg_temp.numbers(pg_temp.list('member', status => 'failed')), array[1],
  'the failed filter uses the latest run');
select is(pg_temp.numbers(pg_temp.list('member', status => 'approved')), array[4], 'the approved filter');
select is(pg_temp.numbers(pg_temp.list('member', factory_slug => 'payments')), '{}'::integer[],
  'filtering by an inaccessible factory returns nothing');
select is(pg_temp.numbers(pg_temp.list('owner', factory_slug => 'payments')), array[2], 'filtering by factory');
select ok((select pg_temp.numbers(page) = array[4, 1] and (page->>'has_more')::boolean
    from (select pg_temp.list('member', page_limit => 2) as page) p),
  'the limit bounds the page and has_more reports further matches');
select ok(not (pg_temp.list('member')->>'has_more')::boolean, 'a complete page has no more');
select is(jsonb_array_length(pg_temp.list('owner', page_limit => 500)->'sessions'), 6, 'the limit is capped');
select ok((select item->>'status' = 'failed' and item->>'phase_status' = 'in_progress'
    and item->>'latest_run_status' = 'error' and item->>'path' = '/w/bot-runner-one/sessions/1'
    and item->'stage'->>'slug' = 'plan' and item->'factory'->>'slug' = 'default'
    and item->'pull_request'->>'url' = 'https://github.com/acme/app/pull/17'
    from jsonb_array_elements(pg_temp.list('member')->'sessions') item where item->>'number' = '1'),
  'a listed session carries status, stage, factory, path and its pull request');
select throws_ok($$select pg_temp.list('member', status => 'bogus')$$, '22023', null,
  'an unknown status filter is refused');

select ok((select session->>'title' = 'Alpha login fix' and session->>'status' = 'failed'
    and session->'latest_run'->>'status' = 'error' and session->'review'->>'awaiting_review' = 'false'
    and jsonb_array_length(session->'pull_requests') = 1 and session->>'prompt_excerpt' = 'Fix the alpha login flow'
    from (select pg_temp.get('member', 1) as session) s),
  'get_bot_owner_session returns a visible session by number');
select is(pg_temp.get('member', session_id => pg_temp.id(301))->>'number', '1', 'and by id');
select is(pg_temp.get('member', 2), null, 'a session in a factory the owner cannot access is invisible');
select is(pg_temp.get('member', session_id => pg_temp.id(302)), null, 'also by id');
select is(pg_temp.get('owner', 2)->>'title', 'Payments alpha secret', 'the workspace owner can read it');
select is(pg_temp.get('member', session_id => pg_temp.id(311)), null, 'another workspace''s session is invisible');
select is(pg_temp.get('member', 99), null, 'a missing session is null');
select is(pg_temp.get('member', 3)->>'number', '3', 'an archived session can still be read');
select throws_ok($$select pg_temp.get('member')$$, '22023', null, 'a session must be named');
select throws_ok($$select pg_temp.get('member', 1, 'b0710000-0000-4000-8000-000000000301')$$, '22023', null,
  'a session is named once');
reset role;

-- The runner tells a stopped run from a reviewer's rejection by the latest run.
update public.sessions set phase_status = 'rejected' where id in (pg_temp.id(305), pg_temp.id(306));
insert into public.agent_runs(workspace_id, session_id, run_type, model_provider, model_name, status, stage_slug)
values (pg_temp.id(101), pg_temp.id(305), 'stage', 'codex', 'fixture', 'canceled', 'plan');
select pg_temp.as_service();
set local role service_role;
select is((select jsonb_object_agg(item->>'number', item->'latest_run_status')
    from jsonb_array_elements(pg_temp.list('member', status => 'rejected')->'sessions') item
    where item->>'phase_status' = 'rejected'),
  '{"5": "canceled", "6": null}'::jsonb, 'the rejected filter lists stopped sessions with their latest run status');
select ok((select session->>'phase_status' = 'rejected' and session->'latest_run'->>'status' = 'canceled'
    from (select pg_temp.get('member', 5) as session) s),
  'a stopped session read alone carries its latest run status');
reset role;

-- ===========================================================================
-- Lease fencing
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.list_bot_owner_sessions(%L, %L, %L)$$, turn_id, attempt_id, gen_random_uuid()),
  'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot list') from claims where label = 'member';
select throws_ok(format($$select public.get_bot_owner_session(%L, %L, %L, 1)$$, turn_id, gen_random_uuid(), lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'another attempt cannot read') from claims where label = 'member';
select throws_ok(format($$select public.list_bot_owner_sessions(%L, %L, %L)$$, gen_random_uuid(), attempt_id, lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'another turn id cannot read') from claims where label = 'member';
select ok(public.finish_bot_turn(turn_id, attempt_id, lease_id, 'succeeded'), 'fixture: the owner''s turn finishes')
from claims where label = 'owner';
select throws_ok(format($$select public.list_bot_owner_sessions(%L, %L, %L)$$, turn_id, attempt_id, lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'a finished turn cannot read') from claims where label = 'owner';
select is(public.begin_bot_turn(turn_id, attempt_id, lease_id), null, 'nor begin') from claims where label = 'owner';
reset role;
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second',
  deadline_at = clock_timestamp() + interval '1 minute'
where id = (select turn_id from claims where label = 'foreign');
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.get_bot_owner_session(%L, %L, %L, 1)$$, turn_id, attempt_id, lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'an expired lease cannot read') from claims where label = 'foreign';
reset role;

-- ===========================================================================
-- Revoked authority
-- ===========================================================================
update public.workspace_members set is_active = false where id = pg_temp.id(5);
update public.bots set status = 'archived' where id = (select bot_id from claims where label = 'archived');
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.list_bot_owner_sessions(%L, %L, %L)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'an inactive owner''s bot cannot read')
from claims where label = 'revoked';
select throws_ok(format($$select public.get_bot_owner_session(%L, %L, %L, 1)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'an archived bot cannot read')
from claims where label = 'archived';
select is(public.begin_bot_turn(turn_id, attempt_id, lease_id), null, 'begin refuses a revoked owner')
from claims where label = 'revoked';
reset role;
select ok((select status = 'canceled' and error_code = 'authorization_revoked' from public.bot_turns
    where id = (select turn_id from claims where label = 'revoked')),
  'begin cancels the revoked turn');
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(101);
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.list_bot_owner_sessions(%L, %L, %L)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'a deleting workspace cannot be read')
from claims where label = 'member';
reset role;

select * from finish();
rollback;
