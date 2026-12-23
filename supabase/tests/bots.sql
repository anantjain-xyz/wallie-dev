-- Persistent bots (migration 20261220203500_bots, docs/architecture/bots.md):
-- owner-only reads, RPC-only writes, idempotent provisioning and posting, the
-- leased turn queue with its fences and recovery, and the append-only log.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0700000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- Signs in as fixture user n. Run `set local role authenticated` after it.
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;
-- Default bot ids by owner, filled once every fixture member has a bot, so
-- every role can name a bot it cannot read.
create temp table bot_ids(member_id uuid primary key, bot_id uuid not null);
grant select on bot_ids to authenticated, service_role;
create function pg_temp.bot_of(member_n integer) returns uuid language sql stable as $$
  select bot_id from bot_ids where member_id = pg_temp.id(member_n)
$$;

-- Users 1-7. W1 (101): 1 owner, 2 admin, 3 member, 5 member (deactivated
-- later). W2 (102): 4 owner. W3 (103): 7 owner. User 6 has no membership.
insert into auth.users(id, email)
select pg_temp.id(n), 'bots-' || n || '@example.test' from generate_series(1, 7) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bots-one', 'Bots one'),
  (pg_temp.id(102), 'bots-two', 'Bots two'),
  (pg_temp.id(103), 'bots-three', 'Bots three');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'admin', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true),
  (pg_temp.id(7), pg_temp.id(103), pg_temp.id(7), 'human', 'owner', true);

-- Worker claims, kept for later fences.
create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role;
create temp table appended(label text primary key, message public.bot_messages);
grant all on appended to service_role;

-- ===========================================================================
-- Catalog: RLS, grants, realtime
-- ===========================================================================
select ok(bool_and(relrowsecurity), 'bots, bot_turns and bot_messages enable row level security')
from pg_class where oid in ('public.bots'::regclass, 'public.bot_turns'::regclass, 'public.bot_messages'::regclass);
select ok(not bool_or(has_table_privilege(role, tbl, privilege)),
  'no browser or service role can insert, update, delete or truncate bot tables directly')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['public.bots', 'public.bot_turns', 'public.bot_messages']) tbl
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(not has_table_privilege('anon', 'public.bots', 'SELECT')
  and not has_table_privilege('anon', 'public.bot_messages', 'SELECT')
  and not has_any_column_privilege('anon', 'public.bot_turns', 'SELECT'),
  'anon reads nothing');
select ok(not has_column_privilege('authenticated', 'public.bot_turns', 'lease_id', 'SELECT')
  and not has_column_privilege('authenticated', 'public.bot_turns', 'attempt_id', 'SELECT')
  and has_column_privilege('authenticated', 'public.bot_turns', 'status', 'SELECT')
  and has_column_privilege('service_role', 'public.bot_turns', 'lease_id', 'SELECT'),
  'members cannot read the worker fencing tokens');
select ok(
  has_function_privilege('authenticated', 'public.ensure_my_bot(uuid)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.post_bot_message(uuid,text,uuid,uuid[])', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.ensure_my_bot(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.post_bot_message(uuid,text,uuid,uuid[])', 'EXECUTE'),
  'only signed-in members provision bots and post messages');
select ok(bool_and(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')),
  'the worker RPCs are executable only by the service role')
from unnest(array[
  'public.claim_bot_turn()',
  'public.heartbeat_bot_turn(uuid,uuid,uuid)',
  'public.append_bot_turn_message(uuid,uuid,uuid,uuid,public.bot_message_author,public.bot_message_kind,text,jsonb)',
  'public.finish_bot_turn(uuid,uuid,uuid,public.bot_turn_status,bigint,bigint,numeric,text,text)',
  'public.recover_expired_bot_turns(integer)'
]::regprocedure[]) signature;
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'internal bot helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.append_bot_message(public.bots,uuid,uuid,public.bot_message_author,public.bot_message_kind,text,jsonb)',
  'internal.enqueue_bot_turn(public.bots,public.bot_turn_wake_reason)',
  'internal.recover_expired_bot_turns(integer)'
]::regprocedure[]) signature;

-- ===========================================================================
-- ensure_my_bot
-- ===========================================================================
select pg_temp.login(3);
set local role authenticated;
create temp table first_bot as select * from public.ensure_my_bot(pg_temp.id(101));
select ok((select name = 'Wallie' and is_default and status = 'active' and owner_member_id = pg_temp.id(3)
    and workspace_id = pg_temp.id(101) and instructions_md = '' and last_message_sequence = 0 from first_bot),
  'ensure_my_bot provisions the caller''s default Wallie bot');
select is((select id from public.ensure_my_bot(pg_temp.id(101))), (select id from first_bot),
  'ensure_my_bot returns the same bot on repeat');
select throws_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000102')$$, '42501',
  'Active human membership required.', 'a member cannot provision a bot in another workspace');
reset role;
select is((select count(*) from public.bots where owner_member_id = pg_temp.id(3)), 1::bigint,
  'repeated provisioning keeps one bot');

select pg_temp.login(6);
set local role authenticated;
select throws_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000101')$$, '42501',
  'Active human membership required.', 'a user with no membership cannot provision a bot');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000101')$$, '42501',
  'Active human membership required.', 'an anonymous JWT cannot provision a bot');
reset role;

-- Every other fixture member provisions a bot.
select pg_temp.login(1);
set local role authenticated;
select lives_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000101')$$, 'the workspace owner gets a bot');
reset role;
select pg_temp.login(2);
set local role authenticated;
select lives_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000101')$$, 'the workspace admin gets a bot');
reset role;
select pg_temp.login(4);
set local role authenticated;
select lives_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000102')$$, 'the W2 owner gets a bot');
reset role;
select pg_temp.login(5);
set local role authenticated;
select lives_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000101')$$, 'member 5 gets a bot');
reset role;
select pg_temp.login(7);
set local role authenticated;
select lives_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000103')$$, 'the W3 owner gets a bot');
reset role;
insert into bot_ids select owner_member_id, id from public.bots
where is_default and workspace_id in (pg_temp.id(101), pg_temp.id(102), pg_temp.id(103));
select is((select count(*) from bot_ids), 6::bigint, 'every fixture member has one default bot');

-- ===========================================================================
-- Bot ownership invariants (as the table owner, bypassing grants)
-- ===========================================================================
insert into public.workspace_members(id, workspace_id, kind, role, username) values
  (pg_temp.id(8), pg_temp.id(101), 'system', 'agent', 'bots-system-fixture');
select throws_ok($$insert into public.bots(workspace_id, owner_member_id) values
  ('b0700000-0000-4000-8000-000000000101', 'b0700000-0000-4000-8000-000000000008')$$, '23503',
  'A bot owner must be a human member of the bot''s workspace.', 'a system member cannot own a bot');
select throws_ok($$insert into public.bots(workspace_id, owner_member_id) values
  ('b0700000-0000-4000-8000-000000000102', 'b0700000-0000-4000-8000-000000000003')$$, '23503',
  'A bot owner must be a human member of the bot''s workspace.', 'a bot cannot be owned from another workspace');
select throws_ok($$insert into public.bots(workspace_id, owner_member_id, is_default) values
  ('b0700000-0000-4000-8000-000000000101', 'b0700000-0000-4000-8000-000000000003', true)$$, '23505', null,
  'a member has at most one default bot per workspace');
select lives_ok($$insert into public.bots(workspace_id, owner_member_id, name) values
  ('b0700000-0000-4000-8000-000000000101', 'b0700000-0000-4000-8000-000000000003', 'Helper')$$,
  'the schema allows further non-default bots for the same owner');
select throws_ok($$update public.bots set owner_member_id = 'b0700000-0000-4000-8000-000000000001'
  where id = pg_temp.bot_of(3)$$, '23514', 'A bot cannot change its workspace or owner.',
  'a bot cannot be handed to another member');
select throws_ok($$insert into public.bots(workspace_id, owner_member_id, name) values
  ('b0700000-0000-4000-8000-000000000101', 'b0700000-0000-4000-8000-000000000001', ' Padded')$$, '23514', null,
  'bot names are trimmed and bounded');
select throws_ok($$insert into public.bots(workspace_id, owner_member_id, instructions_md) values
  ('b0700000-0000-4000-8000-000000000101', 'b0700000-0000-4000-8000-000000000001', repeat('a', 20001))$$, '23514', null,
  'bot instructions are bounded');

-- ===========================================================================
-- post_bot_message
-- ===========================================================================
select pg_temp.login(3);
set local role authenticated;
create temp table m1 as select * from public.post_bot_message(pg_temp.bot_of(3), 'Hello', pg_temp.id(1001));
select ok((select sequence = 1 and author = 'user' and kind = 'message' and body_md = 'Hello' and payload = '{}'
    and turn_id is not null and workspace_id = pg_temp.id(101) from m1),
  'the owner''s message is appended as sequence 1 with a turn to answer it');
select is((select id from public.post_bot_message(pg_temp.bot_of(3), 'Hello', pg_temp.id(1001))),
  (select id from m1), 'a repeated request id returns the original message');
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), 'Changed', 'b0700000-0000-4000-8000-000000001001')$$,
  'P0005', 'This message request id was already used for different input.',
  'a request id cannot be reused for a different body');
create temp table m2 as select * from public.post_bot_message(pg_temp.bot_of(3), 'Second', pg_temp.id(1002));
select ok((select sequence = 2 and turn_id = (select turn_id from m1) from m2),
  'a second message joins the existing queued turn');
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), E' \n\t', 'b0700000-0000-4000-8000-000000001003')$$,
  '22023', 'A message needs between 1 and 16000 characters.', 'a blank message is refused');
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), repeat('a', 16001), 'b0700000-0000-4000-8000-000000001003')$$,
  '22023', 'A message needs between 1 and 16000 characters.', 'an oversized message is refused');
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), 'No request', null)$$,
  '22023', 'A request id is required.', 'a message needs a request id');
select throws_ok($$select public.post_bot_message('b0700000-0000-4000-8000-000000009999', 'Hello', 'b0700000-0000-4000-8000-000000001003')$$,
  '42501', 'Bot is unavailable.', 'an unknown bot is unavailable');
reset role;

select is((select count(*) from public.bot_turns where bot_id = pg_temp.bot_of(3)), 1::bigint,
  'replays and refusals enqueue nothing extra');
select ok((select status = 'queued' and wake_reason = 'user_message' and attempt_count = 0 and lease_id is null
    from public.bot_turns where id = (select turn_id from m1)), 'the turn waits in the queue');
select is((select last_message_sequence from public.bots where id = pg_temp.bot_of(3)), 2,
  'replays and refusals do not advance the sequence');

-- Nobody else can post to member 3's bot, whatever their role.
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), 'Owner here', 'b0700000-0000-4000-8000-000000001004')$$,
  '42501', 'Bot is unavailable.', 'the workspace owner cannot post to a member''s bot');
reset role;
select pg_temp.login(2);
set local role authenticated;
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), 'Admin here', 'b0700000-0000-4000-8000-000000001004')$$,
  '42501', 'Bot is unavailable.', 'a workspace admin cannot post to a member''s bot');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(3), 'Elsewhere', 'b0700000-0000-4000-8000-000000001004')$$,
  '42501', 'Bot is unavailable.', 'a member of another workspace cannot post to the bot');
reset role;

-- ===========================================================================
-- Owner-only reads and refused direct writes
-- ===========================================================================
select pg_temp.login(3);
set local role authenticated;
select ok((select count(*) = 2 and bool_and(owner_member_id = pg_temp.id(3))
    and bool_or(id = pg_temp.bot_of(3)) from public.bots),
  'the owner sees exactly their own bots');
select is((select count(*) from public.bot_messages where bot_id = pg_temp.bot_of(3)), 2::bigint,
  'the owner reads their bot''s messages');
select is((select count(*) from (select id, status from public.bot_turns where bot_id = pg_temp.bot_of(3)) visible), 1::bigint,
  'the owner reads their bot''s turns');
select throws_ok($$select * from public.bot_turns$$, '42501', null,
  'selecting the fencing columns is refused, so reads name their columns');
select throws_ok($$insert into public.bots(workspace_id, owner_member_id, name) values
  ('b0700000-0000-4000-8000-000000000101', 'b0700000-0000-4000-8000-000000000003', 'Direct')$$, '42501', null,
  'the owner cannot insert a bot directly');
select throws_ok($$update public.bots set instructions_md = 'x'$$, '42501', null,
  'the owner cannot update a bot directly');
select throws_ok($$insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md)
  values (pg_temp.bot_of(3), 'b0700000-0000-4000-8000-000000000101', 9, gen_random_uuid(), 'user', 'message', 'x')$$,
  '42501', null, 'the owner cannot insert a message directly');
select throws_ok($$delete from public.bot_messages$$, '42501', null, 'the owner cannot delete messages');
select throws_ok($$insert into public.bot_turns(bot_id, workspace_id, wake_reason)
  values (pg_temp.bot_of(3), 'b0700000-0000-4000-8000-000000000101', 'user_message')$$,
  '42501', null, 'the owner cannot enqueue a turn directly');
select throws_ok($$update public.bot_turns set status = 'canceled'$$, '42501', null,
  'the owner cannot change a turn directly');
select throws_ok($$select * from public.claim_bot_turn()$$, '42501', null, 'the owner cannot claim turns');
reset role;

select pg_temp.login(1);
set local role authenticated;
select is((select count(*) from public.bots where id = pg_temp.bot_of(3)), 0::bigint,
  'the workspace owner cannot see a member''s bot');
select is((select count(*) from public.bot_messages where bot_id = pg_temp.bot_of(3)), 0::bigint,
  'the workspace owner cannot read a member''s bot messages');
select is((select count(*) from (select id from public.bot_turns where bot_id = pg_temp.bot_of(3)) visible), 0::bigint,
  'the workspace owner cannot read a member''s bot turns');
select is((select count(*) from public.bots), 1::bigint, 'the workspace owner sees only their own bot');
reset role;
select pg_temp.login(2);
set local role authenticated;
select is((select count(*) from public.bots where id = pg_temp.bot_of(3))
  + (select count(*) from public.bot_messages where bot_id = pg_temp.bot_of(3))
  + (select count(*) from (select id from public.bot_turns where bot_id = pg_temp.bot_of(3)) visible), 0::bigint,
  'a workspace admin cannot read a member''s bot, messages or turns');
reset role;
select pg_temp.login(4);
set local role authenticated;
select is((select count(*) from public.bots where id = pg_temp.bot_of(3))
  + (select count(*) from public.bot_messages where bot_id = pg_temp.bot_of(3))
  + (select count(*) from (select id from public.bot_turns where bot_id = pg_temp.bot_of(3)) visible), 0::bigint,
  'a member of another workspace cannot read the bot, messages or turns');
reset role;
select pg_temp.login(6);
set local role authenticated;
select is((select count(*) from public.bots), 0::bigint, 'a user with no membership sees no bot');
reset role;

select pg_temp.as_service();
set local role service_role;
select throws_ok($$insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md)
  values (pg_temp.bot_of(3), 'b0700000-0000-4000-8000-000000000101', 9, gen_random_uuid(), 'bot', 'message', 'x')$$,
  '42501', null, 'the service role cannot bypass the fenced append');
select throws_ok($$update public.bot_turns set status = 'running'$$, '42501', null,
  'the service role cannot bypass the fenced claim');
reset role;

-- ===========================================================================
-- Claim ordering and one running turn per bot
-- ===========================================================================
-- Queue a turn for the W1 owner's and admin's bots after member 3's.
select pg_temp.login(1);
set local role authenticated;
select lives_ok($$select public.post_bot_message(pg_temp.bot_of(1), 'From the owner', 'b0700000-0000-4000-8000-000000001101')$$,
  'the owner posts to their own bot');
reset role;
select pg_temp.login(2);
set local role authenticated;
select lives_ok($$select public.post_bot_message(pg_temp.bot_of(2), 'From the admin', 'b0700000-0000-4000-8000-000000001201')$$,
  'the admin posts to their own bot');
reset role;

select pg_temp.as_service();
set local role service_role;
insert into claims select 'first', * from public.claim_bot_turn();
reset role;
select ok((select turn_id = (select turn_id from m1) and bot_id = pg_temp.bot_of(3) and owner_member_id = pg_temp.id(3)
    and attempt_count = 1 and attempt_id is not null and lease_id is not null
    and lease_expires_at > clock_timestamp() and deadline_at >= lease_expires_at from claims where label = 'first'),
  'the oldest queued turn is claimed first with a fresh lease');
select ok((select status = 'running' and started_at is not null and attempt_count = 1
    from public.bot_turns where id = (select turn_id from claims where label = 'first')),
  'the claimed turn is running');

-- A message while the turn runs queues a second turn for the same bot.
select pg_temp.login(3);
set local role authenticated;
create temp table m3 as select * from public.post_bot_message(pg_temp.bot_of(3), 'While running', pg_temp.id(1003));
create temp table m4 as select * from public.post_bot_message(pg_temp.bot_of(3), 'Also while running', pg_temp.id(1004));
reset role;
select ok((select turn_id <> (select turn_id from m1) from m3), 'a message during a running turn queues a new turn');
select is((select turn_id from m4), (select turn_id from m3), 'later messages join that queued turn');
select is((select array_agg(status::text order by queued_at) from public.bot_turns where bot_id = pg_temp.bot_of(3)),
  array['running', 'queued'], 'the bot has one running and one queued turn');

select pg_temp.as_service();
set local role service_role;
insert into claims select 'second', * from public.claim_bot_turn();
insert into claims select 'third', * from public.claim_bot_turn();
reset role;
select is((select bot_id from claims where label = 'second'), pg_temp.bot_of(1),
  'the next claim skips the bot that already has a running turn');
select is((select bot_id from claims where label = 'third'), pg_temp.bot_of(2), 'claims follow queue order');

-- Bots that are archived, whose owner is inactive, or whose workspace is being
-- deleted are not claimed.
select pg_temp.login(4);
set local role authenticated;
create temp table archived_message as
  select * from public.post_bot_message(pg_temp.bot_of(4), 'Before archive', pg_temp.id(1401));
reset role;
update public.bots set status = 'archived' where id = pg_temp.bot_of(4);
select pg_temp.login(4);
set local role authenticated;
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(4), 'After archive', 'b0700000-0000-4000-8000-000000001402')$$,
  'P0003', 'Bot is archived.', 'an archived bot refuses new messages');
select is((select id from public.post_bot_message(pg_temp.bot_of(4), 'Before archive', pg_temp.id(1401))),
  (select id from archived_message), 'an archived bot still answers a replay with the original message');
reset role;

select pg_temp.login(5);
set local role authenticated;
select lives_ok($$select public.post_bot_message(pg_temp.bot_of(5), 'Before leaving', 'b0700000-0000-4000-8000-000000001501')$$,
  'member 5 posts before leaving');
reset role;
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.login(5);
set local role authenticated;
select is((select count(*) from public.bots) + (select count(*) from public.bot_messages), 0::bigint,
  'an inactive owner can no longer read their bot');
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(5), 'After leaving', 'b0700000-0000-4000-8000-000000001502')$$,
  '42501', 'Bot is unavailable.', 'an inactive owner cannot post');
select throws_ok($$select public.ensure_my_bot('b0700000-0000-4000-8000-000000000101')$$, '42501',
  'Active human membership required.', 'an inactive member cannot provision a bot');
reset role;

select pg_temp.login(7);
set local role authenticated;
select lives_ok($$select public.post_bot_message(pg_temp.bot_of(7), 'Before deletion', 'b0700000-0000-4000-8000-000000001701')$$,
  'the W3 owner posts before deleting the workspace');
reset role;
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(103);
select pg_temp.login(7);
set local role authenticated;
select throws_ok($$select public.post_bot_message(pg_temp.bot_of(7), 'During deletion', 'b0700000-0000-4000-8000-000000001702')$$,
  'P0010', 'Workspace deletion is in progress.', 'a workspace being deleted admits no new turn');
reset role;

select pg_temp.as_service();
set local role service_role;
select is_empty($$select * from public.claim_bot_turn()$$,
  'nothing else is claimable: member 3''s turn waits, and archived, inactive and deleting bots are skipped');
reset role;
select is((select count(*) from public.bot_turns where status = 'queued' and bot_id in
  (pg_temp.bot_of(4), pg_temp.bot_of(5), pg_temp.bot_of(7))), 3::bigint, 'skipped turns stay queued');

-- ===========================================================================
-- Lease fencing: append, heartbeat, finish
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
insert into appended select 'reply', public.append_bot_turn_message(turn_id, attempt_id, lease_id, pg_temp.id(2001),
  'bot', 'message', 'Hi there', '{"model":"fixture"}') from claims where label = 'first';
select ok((select (message).sequence = 5 and (message).author = 'bot' and (message).turn_id = turn_id
    and (message).payload = '{"model":"fixture"}' from appended, claims where appended.label = 'reply' and claims.label = 'first'),
  'the lease holder appends the bot''s reply at the next sequence');
select is((select (public.append_bot_turn_message(turn_id, attempt_id, lease_id, pg_temp.id(2001),
    'bot', 'message', 'Hi there', '{"model":"fixture"}')).id from claims where label = 'first'),
  (select (message).id from appended where label = 'reply'), 'a repeated worker append returns the original message');
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, 'b0700000-0000-4000-8000-000000002001',
  'bot', 'message', 'Different', '{}') from claims where label = 'first'$$, 'P0005',
  'This message request id was already used for different input.', 'a worker request id cannot change its message');
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, gen_random_uuid(),
  'user', 'message', 'Impersonation', '{}') from claims where label = 'first'$$, '22023',
  'A turn appends bot or system messages only.', 'a turn cannot append user messages');
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, gen_random_uuid(), gen_random_uuid(),
  'bot', 'message', 'Wrong lease', '{}') from claims where label = 'first'$$, 'PT409',
  'Bot turn lease is no longer held.', 'a wrong lease id cannot append');
select throws_ok($$select public.append_bot_turn_message(turn_id, gen_random_uuid(), lease_id, gen_random_uuid(),
  'bot', 'message', 'Wrong attempt', '{}') from claims where label = 'first'$$, 'PT409',
  'Bot turn lease is no longer held.', 'a wrong attempt id cannot append');
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, gen_random_uuid(),
  'system', 'notice', 'Big payload', jsonb_build_object('blob', repeat('a', 40000))) from claims where label = 'first'$$,
  '23514', null, 'payloads are bounded');
select lives_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, 'b0700000-0000-4000-8000-000000002002',
  'bot', 'tool_step', '', '{"tool":"list_sessions"}') from claims where label = 'first'$$,
  'tool steps may carry an empty body and a payload');
select ok((select public.heartbeat_bot_turn(turn_id, attempt_id, lease_id) > lease_expires_at
  from claims where label = 'first'), 'the lease holder extends the lease');
select is((select public.heartbeat_bot_turn(turn_id, attempt_id, gen_random_uuid()) from claims where label = 'first'),
  null, 'a wrong lease id cannot heartbeat');
select is((select public.finish_bot_turn(turn_id, attempt_id, gen_random_uuid(), 'succeeded') from claims where label = 'first'),
  false, 'a wrong lease id cannot finish');
select throws_ok($$select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'canceled') from claims where label = 'first'$$,
  '22023', 'A turn finishes as succeeded or failed.', 'a worker finishes only as succeeded or failed');
select throws_ok($$select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'failed') from claims where label = 'first'$$,
  '22023', 'A failed turn needs an error code; a succeeded turn takes none.', 'a failure needs an error code');
reset role;
select is((select status::text from public.bot_turns where id = (select turn_id from claims where label = 'first')),
  'running', 'refused finishes leave the turn running');

-- An expired lease fences the worker even before recovery runs.
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claims where label = 'second');
select pg_temp.as_service();
set local role service_role;
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, gen_random_uuid(),
  'bot', 'message', 'Too late', '{}') from claims where label = 'second'$$, 'PT409',
  'Bot turn lease is no longer held.', 'an expired lease cannot append');
select is((select public.heartbeat_bot_turn(turn_id, attempt_id, lease_id) from claims where label = 'second'),
  null, 'an expired lease cannot heartbeat');
select is((select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'succeeded') from claims where label = 'second'),
  false, 'an expired lease cannot finish');

-- Finish the first turn with measured usage, the third as failed.
select is((select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'succeeded', 1200, 340, 0.0123)
  from claims where label = 'first'), true, 'the lease holder finishes the turn');
select is((select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'succeeded') from claims where label = 'first'),
  false, 'a finished turn cannot finish again');
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, gen_random_uuid(),
  'bot', 'message', 'After finish', '{}') from claims where label = 'first'$$, 'PT409',
  'Bot turn lease is no longer held.', 'a finished turn cannot append');
select is((select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'failed', null, null, null,
  'provider_unavailable', repeat('x', 3000)) from claims where label = 'third'), true, 'a turn can fail with a reason');
reset role;
select ok((select status = 'succeeded' and finished_at is not null and input_tokens = 1200 and output_tokens = 340
    and cost_usd = 0.0123 and error_code is null from public.bot_turns where id = (select turn_id from claims where label = 'first')),
  'a succeeded turn keeps its measured usage');
select ok((select status = 'failed' and error_code = 'provider_unavailable' and length(error_detail) = 2000
    and input_tokens is null and output_tokens is null and cost_usd is null
    from public.bot_turns where id = (select turn_id from claims where label = 'third')),
  'a failed turn keeps a bounded error and unavailable usage stays null');

-- ===========================================================================
-- Expired-lease recovery
-- ===========================================================================
-- The second claim (owner's bot) expired above. Recovery requeues it.
select pg_temp.as_service();
set local role service_role;
select is(public.recover_expired_bot_turns(), 1, 'recovery handles the expired turn');
reset role;
select ok((select status = 'queued' and attempt_id is null and lease_id is null and lease_expires_at is null
    and deadline_at is null and attempt_count = 1 and finished_at is null
    from public.bot_turns where id = (select turn_id from claims where label = 'second')),
  'an expired turn with attempts left goes back to the queue');

-- Attempts 2 and 3 expire too; the third expiry fails the turn.
select pg_temp.as_service();
set local role service_role;
insert into claims select 'second-retry', * from public.claim_bot_turn();
reset role;
select ok((select turn_id = (select turn_id from claims where label = 'second') and attempt_count = 2
    and attempt_id <> (select attempt_id from claims where label = 'second') from claims where label = 'second-retry'),
  'the requeued turn is claimed again as attempt 2 with a new attempt id');

-- With the first turn finished, member 3's queued turn is claimable. The
-- retried turn went first because requeueing keeps its place in the queue.
select pg_temp.as_service();
set local role service_role;
insert into claims select 'fourth', * from public.claim_bot_turn();
reset role;
select is((select turn_id from claims where label = 'fourth'), (select turn_id from m3),
  'the queued turn runs once the bot''s running turn finishes');
select pg_temp.as_service();
set local role service_role;
select throws_ok($$select public.append_bot_turn_message(turn_id, attempt_id, lease_id, gen_random_uuid(),
  'bot', 'message', 'Stale attempt', '{}') from claims where label = 'second'$$, 'PT409',
  'Bot turn lease is no longer held.', 'the previous attempt''s worker cannot append');
reset role;
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claims where label = 'second');
select pg_temp.as_service();
set local role service_role;
insert into claims select 'second-third', * from public.claim_bot_turn();
reset role;
select ok((select turn_id = (select turn_id from claims where label = 'second') and attempt_count = 3
  from claims where label = 'second-third'), 'claim recovers the expired lease itself and starts attempt 3');
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claims where label = 'second');
select pg_temp.as_service();
set local role service_role;
select is(public.recover_expired_bot_turns(10), 1, 'recovery handles the exhausted turn');
reset role;
select ok((select status = 'failed' and error_code = 'lease_expired' and finished_at is not null and attempt_count = 3
    from public.bot_turns where id = (select turn_id from claims where label = 'second')),
  'a turn whose lease expired on every attempt fails with a clear error');

-- A running turn that expires while the bot already has a queued turn is
-- superseded by it, keeping one queued turn per bot.
select pg_temp.login(3);
set local role authenticated;
create temp table m5 as select * from public.post_bot_message(pg_temp.bot_of(3), 'Queued behind', pg_temp.id(1005));
reset role;
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claims where label = 'fourth');
select pg_temp.as_service();
set local role service_role;
select is(public.recover_expired_bot_turns(), 1, 'recovery handles the superseded turn');
reset role;
select ok((select status = 'canceled' and error_code = 'superseded' and finished_at is not null
    from public.bot_turns where id = (select turn_id from claims where label = 'fourth')),
  'the expired turn is canceled as superseded');
select is((select id from public.bot_turns where bot_id = pg_temp.bot_of(3) and status = 'queued'),
  (select turn_id from m5), 'the queued turn remains the only queued turn');

-- Revoked authority cancels a running turn at its next heartbeat.
select pg_temp.as_service();
set local role service_role;
insert into claims select 'fifth', * from public.claim_bot_turn();
reset role;
select is((select turn_id from claims where label = 'fifth'), (select turn_id from m5), 'the queued turn is claimed');
update public.bots set status = 'archived' where id = pg_temp.bot_of(3);
select pg_temp.as_service();
set local role service_role;
select is((select public.heartbeat_bot_turn(turn_id, attempt_id, lease_id) from claims where label = 'fifth'),
  null, 'the heartbeat tells the worker to stop once the bot is archived');
reset role;
select ok((select status = 'canceled' and error_code = 'authorization_revoked'
    from public.bot_turns where id = (select turn_id from claims where label = 'fifth')),
  'the turn is canceled as authorization revoked');
update public.bots set status = 'active' where id = pg_temp.bot_of(3);

-- ===========================================================================
-- Append-only log and sequence
-- ===========================================================================
select is((select array_agg(sequence order by sequence) from public.bot_messages where bot_id = pg_temp.bot_of(3)),
  (select array_agg(n) from generate_series(1, 7) n), 'sequences are gapless and increasing per bot');
select is((select last_message_sequence from public.bots where id = pg_temp.bot_of(3)), 7,
  'the bot records its latest sequence');
select is((select array_agg(sequence order by sequence) from public.bot_messages where bot_id = pg_temp.bot_of(1)),
  array[1], 'each bot has its own sequence');
select throws_ok($$update public.bot_messages set body_md = 'Edited' where id = (select id from m1)$$,
  '23514', 'Bot conversation history is append-only.', 'messages cannot be edited');
select throws_ok($$delete from public.bot_messages where id = (select id from m1)$$,
  '23514', 'Bot conversation history is append-only.', 'messages cannot be deleted while the bot exists');
select throws_ok($$insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md, turn_id)
  values (pg_temp.bot_of(3), 'b0700000-0000-4000-8000-000000000101', 1, gen_random_uuid(), 'system', 'notice', 'Dup', null)$$,
  '23505', null, 'a sequence is used once per bot');
select throws_ok($$insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md, turn_id)
  values (pg_temp.bot_of(3), 'b0700000-0000-4000-8000-000000000102', 99, gen_random_uuid(), 'system', 'notice', 'x', null)$$,
  '23503', null, 'a message cannot claim another workspace');
select throws_ok($$insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md, turn_id)
  values (pg_temp.bot_of(1), 'b0700000-0000-4000-8000-000000000101', 99, gen_random_uuid(), 'bot', 'message', 'x',
    (select turn_id from m1))$$,
  '23503', null, 'a message cannot point at another bot''s turn');
select throws_ok($$insert into public.bot_turns(bot_id, workspace_id, wake_reason)
  values (pg_temp.bot_of(1), 'b0700000-0000-4000-8000-000000000101', 'session_event'),
    (pg_temp.bot_of(1), 'b0700000-0000-4000-8000-000000000101', 'session_event')$$,
  '23505', null, 'a bot has at most one queued turn');

-- Deleting a workspace removes its bots, turns and messages.
delete from public.workspaces where id = pg_temp.id(103);
select is((select count(*) from public.bot_messages where workspace_id = pg_temp.id(103))
  + (select count(*) from public.bot_turns where workspace_id = pg_temp.id(103))
  + (select count(*) from public.bots where workspace_id = pg_temp.id(103)), 0::bigint,
  'workspace deletion cascades through the append-only log');

select * from finish();
rollback;
