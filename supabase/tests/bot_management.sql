-- Bot management (migration 20261220204300_bot_management, docs/architecture/bots.md,
-- "Several bots"): create_bot (owner, name and instruction rules, idempotency,
-- caps, the default bot first, unique names), rename_bot, archive_bot and
-- unarchive_bot (the default bot refused, turns canceled, the cap on
-- unarchive), list_my_bots (per-bot unread, isolation), and session-event
-- notices reaching the default bot only. Cross-member and cross-workspace
-- isolation throughout.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0760000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;

-- Users 1-5. W1 (101): 1 owner, 2 member, 3 admin, 5 member (deactivated
-- later). W2 (102): 4 owner, and 1 as a member (a second membership).
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-management-' || n || '@example.test' from generate_series(1, 5) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-management-one', 'Bot management one'),
  (pg_temp.id(102), 'bot-management-two', 'Bot management two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'admin', true),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true),
  (pg_temp.id(6), pg_temp.id(102), pg_temp.id(1), 'human', 'member', true);

-- Bot ids by label, readable by every role the test switches to.
create temp table named_bots(label text primary key, bot_id uuid not null);
grant select, insert on named_bots to authenticated, service_role;
create function pg_temp.bot(label text) returns uuid language sql stable as $$
  select bot_id from named_bots where named_bots.label = bot.label
$$;
create function pg_temp.status(label text) returns text language sql stable as $$
  select status::text from public.bots where id = pg_temp.bot(label)
$$;

-- ===========================================================================
-- Catalog
-- ===========================================================================
select ok(bool_and(has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not has_function_privilege('service_role', signature, 'EXECUTE')),
  'the five management RPCs are executable by signed-in members only')
from unnest(array[
  'public.create_bot(uuid,text,text,uuid,text,text,text)',
  'public.rename_bot(uuid,text)',
  'public.archive_bot(uuid)',
  'public.unarchive_bot(uuid)',
  'public.list_my_bots(uuid)'
]::regprocedure[]) signature;
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'and are security definer with an empty search_path')
from pg_proc proc
where proc.oid in ('public.create_bot(uuid,text,text,uuid,text,text,text)'::regprocedure, 'public.rename_bot(uuid,text)'::regprocedure,
  'public.archive_bot(uuid)'::regprocedure, 'public.unarchive_bot(uuid)'::regprocedure,
  'public.list_my_bots(uuid)'::regprocedure);
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the new internal helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_limits()',
  'internal.normalize_bot_name(text)',
  'internal.assert_bot_name(text)',
  'internal.lock_owned_bot(uuid,boolean)',
  'internal.assert_bot_active_capacity(uuid,uuid)',
  'internal.append_bot_session_notice(public.sessions,text,uuid,text,text,text,jsonb)'
]::regprocedure[]) signature;
-- Mirrored by BOT_LIMITS in src/features/bots/bot-management-contracts.ts.
select is(internal.bot_limits(), row(10, 50)::record, 'caps: 10 active bots and 50 bots in all per member and workspace');
select ok(not has_table_privilege('authenticated', 'public.bots', 'INSERT')
    and not has_table_privilege('authenticated', 'public.bots', 'UPDATE')
    and not has_table_privilege('service_role', 'public.bots', 'UPDATE'),
  'nobody writes bots directly; the RPCs are the only path');

-- ===========================================================================
-- create_bot
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select ok(not exists (select 1 from public.bots), 'member 1 has no bot yet');
insert into named_bots select 'release', (public.create_bot(pg_temp.id(101), '  Release manager ',
  E'Watch release sessions.\r\n', pg_temp.id(901))).id;
select ok((select b.name = 'Release manager' and not b.is_default and b.status = 'active'
    and b.instructions_md = 'Watch release sessions.' and b.instructions_revision = 0
    and b.owner_member_id = pg_temp.id(1) and b.workspace_id = pg_temp.id(101) and b.last_message_sequence = 0
  from public.bots b where b.id = pg_temp.bot('release')),
  'the owner creates a bot with a trimmed name and normalized instructions');
insert into named_bots select 'wallie-1', b.id from public.bots b where b.is_default;
select ok((select b.name = 'Wallie' and b.owner_member_id = pg_temp.id(1) and b.workspace_id = pg_temp.id(101)
    from public.bots b where b.id = pg_temp.bot('wallie-1')),
  'creating a bot first provisions the default bot, so Wallie keeps its name');
select is((public.ensure_my_bot(pg_temp.id(101))).id, pg_temp.bot('wallie-1'),
  'ensure_my_bot still returns the default bot');
select is((public.create_bot(pg_temp.id(101), 'Release manager', 'Watch release sessions.', pg_temp.id(901))).id,
  pg_temp.bot('release'), 'repeating the request returns the same bot');
select is((public.create_bot(pg_temp.id(101), E'Release manager\t', E'Watch release sessions.\n\n', pg_temp.id(901))).id,
  pg_temp.bot('release'), 'also when the input differs only in what normalization removes');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Release manager', 'Other', pg_temp.id(901))$$, 'P0005',
  'This request id was already used for different input.', 'the same request id with different input is refused');
select is((select count(*)::integer from public.bots), 2, 'replays created nothing');

select throws_ok($$select public.create_bot(pg_temp.id(101), 'release MANAGER', '', pg_temp.id(902))$$, '23505',
  'You already have a bot with this name.', 'a name already used, in any case, is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'wallie', '', pg_temp.id(903))$$, '23505',
  'You already have a bot with this name.', 'Wallie is the default bot''s name');
select throws_ok($$select public.create_bot(pg_temp.id(101), '   ', '', pg_temp.id(904))$$, '22023',
  'A bot name needs 1 to 80 characters on one line, without control or invisible characters.', 'a blank name is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), repeat('n', 81), '', pg_temp.id(905))$$, '22023',
  null, 'an 81-character name is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), E'Two\nlines', '', pg_temp.id(906))$$, '22023',
  null, 'a name on two lines is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), E'Tab\there', '', pg_temp.id(907))$$, '22023',
  null, 'a tab inside a name is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), E'Hidden\u200bname', '', pg_temp.id(908))$$, '22023',
  null, 'a zero-width character is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), E'Flip\u202ename', '', pg_temp.id(909))$$, '22023',
  null, 'a bidirectional override is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), null, '', pg_temp.id(910))$$, '22023',
  'A name and a request id are required.', 'a null name is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Named', '', null)$$, '22023',
  'A name and a request id are required.', 'a null request id is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Named', E'bell\u0007', pg_temp.id(911))$$, '22023',
  'Instructions cannot contain control characters other than newline and tab.', 'control characters in instructions are refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Named', repeat('a', 20001), pg_temp.id(912))$$, '22023',
  'Instructions can be at most 20000 characters.', 'overlong instructions are refused');
insert into named_bots select 'eighty', (public.create_bot(pg_temp.id(101), repeat('é', 80), null, pg_temp.id(913))).id;
select is((select instructions_md from public.bots where id = pg_temp.bot('eighty')), '',
  'an 80-character name (characters, not bytes) and no instructions are accepted');
reset role;
select pg_temp.login(2);
set local role authenticated;
select throws_ok($$select public.create_bot(pg_temp.id(102), 'Elsewhere', '', pg_temp.id(914))$$, '42501',
  'Active human membership required.', 'a workspace the caller does not belong to is refused');
reset role;

-- Member 1 is also a member of W2 (row 6): bots there are separate, and the
-- same request id names a different bot per membership.
update public.workspace_members set is_active = false where id = pg_temp.id(6);
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.create_bot(pg_temp.id(102), 'Elsewhere', '', pg_temp.id(914))$$, '42501',
  'Active human membership required.', 'an inactive membership cannot create a bot');
reset role;
update public.workspace_members set is_active = true where id = pg_temp.id(6);
select pg_temp.login(1);
set local role authenticated;
insert into named_bots select 'w2-release', (public.create_bot(pg_temp.id(102), 'Release manager', 'Watch release sessions.',
  pg_temp.id(901))).id;
select ok(pg_temp.bot('w2-release') <> pg_temp.bot('release')
    and (select workspace_id from public.bots where id = pg_temp.bot('w2-release')) = pg_temp.id(102),
  'the same name and request id in another workspace create a separate bot there');
reset role;

select pg_temp.login(2);
set local role authenticated;
insert into named_bots select 'member-2-release', (public.create_bot(pg_temp.id(101), 'Release manager', '',
  pg_temp.id(901))).id;
select ok(pg_temp.bot('member-2-release') not in (pg_temp.bot('release'), pg_temp.bot('w2-release')),
  'another member may use the same name and request id: names and requests are per owner');
select is(array(select name from public.bots order by is_default desc, created_at), array['Wallie', 'Release manager'],
  'and sees only their own bots');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Nobody', '', pg_temp.id(920))$$, '42501', null,
  'a caller without a user id is refused');
reset role;

-- The deleting workspace refuses new bots.
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(102);
select pg_temp.login(4);
set local role authenticated;
select throws_ok($$select public.create_bot(pg_temp.id(102), 'Late', '', pg_temp.id(921))$$, 'P0010', null,
  'a workspace being deleted accepts no new bot');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(102);

-- ===========================================================================
-- The caps
-- ===========================================================================
-- Member 1 has Wallie, Release manager and the 80-character bot: 3 active.
select pg_temp.login(1);
set local role authenticated;
do $$
begin
  for n in 4..10 loop
    insert into named_bots select 'cap-' || n, (public.create_bot(pg_temp.id(101), 'Helper ' || n, '',
      pg_temp.id(930 + n))).id;
  end loop;
end $$;
select is((select count(*)::integer from public.bots where workspace_id = pg_temp.id(101) and status = 'active'), 10,
  'fixture: member 1 has 10 active bots');
select throws_like($$select public.create_bot(pg_temp.id(101), 'Eleventh', '', pg_temp.id(950))$$,
  'You can have at most 10 active bots in a workspace.%', 'an eleventh active bot is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Eleventh', '', pg_temp.id(950))$$, 'PT429', null,
  'with PT429');
select is((public.create_bot(pg_temp.id(101), 'Helper 10', '', pg_temp.id(940))).id, pg_temp.bot('cap-10'),
  'a replay at the cap still returns its bot');
select is((public.archive_bot(pg_temp.bot('cap-10')))->>'status', 'archived', 'archiving one frees a slot');
insert into named_bots select 'eleventh', (public.create_bot(pg_temp.id(101), 'Eleventh', '', pg_temp.id(950))).id;
select is(pg_temp.status('eleventh'), 'active', 'so an eleventh bot can be created');
select throws_ok($$select public.unarchive_bot(pg_temp.bot('cap-10'))$$, 'PT429',
  'You can have at most 10 active bots in a workspace. Archive one first.', 'unarchiving counts against the active cap');
select is(pg_temp.status('cap-10'), 'archived', 'and leaves the bot archived');
reset role;

-- 50 in all, archived included. Member 3 (an admin: no extra rights) fills up
-- with archived bots through the RPCs.
select pg_temp.login(3);
set local role authenticated;
do $$
declare made uuid;
begin
  for n in 1..49 loop
    made := (public.create_bot(pg_temp.id(101), 'Spare ' || n, '', pg_temp.id(1000 + n))).id;
    if n > 5 then perform public.archive_bot(made); end if;
  end loop;
end $$;
select is((select count(*)::integer from public.bots), 50, 'fixture: member 3 has 50 bots, the default included');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Fifty-first', '', pg_temp.id(1100))$$, 'PT429',
  'You can have at most 50 bots in a workspace, archived ones included.', 'a fifty-first bot is refused');
reset role;

-- ===========================================================================
-- rename_bot
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is((public.rename_bot(pg_temp.bot('release'), ' Release captain ')).name, 'Release captain',
  'the owner renames a bot; the name is trimmed');
select is((public.rename_bot(pg_temp.bot('release'), 'release CAPTAIN')).name, 'release CAPTAIN',
  'changing only the case of its own name is allowed');
select is((public.rename_bot(pg_temp.bot('release'), 'release CAPTAIN')).name, 'release CAPTAIN',
  'renaming to the current name is a no-op');
select is((public.create_bot(pg_temp.id(101), 'Release manager', 'Watch release sessions.', pg_temp.id(901))).name,
  'release CAPTAIN', 'a create replay after a rename still returns the bot, with its new name');
select throws_ok($$select public.rename_bot(pg_temp.bot('release'), 'Helper 4')$$, '23505',
  'You already have a bot with this name.', 'another bot''s name is refused');
select throws_ok($$select public.rename_bot(pg_temp.bot('release'), 'helper 10')$$, '23505', null,
  'also an archived bot''s, in any case');
select throws_ok($$select public.rename_bot(pg_temp.bot('release'), 'WALLIE')$$, '23505', null,
  'and the default bot''s');
select throws_ok($$select public.rename_bot(pg_temp.bot('release'), E'Line\nbreak')$$, '22023', null,
  'the name rules apply');
select throws_ok($$select public.rename_bot(pg_temp.bot('release'), null)$$, '22023', 'A name is required.',
  'a null name is refused');
select throws_ok($$select public.rename_bot(pg_temp.bot('wallie-1'), 'Not Wallie')$$, 'PT403',
  'The default bot keeps its name.', 'the default bot cannot be renamed');
select throws_ok($$select public.rename_bot(pg_temp.bot('cap-10'), 'Revived')$$, 'P0003', 'Bot is archived.',
  'an archived bot cannot be renamed');
select throws_ok($$select public.rename_bot(pg_temp.bot('member-2-release'), 'Mine now')$$, '42501',
  'Bot is unavailable.', 'another member''s bot cannot be renamed');
select throws_ok($$select public.rename_bot('b0760000-0000-4000-8000-000000009999', 'Ghost')$$, '42501',
  'Bot is unavailable.', 'a missing bot reads as unavailable');
reset role;
select is((select name from public.bots where id = pg_temp.bot('member-2-release')), 'Release manager',
  'the other member''s bot keeps its name');

-- A workspace owner gets nothing on a member's bot.
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.archive_bot(pg_temp.bot('member-2-release'))$$, '42501', null,
  'a workspace owner cannot archive a member''s bot');
select throws_ok($$select public.unarchive_bot(pg_temp.bot('member-2-release'))$$, '42501', null,
  'or unarchive it');
reset role;

-- ===========================================================================
-- archive_bot / unarchive_bot
-- ===========================================================================
-- Member 2 talks to their second bot: one turn running, one queued.
select pg_temp.login(2);
set local role authenticated;
select public.post_bot_message(pg_temp.bot('member-2-release'), 'First', pg_temp.id(1201));
reset role;
select pg_temp.as_service();
set local role service_role;
create temp table claimed on commit drop as select * from public.claim_bot_turn();
reset role;
select pg_temp.login(2);
set local role authenticated;
select public.post_bot_message(pg_temp.bot('member-2-release'), 'Second', pg_temp.id(1202));
select is(array(select status::text from public.bot_turns where bot_id = pg_temp.bot('member-2-release') order by queued_at),
  array['running', 'queued'], 'fixture: one running and one queued turn');
select throws_ok($$select public.archive_bot((public.ensure_my_bot(pg_temp.id(101))).id)$$, 'PT403',
  'The default bot cannot be archived.', 'the default bot cannot be archived');
select is(public.archive_bot(pg_temp.bot('member-2-release')),
  jsonb_build_object('id', pg_temp.bot('member-2-release'), 'status', 'archived', 'canceled_turns', 2),
  'the owner archives the bot and both turns are canceled');
select ok(bool_and(status = 'canceled' and error_code = 'bot_archived' and finished_at is not null
    and error_detail = 'The bot was archived before it finished this reply.'),
  'as bot_archived, with a fixed detail')
from public.bot_turns where bot_id = pg_temp.bot('member-2-release');
select is(public.archive_bot(pg_temp.bot('member-2-release')),
  jsonb_build_object('id', pg_temp.bot('member-2-release'), 'status', 'archived', 'canceled_turns', 0),
  'archiving again is a no-op');
select throws_ok($$select public.post_bot_message(pg_temp.bot('member-2-release'), 'Third', pg_temp.id(1203))$$,
  'P0003', 'Bot is archived.', 'an archived bot takes no messages');
select is((select count(*)::integer from public.bot_messages where bot_id = pg_temp.bot('member-2-release')), 2,
  'and keeps its conversation');
reset role;

-- The worker that held the running turn loses its fence.
select pg_temp.as_service();
set local role service_role;
select is(public.heartbeat_bot_turn(c.turn_id, c.attempt_id, c.lease_id), null,
  'the running attempt''s heartbeat answers null')
from claimed c;
select throws_ok(format($$select public.append_bot_turn_message(%L, %L, %L, %L, 'bot', 'message', 'Late answer', '{}')$$,
    c.turn_id, c.attempt_id, c.lease_id, pg_temp.id(1299)),
  'PT409', 'Bot turn lease is no longer held.', 'its append is refused')
from claimed c;
select is(public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 10, 5, 0.01), false,
  'and it cannot finish the turn')
from claimed c;
select is((select count(*)::integer from public.claim_bot_turn()), 0, 'nothing of the archived bot is claimed');
reset role;

select pg_temp.login(2);
set local role authenticated;
select is(public.unarchive_bot(pg_temp.bot('member-2-release')),
  jsonb_build_object('id', pg_temp.bot('member-2-release'), 'status', 'active'), 'the owner unarchives the bot');
select is(public.unarchive_bot(pg_temp.bot('member-2-release')),
  jsonb_build_object('id', pg_temp.bot('member-2-release'), 'status', 'active'), 'unarchiving again is a no-op');
select ok(bool_and(status = 'canceled'), 'the canceled turns stay canceled')
from public.bot_turns where bot_id = pg_temp.bot('member-2-release');
select is((public.post_bot_message(pg_temp.bot('member-2-release'), 'Again', pg_temp.id(1204))).author::text, 'user',
  'and the owner can send again');
reset role;

-- A deactivated owner gets nothing; a deleting workspace refuses unarchive.
select pg_temp.login(5);
set local role authenticated;
insert into named_bots select 'member-5', (public.create_bot(pg_temp.id(101), 'Fives', '', pg_temp.id(1301))).id;
select public.archive_bot(pg_temp.bot('member-5'));
reset role;
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(101);
select pg_temp.login(5);
set local role authenticated;
select throws_ok($$select public.unarchive_bot(pg_temp.bot('member-5'))$$, 'P0010', null,
  'a workspace being deleted refuses unarchive');
select throws_ok($$select public.rename_bot(pg_temp.bot('member-5'), 'Sixes')$$, 'P0003', null,
  'rename checks archived first');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(101);
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.login(5);
set local role authenticated;
select throws_ok($$select public.unarchive_bot(pg_temp.bot('member-5'))$$, '42501', 'Bot is unavailable.',
  'a deactivated owner cannot unarchive');
select throws_ok($$select public.archive_bot(pg_temp.bot('member-5'))$$, '42501', 'Bot is unavailable.',
  'or archive');
select throws_ok($$select public.rename_bot(pg_temp.bot('member-5'), 'Sixes')$$, '42501', 'Bot is unavailable.',
  'or rename');
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101))), 0, 'or list');
reset role;

-- ===========================================================================
-- list_my_bots and unread across bots
-- ===========================================================================
-- Member 2: Wallie gets a final notice (unread), the second bot a notice that
-- does not count.
select pg_temp.as_service();
select internal.append_bot_message(b, null, pg_temp.id(1401), 'system', 'notice', 'Final', '{"final": true}')
from public.bots b where b.id = (select id from public.bots where owner_member_id = pg_temp.id(2) and is_default);
select internal.append_bot_message(b, null, pg_temp.id(1402), 'system', 'notice', 'Step', '{}')
from public.bots b where b.id = pg_temp.bot('member-2-release');
reset role;
select pg_temp.login(2);
set local role authenticated;
select is(array(select row(l.name, l.is_default, l.status::text, l.unread)::text from public.list_my_bots(pg_temp.id(101)) l),
  array[row('Wallie', true, 'active', 1)::text, row('Release manager', false, 'active', 0)::text],
  'the owner lists their bots, the default first, each with its own unread count');
select ok((select bool_and(l.last_activity_at is not null and l.last_message_sequence >= l.last_read_sequence)
    from public.list_my_bots(pg_temp.id(101)) l), 'with the time of the newest message');
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(102))), 0,
  'nothing in a workspace the caller is not a member of');
select is((select count(*)::integer from public.list_my_bots(null)), 0, 'nothing for a null workspace');
select is((select unread from public.my_bot_unread(pg_temp.id(101))), 1,
  'my_bot_unread, kept for older clients, still answers the default bot');
select public.mark_bot_read(id, last_message_sequence) from public.bots where is_default;
select is(array(select l.unread from public.list_my_bots(pg_temp.id(101)) l), array[0, 0],
  'marking one bot read leaves the other''s count alone');
reset role;

select pg_temp.login(1);
set local role authenticated;
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101))), 11,
  'member 1 lists their 11 bots in W1, archived included');
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101)) where status = 'archived'), 1,
  'one of them archived');
select ok(not exists (select 1 from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id in (pg_temp.bot('member-2-release'), pg_temp.bot('w2-release'))),
  'and none of another member''s bots or their own bots in another workspace');
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(102))), 2,
  'in W2 they list the two bots of their membership there');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101))), 0, 'nothing without a user id');
reset role;

-- ===========================================================================
-- Session-event notices reach the default bot only
-- ===========================================================================
create temp table fixture_factory as
select factory.id from public.factories factory where factory.workspace_id = pg_temp.id(101) and factory.slug = 'default';
select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name)
values (pg_temp.id(201), pg_temp.id(101), (select id from fixture_factory), 'Management pipeline');
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve)
values (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'build', 'Build', true);
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  creator_member_id)
values
  (pg_temp.id(301), pg_temp.id(101), (select id from fixture_factory), 501, 'Notice review', 'p', pg_temp.id(201),
    pg_temp.id(211), pg_temp.id(1)),
  (pg_temp.id(302), pg_temp.id(101), (select id from fixture_factory), 502, 'Notice done', 'p', pg_temp.id(201),
    pg_temp.id(211), pg_temp.id(2));
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
values (pg_temp.id(301), pg_temp.id(101), pg_temp.id(211)), (pg_temp.id(302), pg_temp.id(101), pg_temp.id(211));
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
values (pg_temp.id(401), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'build', 1, to_jsonb('Artifact'::text));
delete from internal.bot_session_events;
update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.id(401),
  current_artifact_version = 1
where id = pg_temp.id(301);
update public.sessions set phase_status = 'approved' where id = pg_temp.id(302);
set local role service_role;
select is((public.drain_bot_session_events(100)->>'events')::integer, 2, 'the review and the approval drain');
reset role;

create function pg_temp.notices(member_id uuid) returns text[] language sql as $$
  select coalesce(array_agg(bot.name || ':' || (m.payload->>'event') order by bot.is_default desc, bot.name, m.sequence), '{}')
  from public.bot_messages m join public.bots bot on bot.id = m.bot_id
  where bot.owner_member_id = member_id and m.payload->>'code' = 'session_event'
$$;
select is(pg_temp.notices(pg_temp.id(1)), array['Wallie:review_ready'],
  'the review reaches member 1''s default bot only, not their ten other bots');
select is(pg_temp.notices(pg_temp.id(2)), array['Wallie:review_ready', 'Wallie:session_done'],
  'member 2''s review and done notices reach Wallie, not the Release manager bot');
select is(pg_temp.notices(pg_temp.id(3)), array['Wallie:review_ready'], 'member 3 likewise');
select is((select count(*)::integer from public.bot_messages m join public.bots bot on bot.id = m.bot_id
    where not bot.is_default and m.payload->>'code' = 'session_event'), 0,
  'no non-default bot received a session-event notice');

-- Archiving the default bot directly (no RPC allows it) still stops notices,
-- and they never fall over to another bot.
update public.bots set status = 'archived' where id = pg_temp.bot('wallie-1');
update public.sessions set phase_status = 'approved' where id = pg_temp.id(301);
set local role service_role;
select is((public.drain_bot_session_events(100)->>'notices')::integer, 0,
  'with the default bot archived, member 1 gets no notice at all');
reset role;
select is(pg_temp.notices(pg_temp.id(1)), array['Wallie:review_ready'], 'not even on another of their bots');

select * from finish();
rollback;
