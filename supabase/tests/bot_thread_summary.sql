-- Bot thread summary (migration 20261220204500_bot_thread_summary,
-- docs/architecture/bots.md, "Thread summary"): a bot's rolling summary of
-- its older conversation. Covers grants and RLS (the owner reads; other
-- members, admins, other workspaces and a deactivated owner do not), the
-- bound and text rules, get_bot_thread_summary and save_bot_thread_summary
-- under the lease fence (lost lease, expired lease, revoked owner, archived
-- bot), replay and P0005, the expected revision, never moving backwards, a
-- covered sequence past the thread, clear_bot_thread_summary (owner only,
-- repeat-safe, archived bot, a summary being written refused afterwards),
-- and the cascades.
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

-- ===========================================================================
-- Fixture
-- ===========================================================================
-- W1 (101): 1 owner, 3 member, 5 member (deactivated later), 6 admin.
-- W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-summary-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-summary-one', 'Bot summary one'),
  (pg_temp.id(102), 'bot-summary-two', 'Bot summary two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One'),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true, 'Member Three'),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true, null),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, null),
  (pg_temp.id(6), pg_temp.id(101), pg_temp.id(6), 'human', 'admin', true, null);

create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role, authenticated;
create function pg_temp.post_and_claim(n integer, ws integer, label text) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  perform public.post_bot_message((public.ensure_my_bot(pg_temp.id(ws))).id, 'What happened last week?',
    gen_random_uuid());
  reset role;
  perform pg_temp.as_service();
  set local role service_role;
  insert into claims select label, * from public.claim_bot_turn();
  reset role;
end;
$$;
select pg_temp.post_and_claim(1, 101, 'owner');
select pg_temp.post_and_claim(3, 101, 'member');
select pg_temp.post_and_claim(4, 102, 'foreign');
select pg_temp.post_and_claim(5, 101, 'revoked');
select pg_temp.login(6);
set local role authenticated;
select ok((public.ensure_my_bot(pg_temp.id(101))).id is not null, 'fixture: the admin has a bot of their own');
reset role;
select is((select count(*)::integer from claims where turn_id is not null), 4, 'fixture: each bot has a claimed turn');
create temp table bot_ids as select label, bot_id from claims;
grant select on bot_ids to authenticated;

-- Four more messages in the owner's and the member's threads: sequences 1–5.
select pg_temp.as_service();
set local role service_role;
select ok(count(*) = 8, 'fixture: four answers in each of two threads')
from claims c cross join generate_series(1, 4) n
cross join lateral public.append_bot_turn_message(c.turn_id, c.attempt_id, c.lease_id, gen_random_uuid(),
  'bot', 'tool_step', 'Read session #' || n, '{}'::jsonb)
where c.label in ('owner', 'member');
reset role;
select is((select last_message_sequence from public.bots where id = (select bot_id from bot_ids where label = 'owner')),
  5, 'fixture: the owner''s thread has five messages');

create function pg_temp.save(label text, step integer, expected integer, covers integer, summary text)
returns jsonb language sql as $$
  select public.save_bot_thread_summary(c.turn_id, c.attempt_id, c.lease_id, $2, $3, $4, $5)
  from claims c where c.label = $1
$$;
create function pg_temp.read(label text) returns jsonb language sql as $$
  select public.get_bot_thread_summary(c.turn_id, c.attempt_id, c.lease_id) from claims c where c.label = $1
$$;
create function pg_temp.stored(label text) returns public.bot_thread_summaries language sql as $$
  select s.* from public.bot_thread_summaries s join claims c on c.bot_id = s.bot_id where c.label = $1
$$;
create function pg_temp.rows(label text) returns integer language sql as $$
  select count(*)::integer from public.bot_thread_summaries s join claims c on c.bot_id = s.bot_id where c.label = $1
$$;

-- ===========================================================================
-- Grants, RLS and limits
-- ===========================================================================
select ok(bool_and(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')),
  'only the service role reads and saves a summary for a turn')
from unnest(array['public.get_bot_thread_summary(uuid,uuid,uuid)',
  'public.save_bot_thread_summary(uuid,uuid,uuid,integer,integer,integer,text)']) signature;
select ok(has_function_privilege('authenticated', 'public.clear_bot_thread_summary(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.clear_bot_thread_summary(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.clear_bot_thread_summary(uuid)', 'EXECUTE'),
  'only a signed-in member clears a summary');
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'the summary RPCs are security definer with an empty search_path')
from pg_proc proc
where proc.oid in ('public.get_bot_thread_summary(uuid,uuid,uuid)'::regprocedure,
  'public.save_bot_thread_summary(uuid,uuid,uuid,integer,integer,integer,text)'::regprocedure,
  'public.clear_bot_thread_summary(uuid)'::regprocedure);
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the summary helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['internal.bot_thread_summary_limits()', 'internal.bot_thread_summary_problem(text)',
  'internal.bot_thread_summary_state(uuid)']) signature;
select ok((select relrowsecurity from pg_class where oid = 'public.bot_thread_summaries'::regclass),
  'bot_thread_summaries has RLS on');
select ok(bool_and(not has_table_privilege(role, 'public.bot_thread_summaries', privilege)),
  'no role writes bot_thread_summaries directly')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(has_table_privilege('authenticated', 'public.bot_thread_summaries', 'SELECT')
    and not has_table_privilege('anon', 'public.bot_thread_summaries', 'SELECT'),
  'members read a summary through RLS; anon reads nothing');
select is((select l.max_chars from internal.bot_thread_summary_limits() l), 2000,
  'a summary is at most 2,000 code points (BOT_THREAD_SUMMARY_LIMITS)');

-- ===========================================================================
-- Text rules
-- ===========================================================================
select is(internal.bot_thread_summary_problem(value), expected, why)
from (values
  ('The member reviews the payments factory.', null, 'a plain sentence is a summary'),
  (E'- Wants short answers.\n- Asked about #12.', null, 'a short list on several lines is allowed'),
  (E'Tabbed\tline', null, 'a tab is allowed'),
  (repeat('é', 2000), null, '2,000 code points is the limit'),
  (repeat('é', 2001), 'too_long', 'one more is too long'),
  ('', 'empty', 'empty'),
  (E' \n ', 'empty', 'only whitespace is empty'),
  (' Leading space', 'untrimmed', 'leading whitespace'),
  (E'Trailing newline\n', 'untrimmed', 'trailing whitespace'),
  (E'Bell\u0007 inside', 'control_characters', 'a control character other than newline and tab'),
  (E'Carriage\rreturn', 'control_characters', 'a carriage return'),
  (E'Zero\u200bwidth', 'invisible_characters', 'a zero-width space'),
  (E'Bidi \u202e override', 'invisible_characters', 'a bidirectional override')
) cases(value, expected, why);

-- ===========================================================================
-- Reading and saving under the lease
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select is(pg_temp.read('owner'),
  '{"summary":null,"covers_through_sequence":0,"revision":0,"written_at":null}'::jsonb,
  'a bot without a summary reads as none, at revision 0');
select throws_ok(format($$select public.get_bot_thread_summary(%L, %L, gen_random_uuid())$$,
    c.turn_id, c.attempt_id),
  'PT409', 'Bot turn lease is no longer held.', 'reading needs the live lease')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, gen_random_uuid(), 2, 0, 1, 'x')$$,
    c.turn_id, c.attempt_id),
  'PT409', 'Bot turn lease is no longer held.', 'saving needs the live lease')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 0, 1, null)$$,
    c.turn_id, c.attempt_id, c.lease_id),
  '22023', null, 'a summary is required')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 0, 0, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  '22023', null, 'the covered sequence is at least 1')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, -1, 0, 1, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  '22023', null, 'the step is not negative')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 0, 6, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  '22023', 'The covered sequence is past the bot''s newest message.', 'a summary cannot cover messages that do not exist')
from claims c where c.label = 'owner';

select is(pg_temp.save('owner', 2, 0, 1, repeat('é', 2001)),
  '{"status":"refused","code":"invalid_summary","reason":"summary_too_long","limit":2000}'::jsonb,
  'an overlong summary is refused with the limit');
select is(pg_temp.save('owner', 2, 0, 1, E'Zero\u200bwidth')->>'reason', 'summary_invisible_characters',
  'a summary with invisible characters is refused');
select is(pg_temp.save('owner', 2, 0, 1, ' untrimmed')->>'reason', 'summary_untrimmed',
  'an untrimmed summary is refused');
select is(pg_temp.rows('owner'), 0, 'refusals write nothing');

select is(pg_temp.save('owner', 2, 0, 3, E'- Asked about the payments factory.\n- Prefers short answers.'),
  '{"status":"saved","replayed":false,"revision":1,"covers_through_sequence":3}'::jsonb,
  'the first summary is saved at revision 1');
select is((select row(s.covers_through_sequence, s.revision, s.step, s.turn_id = c.turn_id, s.written_at is not null,
    s.workspace_id = c.workspace_id)::text
    from public.bot_thread_summaries s join claims c on c.bot_id = s.bot_id where c.label = 'owner'),
  '(3,1,2,t,t,t)', 'with what it covers, its revision, the turn and step that wrote it, and when');
select is(pg_temp.read('owner') - 'written_at',
  jsonb_build_object('summary', E'- Asked about the payments factory.\n- Prefers short answers.',
    'covers_through_sequence', 3, 'revision', 1),
  'the next read returns it');
select is(pg_temp.save('owner', 2, 0, 3, E'- Asked about the payments factory.\n- Prefers short answers.'),
  '{"status":"saved","replayed":true,"revision":1,"covers_through_sequence":3}'::jsonb,
  'repeating the same step and input is a replay');
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 0, 3, 'Something else')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  'P0005', 'This summary step was already used for different input.', 'the same step with another text is P0005')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 0, 4, %L)$$,
    c.turn_id, c.attempt_id, c.lease_id, E'- Asked about the payments factory.\n- Prefers short answers.'),
  'P0005', 'This summary step was already used for different input.', 'and with another covered sequence')
from claims c where c.label = 'owner';

select is(pg_temp.save('owner', 3, 0, 5, 'Older state'),
  '{"status":"refused","code":"stale","revision":1,"covers_through_sequence":3}'::jsonb,
  'a summary computed from an older revision is refused as stale');
select is(pg_temp.save('owner', 3, 1, 2, 'Backwards'),
  '{"status":"refused","code":"not_forward","revision":1,"covers_through_sequence":3}'::jsonb,
  'a summary never moves backwards');
select is(pg_temp.save('owner', 3, 1, 3, 'Same place')->>'code', 'not_forward',
  'nor stays where it is under a new step');
select is(pg_temp.save('owner', 3, 1, 5, 'The member asked about payments; wants short answers.'),
  '{"status":"saved","replayed":false,"revision":2,"covers_through_sequence":5}'::jsonb,
  'a later step moves it forward and replaces the text');
select is((pg_temp.stored('owner')).body, 'The member asked about payments; wants short answers.',
  'the stored text is replaced, not appended');

-- Expired lease: the fence refuses even with the right ids.
reset role;
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claims where label = 'member');
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 0, 1, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'an expired lease cannot save')
from claims c where c.label = 'member';
reset role;
update public.bot_turns set lease_expires_at = clock_timestamp() + interval '90 seconds'
where id = (select turn_id from claims where label = 'member');
select pg_temp.as_service();
set local role service_role;
select is(pg_temp.save('member', 1, 0, 5, 'The member''s own summary.')->>'status', 'saved',
  'fixture: the member''s bot has a summary');
select is(pg_temp.save('foreign', 1, 0, 1, 'Another workspace''s summary.')->>'status', 'saved',
  'fixture: the foreign bot has a summary');
select is(pg_temp.save('revoked', 1, 0, 1, 'A summary before deactivation.')->>'status', 'saved',
  'fixture: the soon deactivated member''s bot has a summary');
reset role;

-- ===========================================================================
-- Revoked owner and archived bot
-- ===========================================================================
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 2, 1, 1, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  '42501', 'The bot''s owner no longer has access.', 'an inactive owner''s bot cannot save a summary')
from claims c where c.label = 'revoked';
select throws_ok(format($$select public.get_bot_thread_summary(%L, %L, %L)$$, c.turn_id, c.attempt_id, c.lease_id),
  '42501', 'The bot''s owner no longer has access.', 'nor read it')
from claims c where c.label = 'revoked';
reset role;

-- ===========================================================================
-- Reading through RLS: owner only
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is((select count(*)::integer from public.bot_thread_summaries), 1,
  'the owner reads their own bot''s summary, and only that');
select is((select body from public.bot_thread_summaries), 'The member asked about payments; wants short answers.',
  'with its text');
reset role;
select pg_temp.login(3);
set local role authenticated;
select is((select count(*)::integer from public.bot_thread_summaries
    where bot_id = (select bot_id from bot_ids where label = 'owner')), 0, 'another member cannot read it');
reset role;
select pg_temp.login(6);
set local role authenticated;
select is((select count(*)::integer from public.bot_thread_summaries), 0,
  'a workspace admin reads no one else''s summary');
reset role;
select pg_temp.login(4);
set local role authenticated;
select is((select count(*)::integer from public.bot_thread_summaries
    where bot_id <> (select bot_id from bot_ids where label = 'foreign')), 0,
  'a member of another workspace reads only their own');
reset role;
select pg_temp.login(5);
set local role authenticated;
select is((select count(*)::integer from public.bot_thread_summaries), 0, 'a deactivated member reads nothing');
reset role;

-- ===========================================================================
-- clear_bot_thread_summary
-- ===========================================================================
select pg_temp.login(3);
set local role authenticated;
select throws_ok(format($$select public.clear_bot_thread_summary(%L)$$, (select bot_id from bot_ids where label = 'owner')),
  '42501', 'Bot is unavailable.', 'another member cannot clear the owner''s summary');
reset role;
select pg_temp.login(6);
set local role authenticated;
select throws_ok(format($$select public.clear_bot_thread_summary(%L)$$, (select bot_id from bot_ids where label = 'owner')),
  '42501', 'Bot is unavailable.', 'nor can a workspace admin');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format($$select public.clear_bot_thread_summary(%L)$$, (select bot_id from bot_ids where label = 'owner')),
  '42501', 'Bot is unavailable.', 'nor a member of another workspace');
reset role;
select pg_temp.login(5);
set local role authenticated;
select throws_ok(format($$select public.clear_bot_thread_summary(%L)$$, (select bot_id from bot_ids where label = 'revoked')),
  '42501', 'Bot is unavailable.', 'nor a deactivated owner');
select throws_ok($$select public.clear_bot_thread_summary(null)$$, '42501', 'Bot is unavailable.', 'nor a null bot');
reset role;
select is((pg_temp.stored('owner')).revision, 2, 'nothing was cleared by others');

select pg_temp.login(1);
set local role authenticated;
select is(public.clear_bot_thread_summary((select bot_id from bot_ids where label = 'owner')),
  '{"status":"cleared","revision":3}'::jsonb, 'the owner clears the summary');
select is(public.clear_bot_thread_summary((select bot_id from bot_ids where label = 'owner')),
  '{"status":"already_clear","revision":3}'::jsonb, 'clearing again changes nothing');
select is((select count(*)::integer from public.bot_thread_summaries where body is not null), 0,
  'the owner reads no summary text any more');
reset role;
select is((select row(s.body, s.covers_through_sequence, s.revision, s.turn_id, s.step, s.written_at,
    s.cleared_at is not null)::text from public.bot_thread_summaries s
    where s.bot_id = (select bot_id from bot_ids where label = 'owner')),
  '(,0,3,,,,t)', 'clearing removes the text and what it covered, and moves the revision on');
select is((select last_message_sequence from public.bots where id = (select bot_id from bot_ids where label = 'owner')),
  5, 'the thread itself is untouched: no message appended');
select is((select count(*)::integer from public.bot_turns t join claims c on c.bot_id = t.bot_id
    where c.label = 'owner' and t.status = 'queued'), 0, 'clearing queues no turn');

select pg_temp.as_service();
set local role service_role;
select is(pg_temp.save('owner', 4, 2, 5, 'Written from the summary before the clear.'),
  '{"status":"refused","code":"stale","revision":3,"covers_through_sequence":0}'::jsonb,
  'a summary computed before the clear is refused');
select is(pg_temp.read('owner') - 'written_at',
  '{"summary":null,"covers_through_sequence":0,"revision":3}'::jsonb, 'the turn reads no summary');
select is(pg_temp.save('owner', 4, 3, 2, 'Starting again from the oldest messages.'),
  '{"status":"saved","replayed":false,"revision":4,"covers_through_sequence":2}'::jsonb,
  'the next summary starts from nothing, so it may cover less than before');
reset role;

select pg_temp.login(6);
set local role authenticated;
select is(public.clear_bot_thread_summary((select id from public.bots where owner_member_id = pg_temp.id(6))),
  '{"status":"already_clear","revision":0}'::jsonb, 'a bot that never had a summary is already clear');
reset role;

-- Archived bot: the turn's fence refuses; the owner can still clear.
update public.bots set status = 'archived' where id = (select bot_id from bot_ids where label = 'owner');
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 5, 4, 5, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  '42501', 'The bot''s owner no longer has access.', 'an archived bot takes no summary')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.get_bot_thread_summary(%L, %L, %L)$$, c.turn_id, c.attempt_id, c.lease_id),
  '42501', 'The bot''s owner no longer has access.', 'and a turn of it reads none')
from claims c where c.label = 'owner';
reset role;
select pg_temp.login(1);
set local role authenticated;
select is(public.clear_bot_thread_summary((select bot_id from bot_ids where label = 'owner'))->>'status', 'cleared',
  'the owner clears an archived bot''s summary');
reset role;

-- archive_bot cancels the running turn, which then loses its lease.
select pg_temp.login(3);
set local role authenticated;
select ok((public.create_bot(pg_temp.id(101), 'Research', '', pg_temp.id(900))).id is not null,
  'fixture: the member has a second bot');
select ok((public.post_bot_message((select id from public.bots where name = 'Research'), 'Hello',
  gen_random_uuid())).id is not null, 'fixture: a message to it queues a turn');
reset role;
select pg_temp.as_service();
set local role service_role;
insert into claims select 'second', * from public.claim_bot_turn();
reset role;
select is((select bot_id from claims where label = 'second'), (select id from public.bots where name = 'Research'),
  'fixture: the second bot''s turn is claimed');
select pg_temp.login(3);
set local role authenticated;
select is(public.archive_bot((select id from public.bots where name = 'Research'))->>'status', 'archived',
  'fixture: the member archives it');
reset role;
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.save_bot_thread_summary(%L, %L, %L, 1, 0, 1, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'a turn canceled by archiving cannot save')
from claims c where c.label = 'second';
reset role;

-- ===========================================================================
-- Cascade
-- ===========================================================================
select is(pg_temp.rows('member'), 1, 'fixture: the member''s bot has a summary');
delete from public.bots where id = (select bot_id from bot_ids where label = 'member');
select is(pg_temp.rows('member'), 0, 'deleting a bot deletes its summary');
select is(pg_temp.rows('foreign'), 1, 'fixture: the foreign bot has a summary');
delete from public.workspace_members where id = pg_temp.id(4);
select is(pg_temp.rows('foreign'), 0, 'and so does deleting its owner''s membership');

select * from finish();
rollback;
