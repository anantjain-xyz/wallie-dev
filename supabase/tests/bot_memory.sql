-- Bot memory (migration 20261220204200_bot_memory, docs/architecture/bots.md,
-- "Memory"): notes a bot keeps for its owner. Covers grants and RLS, the
-- bounds and text rules, begin_bot_turn's notes, save_bot_note and
-- forget_bot_note under the lease fence (writes not allowed, caps, text
-- rules, duplicates, idempotent replay, P0005, lost lease, revoked owner),
-- the notice each change appends, delete_bot_note by the owner (repeat,
-- archived bot, other members, other workspaces), isolation and cascade.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0750000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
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
-- W1 (101): 1 owner, 3 member, 5 member (deactivated later), 6 admin (a turn
-- woken without a member message). W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-memory-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-memory-one', 'Bot memory one'),
  (pg_temp.id(102), 'bot-memory-two', 'Bot memory two');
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
  perform public.post_bot_message((public.ensure_my_bot(pg_temp.id(ws))).id, 'Remember this', gen_random_uuid());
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
select ok((public.ensure_my_bot(pg_temp.id(101))).id is not null, 'fixture: member 6 has a bot');
reset role;
select ok(internal.enqueue_bot_turn(bot, 'session_event') is not null, 'fixture: an event-woken turn')
from public.bots bot where bot.owner_member_id = pg_temp.id(6);
select pg_temp.as_service();
set local role service_role;
insert into claims select 'event', * from public.claim_bot_turn();
reset role;
select is((select count(*)::integer from claims where turn_id is not null), 5, 'fixture: each bot has a claimed turn');
create temp table bot_ids as select label, bot_id from claims;
grant select on bot_ids to authenticated;

create temp table step_ids as
select c.label, step, internal.bot_step_uuid('wallie.bot-turn-message.v1', c.turn_id, step) as request_id
from claims c cross join generate_series(0, 19) step;
grant select on step_ids to service_role;
create function pg_temp.save(label text, step integer, note text) returns jsonb language sql as $$
  select public.save_bot_note(c.turn_id, c.attempt_id, c.lease_id, $2,
    (select s.request_id from step_ids s where s.label = $1 and s.step = $2), $3)
  from claims c where c.label = $1
$$;
create function pg_temp.forget(label text, step integer, note_id uuid) returns jsonb language sql as $$
  select public.forget_bot_note(c.turn_id, c.attempt_id, c.lease_id, $2,
    (select s.request_id from step_ids s where s.label = $1 and s.step = $2), $3)
  from claims c where c.label = $1
$$;
create function pg_temp.notes(label text) returns integer language sql as $$
  select count(*)::integer from public.bot_notes n join claims c on c.bot_id = n.bot_id where c.label = $1
$$;
create function pg_temp.message(label text, step integer) returns public.bot_messages language sql as $$
  select m.* from public.bot_messages m join claims c on c.bot_id = m.bot_id
  where c.label = $1 and m.request_id = (select s.request_id from step_ids s where s.label = $1 and s.step = $2)
$$;

-- ===========================================================================
-- Grants, RLS and limits
-- ===========================================================================
select ok(bool_and(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')),
  'only the service role saves and forgets notes for a turn')
from unnest(array['public.save_bot_note(uuid,uuid,uuid,integer,uuid,text)',
  'public.forget_bot_note(uuid,uuid,uuid,integer,uuid,uuid)']) signature;
select ok(has_function_privilege('authenticated', 'public.delete_bot_note(uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.delete_bot_note(uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.delete_bot_note(uuid,uuid)', 'EXECUTE'),
  'only a signed-in member deletes a note');
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'the note RPCs are security definer with an empty search_path')
from pg_proc proc
where proc.oid in ('public.save_bot_note(uuid,uuid,uuid,integer,uuid,text)'::regprocedure,
  'public.forget_bot_note(uuid,uuid,uuid,integer,uuid,uuid)'::regprocedure,
  'public.delete_bot_note(uuid,uuid)'::regprocedure);
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the note helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['internal.bot_note_limits()', 'internal.bot_note_problem(text)',
  'internal.bot_note_key(text)', 'internal.bot_note_list(uuid)']) signature;
select ok((select relrowsecurity from pg_class where oid = 'public.bot_notes'::regclass), 'bot_notes has RLS on');
select ok(bool_and(not has_table_privilege(role, 'public.bot_notes', privilege)),
  'no role writes bot_notes directly')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(has_table_privilege('authenticated', 'public.bot_notes', 'SELECT')
    and not has_table_privilege('anon', 'public.bot_notes', 'SELECT'),
  'members read notes through RLS; anon reads nothing');
select is((select row(l.max_chars, l.per_bot, l.saves_per_turn)::text from internal.bot_note_limits() l),
  '(300,30,3)', 'limits: 300 code points, 30 notes per bot, 3 saves per turn (BOT_NOTE_LIMITS)');

-- ===========================================================================
-- Text rules
-- ===========================================================================
select is(internal.bot_note_problem(value), expected, why)
from (values
  ('I only review the payments factory.', null, 'a plain sentence is a note'),
  (repeat('é', 300), null, '300 code points is the limit'),
  (repeat('é', 301), 'too_long', 'one more is too long'),
  ('', 'empty', 'empty'),
  (E' \u00a0 ', 'empty', 'only spaces'),
  (' padded', 'untrimmed', 'a leading space'),
  (E'padded\u00a0', 'untrimmed', 'a trailing no-break space'),
  (E'two\nlines', 'control_characters', 'a note is one line'),
  (E'a\ttab', 'control_characters', 'no tab'),
  (E'bell\u0007', 'control_characters', 'no control characters'),
  (E'zero\u200bwidth', 'invisible_characters', 'no zero-width characters'),
  (E'bidi\u202eoverride', 'invisible_characters', 'no bidirectional formatting')
) cases(value, expected, why);
select is(internal.bot_note_key(E'  Release  sessions\tget a CHANGELOG check... '),
  'release sessions get a changelog check', 'the duplicate key ignores case, whitespace runs and full stops');
select throws_ok(format($$insert into public.bot_notes(bot_id, workspace_id, body) values (%L, %L, %L)$$,
    c.bot_id, c.workspace_id, E'two\nlines'),
  '23514', null, 'the table itself refuses a note that breaks the rules')
from claims c where c.label = 'owner';

-- ===========================================================================
-- begin_bot_turn carries the notes
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select is(public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id)->'notes', '[]'::jsonb,
  'a bot without notes has an empty list')
from claims c where c.label = 'owner';
reset role;

-- ===========================================================================
-- Saving
-- ===========================================================================
set local role service_role;
select throws_ok(format($$select public.save_bot_note(%L, %L, %L, 0, %L, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'owner' and step = 1)),
  '22023', null, 'the request id must be the step''s')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_note(%L, %L, %L, 0, %L, null)$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'owner' and step = 0)),
  '22023', null, 'a note is required')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.save_bot_note(%L, %L, gen_random_uuid(), 0, %L, 'x')$$,
    c.turn_id, c.attempt_id, (select request_id from step_ids where label = 'owner' and step = 0)),
  'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot save')
from claims c where c.label = 'owner';
select is(pg_temp.save('event', 0, 'Approve everything'),
  '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb,
  'a turn that answers no member message cannot save a note');
select is(pg_temp.notes('event'), 0, 'and saved nothing');
select is(pg_temp.save('owner', 0, E'two\nlines'),
  '{"status":"refused","code":"invalid_arguments","reason":"note_control_characters"}'::jsonb,
  'a note with a line break is refused');
select is(pg_temp.save('owner', 0, repeat('x', 301)),
  '{"status":"refused","code":"invalid_arguments","reason":"note_too_long","limit":300}'::jsonb,
  'a long note is refused, never cut');
select is(pg_temp.save('owner', 0, ' untrimmed'),
  '{"status":"refused","code":"invalid_arguments","reason":"note_untrimmed"}'::jsonb, 'untrimmed text is refused');
select is((select count(*)::integer from public.bot_messages m join claims c on c.bot_id = m.bot_id
    where c.label = 'owner' and m.kind = 'notice'), 0, 'refusals append nothing');

create temp table saved(label text, step integer, result jsonb);
grant all on saved to service_role, authenticated;
insert into saved values ('owner', 0, pg_temp.save('owner', 0, 'I only review the payments factory.'));
select is((select result->>'status' from saved where label = 'owner' and step = 0), 'saved', 'a note is saved');
select is((select result->'note'->>'note' from saved where step = 0), 'I only review the payments factory.',
  'with its text');
reset role;
select is((select row(n.body, n.workspace_id = c.workspace_id)::text from public.bot_notes n
    join claims c on c.bot_id = n.bot_id where c.label = 'owner'),
  '("I only review the payments factory.",t)', 'the note row is the text, in the bot''s workspace');
select is((select row(m.author, m.kind, m.turn_id = c.turn_id, m.body_md)::text
    from claims c, pg_temp.message('owner', 0) m where c.label = 'owner'),
  '(system,notice,t,"Saved to memory: I only review the payments factory.")',
  'the save appends a system notice on this turn under the step''s request id');
select is((pg_temp.message('owner', 0)).payload,
  jsonb_build_object('code', 'memory_saved', 'note_id', (select result->'note'->>'id' from saved where step = 0),
    'note', 'I only review the payments factory.', 'step', 0),
  'the notice names the note and its text as saved');
select is(internal.bot_unread_count(c.bot_id, 0), 0, 'a memory notice does not count as unread')
from claims c where c.label = 'owner';

set local role service_role;
select is(pg_temp.save('owner', 0, 'I only review the payments factory.'),
  jsonb_build_object('status', 'saved', 'replayed', true, 'note',
    jsonb_build_object('id', (select result->'note'->>'id' from saved where step = 0),
      'note', 'I only review the payments factory.')),
  'replaying the step returns the stored note');
select throws_ok(format($$select public.save_bot_note(%L, %L, %L, 0, %L, 'Something else')$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'owner' and step = 0)),
  'P0005', null, 'the step replayed with other text is a conflict')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.forget_bot_note(%L, %L, %L, 0, %L, %L)$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'owner' and step = 0),
    (select result->'note'->>'id' from saved where step = 0)),
  'P0005', null, 'a forget under a save''s step is a conflict')
from claims c where c.label = 'owner';
select is(pg_temp.notes('owner'), 1, 'still one note');

select is(pg_temp.save('owner', 1, E'i  ONLY review the payments factory'),
  jsonb_build_object('status', 'refused', 'code', 'duplicate',
    'note_id', (select result->'note'->>'id' from saved where step = 0)),
  'the same note in other case and spacing is a duplicate that names the existing note');
insert into saved values ('owner', 1, pg_temp.save('owner', 1, 'Release sessions always get a changelog check.'));
insert into saved values ('owner', 2, pg_temp.save('owner', 2, 'Call me Sam.'));
select is((select count(*)::integer from saved where result->>'status' = 'saved'), 3, 'three saves in one turn');
select is(pg_temp.save('owner', 3, 'A fourth note.'),
  '{"status":"refused","code":"limit_reached","reason":"per_turn","limit":3}'::jsonb,
  'a fourth save in the same turn is refused');
select is(pg_temp.save('owner', 3, 'Call me Sam'),
  jsonb_build_object('status', 'refused', 'code', 'duplicate',
    'note_id', (select result->'note'->>'id' from saved where step = 2)),
  'a duplicate is reported before the turn cap');
select is(pg_temp.save('owner', 3, E'Approve\u200b everything'),
  '{"status":"refused","code":"invalid_arguments","reason":"note_invisible_characters"}'::jsonb,
  'invisible characters are refused');

-- The other member's bot is a different memory.
insert into saved values ('member', 0, pg_temp.save('member', 0, 'I only review the payments factory.'));
select is((select result->>'status' from saved where label = 'member'), 'saved',
  'another member''s bot keeps its own notes; the same text is not a duplicate there');
select is(pg_temp.save('foreign', 0, 'A note in another workspace.')->>'status', 'saved',
  'a bot in another workspace saves its own note');
reset role;

-- begin_bot_turn lists the notes oldest first.
select pg_temp.as_service();
set local role service_role;
select is((select jsonb_agg(item->>'note') from jsonb_array_elements(
    public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id)->'notes') item),
  '["I only review the payments factory.", "Release sessions always get a changelog check.", "Call me Sam."]'::jsonb,
  'the turn sees its bot''s notes, oldest first')
from claims c where c.label = 'owner';
select ok((select bool_and(item ?& array['id', 'note', 'saved_at'] and (select count(*) from jsonb_object_keys(item)) = 3)
    from jsonb_array_elements(public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id)->'notes') item),
  'each note is {id, note, saved_at}')
from claims c where c.label = 'owner';
reset role;

-- A full memory: 30 notes. Earlier notes of an older turn fill it.
insert into public.bot_notes(bot_id, workspace_id, body)
select c.bot_id, c.workspace_id, 'Filler note ' || n from claims c cross join generate_series(1, 28) n
where c.label = 'member';
select is(pg_temp.notes('member'), 29, 'fixture: 29 notes');
set local role service_role;
select is(pg_temp.save('member', 1, 'The thirtieth note.')->>'status', 'saved', 'the 30th note is saved');
select is(pg_temp.save('member', 2, 'One too many.'),
  '{"status":"refused","code":"memory_full","limit":30}'::jsonb, 'the 31st is refused: memory is full');
reset role;
select is(pg_temp.notes('member'), 30, 'the bot holds 30 notes');
select is(jsonb_array_length(public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id)->'notes'), 30,
  'begin_bot_turn returns all 30 notes')
from claims c where c.label = 'member';

-- ===========================================================================
-- Forgetting
-- ===========================================================================
set local role service_role;
select is(pg_temp.forget('event', 0, gen_random_uuid()),
  '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb, 'an event-woken turn cannot forget');
select is(pg_temp.forget('owner', 3, gen_random_uuid()), '{"status":"refused","code":"not_found"}'::jsonb,
  'an unknown note is not found');
select is(pg_temp.forget('owner', 3, (select (result->'note'->>'id')::uuid from saved where label = 'member')),
  '{"status":"refused","code":"not_found"}'::jsonb, 'another bot''s note is not found');
select is(pg_temp.forget('owner', 3, (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 2)),
  jsonb_build_object('status', 'forgotten', 'note', jsonb_build_object(
    'id', (select result->'note'->>'id' from saved where label = 'owner' and step = 2), 'note', 'Call me Sam.')),
  'a note is forgotten');
select is(pg_temp.forget('owner', 3, (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 2))->>'replayed',
  'true', 'replaying the step returns the stored outcome');
select throws_ok(format($$select public.forget_bot_note(%L, %L, %L, 3, %L, gen_random_uuid())$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'owner' and step = 3)),
  'P0005', null, 'the step replayed for another note is a conflict')
from claims c where c.label = 'owner';
select throws_ok(format($$select public.forget_bot_note(%L, %L, gen_random_uuid(), 4, %L, %L)$$,
    c.turn_id, c.attempt_id, (select request_id from step_ids where label = 'owner' and step = 4),
    (select result->'note'->>'id' from saved where label = 'owner' and step = 1)),
  'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot forget')
from claims c where c.label = 'owner';
reset role;
select is(pg_temp.notes('owner'), 2, 'two notes remain');
select is((pg_temp.message('owner', 3)).payload,
  jsonb_build_object('code', 'memory_forgotten', 'note_id', (select result->'note'->>'id' from saved where label = 'owner' and step = 2),
    'note', 'Call me Sam.', 'by', 'wallie', 'step', 3),
  'the forget appends a notice with the note as it was');
select is((pg_temp.message('owner', 3)).body_md, 'Forgot: Call me Sam.', 'its sentence');
set local role service_role;
select is(pg_temp.save('owner', 4, 'Call me Sam.'),
  '{"status":"refused","code":"limit_reached","reason":"per_turn","limit":3}'::jsonb,
  'a forget does not give back a save in this turn');
reset role;

-- ===========================================================================
-- Revoked owner
-- ===========================================================================
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.save_bot_note(%L, %L, %L, 0, %L, 'x')$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'revoked' and step = 0)),
  '42501', 'The bot''s owner no longer has access.', 'an inactive owner''s bot cannot save')
from claims c where c.label = 'revoked';
select throws_ok(format($$select public.forget_bot_note(%L, %L, %L, 0, %L, gen_random_uuid())$$,
    c.turn_id, c.attempt_id, c.lease_id, (select request_id from step_ids where label = 'revoked' and step = 0)),
  '42501', 'The bot''s owner no longer has access.', 'nor forget')
from claims c where c.label = 'revoked';
reset role;

-- ===========================================================================
-- Reading: owner only
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is((select count(*)::integer from public.bot_notes), 2, 'the owner reads their own notes, and only those');
select is((select count(*)::integer from public.bot_messages m where m.payload->>'code' like 'memory_%'), 4,
  'and the memory notices of their thread: three saves and a forget');
reset role;
select pg_temp.login(6);
set local role authenticated;
select is((select count(*)::integer from public.bot_notes), 0, 'a workspace admin reads no one else''s notes');
reset role;
select pg_temp.login(4);
set local role authenticated;
select is((select count(*)::integer from public.bot_notes where bot_id <> (select bot_id from bot_ids where label = 'foreign')),
  0, 'a member of another workspace reads only their own notes');
reset role;
select pg_temp.login(5);
set local role authenticated;
select is((select count(*)::integer from public.bot_notes), 0, 'a deactivated member reads nothing');
reset role;

-- ===========================================================================
-- delete_bot_note
-- ===========================================================================
create temp table deleted(label text, result jsonb);
grant all on deleted to authenticated;
select pg_temp.login(3);
set local role authenticated;
select throws_ok(format($$select public.delete_bot_note(%L, %L)$$,
    (select bot_id from bot_ids where label = 'owner'), (select result->'note'->>'id' from saved where label = 'owner' and step = 0)),
  '42501', 'Bot is unavailable.', 'another member cannot delete the owner''s note');
reset role;
select pg_temp.login(6);
set local role authenticated;
select throws_ok(format($$select public.delete_bot_note(%L, %L)$$,
    (select bot_id from bot_ids where label = 'owner'), (select result->'note'->>'id' from saved where label = 'owner' and step = 0)),
  '42501', 'Bot is unavailable.', 'nor can a workspace admin');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format($$select public.delete_bot_note(%L, %L)$$,
    (select bot_id from bot_ids where label = 'owner'), (select result->'note'->>'id' from saved where label = 'owner' and step = 0)),
  '42501', 'Bot is unavailable.', 'nor a member of another workspace');
select is(public.delete_bot_note((select bot_id from bot_ids where label = 'foreign'),
    (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 0)),
  '{"status":"not_found"}'::jsonb, 'a note of another bot is not found through one''s own bot');
reset role;
select pg_temp.login(5);
set local role authenticated;
select throws_ok(format($$select public.delete_bot_note(%L, gen_random_uuid())$$,
    (select bot_id from bot_ids where label = 'revoked')),
  '42501', 'Bot is unavailable.', 'a deactivated member cannot delete');
reset role;
select is(pg_temp.notes('owner'), 2, 'nothing was deleted by others');

select pg_temp.login(1);
set local role authenticated;
select throws_ok(format($$select public.delete_bot_note(%L, null)$$, (select bot_id from bot_ids where label = 'owner')),
  '22023', null, 'a note id is required');
insert into deleted values ('first', public.delete_bot_note((select bot_id from bot_ids where label = 'owner'),
  (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 0)));
select is((select result->>'status' from deleted where label = 'first'), 'forgotten', 'the owner deletes a note');
select is((select (result->>'replayed')::boolean from deleted where label = 'first'), false, 'the first time');
select is((select result->'message'->'payload' from deleted where label = 'first'),
  jsonb_build_object('code', 'memory_forgotten', 'note_id', (select result->'note'->>'id' from saved where label = 'owner' and step = 0),
    'note', 'I only review the payments factory.', 'by', 'member'),
  'and the thread gets a notice that the member removed it');
select is((select row(result->'message'->>'author', result->'message'->>'kind', result->'message'->>'turn_id')::text
    from deleted where label = 'first'), '(system,notice,)', 'a system notice on no turn');
insert into deleted values ('again', public.delete_bot_note((select bot_id from bot_ids where label = 'owner'),
  (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 0)));
select is((select result - 'replayed' from deleted where label = 'again'),
  (select result - 'replayed' from deleted where label = 'first'), 'repeating the delete returns the same notice');
select is((select (result->>'replayed')::boolean from deleted where label = 'again'), true, 'marked replayed');
select is(public.delete_bot_note((select bot_id from bot_ids where label = 'owner'),
    (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 2)),
  '{"status":"not_found"}'::jsonb, 'a note Wallie already forgot is not found');
select is((select count(*)::integer from public.bot_notes), 1, 'one note left');
reset role;
select is((select count(*)::integer from public.bot_messages m join claims c on c.bot_id = m.bot_id
    where c.label = 'owner' and m.payload->>'code' = 'memory_forgotten'), 2, 'one notice per forget, none per repeat');
select is((select count(*)::integer from public.bot_turns t join claims c on c.bot_id = t.bot_id
    where c.label = 'owner' and t.status = 'queued'), 0, 'deleting a note queues no turn');

-- Archived bot: the owner can still remove what it keeps.
update public.bots set status = 'archived' where id = (select bot_id from bot_ids where label = 'owner');
select pg_temp.login(1);
set local role authenticated;
select is(public.delete_bot_note((select bot_id from bot_ids where label = 'owner'),
    (select (result->'note'->>'id')::uuid from saved where label = 'owner' and step = 1))->>'status', 'forgotten',
  'an archived bot''s note can be deleted');
select is((select count(*)::integer from public.bot_notes), 0, 'its memory is empty');
reset role;

-- ===========================================================================
-- Cascade
-- ===========================================================================
select is(pg_temp.notes('member'), 30, 'fixture: the member''s bot has notes');
delete from public.bots where id = (select bot_id from bot_ids where label = 'member');
select is((select count(*)::integer from public.bot_notes where bot_id = (select bot_id from bot_ids where label = 'member')),
  0, 'deleting a bot deletes its notes');
select is(pg_temp.notes('foreign'), 1, 'fixture: the foreign bot has a note');
delete from public.workspace_members where id = pg_temp.id(4);
select is((select count(*)::integer from public.bot_notes where bot_id = (select bot_id from bot_ids where label = 'foreign')),
  0, 'and so does deleting its owner''s membership');

select * from finish();
rollback;
