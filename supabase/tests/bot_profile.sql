-- Bot profile (migration 20261220204800_bot_profile, docs/architecture/bots.md,
-- "Several bots"): the job, look and colour columns and their pinned limits,
-- create_bot with a profile (validation, idempotency, the old call shape),
-- set_bot_profile (owner only, the default bot's fixed look, archived bots,
-- deleting workspaces), list_my_bots' profile, preview and has_active_turn,
-- begin_bot_turn's bot_job, and that no other member, admin, inactive member,
-- anonymous caller or the service role reads any of it.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0770000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;
-- SQLSTATE, DETAIL and HINT of a statement that fails, or 'ok'.
create function pg_temp.error_of(statement text) returns text language plpgsql as $$
declare
  state text;
  detail text;
  hint text;
begin
  execute statement;
  return 'ok';
exception when others then
  get stacked diagnostics state = returned_sqlstate, detail = pg_exception_detail, hint = pg_exception_hint;
  return state || '|' || coalesce(detail, '') || '|' || coalesce(hint, '');
end;
$$;
grant execute on function pg_temp.error_of(text) to authenticated;

-- Users 1-4. W1 (101): 1 member (the bots' owner here), 2 member, 3 admin,
-- 4 member (deactivated later). W2 (102): 1 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-profile-' || n || '@example.test' from generate_series(1, 4) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-profile-one', 'Bot profile one'),
  (pg_temp.id(102), 'bot-profile-two', 'Bot profile two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'member', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'admin', true),
  (pg_temp.id(4), pg_temp.id(101), pg_temp.id(4), 'human', 'member', true),
  (pg_temp.id(5), pg_temp.id(102), pg_temp.id(1), 'human', 'owner', true);

create temp table named_bots(label text primary key, bot_id uuid not null);
grant select, insert on named_bots to authenticated, service_role;
create function pg_temp.bot(label text) returns uuid language sql stable as $$
  select bot_id from named_bots where named_bots.label = bot.label
$$;

-- ===========================================================================
-- Catalog and pinned limits
-- ===========================================================================
select ok(bool_and(has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('public', signature, 'EXECUTE')),
  'create_bot, set_bot_profile and list_my_bots are executable by signed-in members only')
from unnest(array[
  'public.create_bot(uuid,text,text,uuid,text,text,text)',
  'public.set_bot_profile(uuid,text,text,text,text)',
  'public.list_my_bots(uuid)'
]::regprocedure[]) signature;
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'and are security definer with an empty search_path')
from pg_proc proc
where proc.oid in ('public.create_bot(uuid,text,text,uuid,text,text,text)'::regprocedure,
  'public.set_bot_profile(uuid,text,text,text,text)'::regprocedure, 'public.list_my_bots(uuid)'::regprocedure);
select is(to_regprocedure('public.create_bot(uuid,text,text,uuid)'), null,
  'the four-parameter create_bot is replaced, so a four-argument call is not ambiguous');
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the new internal helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_profile_limits()',
  'internal.normalize_bot_job(text)',
  'internal.assert_bot_profile(text,text,text)',
  'internal.bot_message_preview(text)'
]::regprocedure[]) signature;
select ok(has_function_privilege('service_role', 'public.begin_bot_turn(uuid,uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.begin_bot_turn(uuid,uuid,uuid)', 'EXECUTE'),
  'begin_bot_turn keeps its grants');
-- Mirrored by BOT_LOOKS, BOT_COLORS, BOT_JOB_MAX_CHARACTERS and
-- BOT_PREVIEW_MAX_CHARACTERS in src/lib/bots/appearance.ts.
select is(internal.bot_profile_limits(),
  row(array['classic', 'scout', 'boxy', 'dot', 'sparky', 'visor'],
    array['indigo', 'orange', 'teal', 'amber', 'pink', 'green', 'sky', 'slate'], 600, 140)::record,
  'limits: six looks, eight colours, a 600-character job, a 140-character preview');
select is(array(select column_name || '=' || column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'bots' and column_name in ('job', 'look', 'color')
    order by column_name),
  array['color=''indigo''::text', 'job=''''::text', 'look=''classic''::text'],
  'columns default to no job, the classic look and indigo');
select ok(exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'bot_messages_conversation_idx'
    and indexdef like '%(bot_id, sequence DESC)%' and indexdef like '%kind = ''message''%')
  and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'bot_turns_active_bot_idx'),
  'the preview and active-turn lookups have their partial indexes');

-- ===========================================================================
-- Defaults and create_bot
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
insert into named_bots select 'wallie', (public.ensure_my_bot(pg_temp.id(101))).id;
select ok((select job = '' and look = 'classic' and color = 'indigo' from public.bots where id = pg_temp.bot('wallie')),
  'the default bot starts with no job, classic and indigo');

insert into named_bots select 'plain', (public.create_bot(p_workspace_id => pg_temp.id(101), p_name => 'Plain',
  p_instructions_md => '', p_request_id => pg_temp.id(901))).id;
select ok((select job = '' and look = 'classic' and color = 'indigo' from public.bots where id = pg_temp.bot('plain')),
  'the four-argument call still creates a bot, with the defaults');
select ok((select create_request_digest = sha256(convert_to(jsonb_build_array('Plain', '')::text, 'UTF8'))
    from public.bots where id = pg_temp.bot('plain')),
  'without a profile the digest is the one a create had before this migration');
select is((public.create_bot(pg_temp.id(101), 'Plain', '', pg_temp.id(901), '', 'classic', 'indigo')).id,
  pg_temp.bot('plain'), 'a replay that spells out the defaults returns the same bot');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Plain', '', pg_temp.id(901), null, 'scout')$$, 'P0005',
  'This request id was already used for different input.', 'a replay with another look is refused');

insert into named_bots select 'research', (public.create_bot(pg_temp.id(101), 'Research', 'Be brief.', pg_temp.id(902),
  E'  Find prior art.\r\nSummarise it.\tTwice.\n\n', 'scout', 'teal')).id;
select ok((select job = E'Find prior art.\nSummarise it.\tTwice.' and look = 'scout' and color = 'teal'
    from public.bots where id = pg_temp.bot('research')),
  'create stores a trimmed multi-line job with \n line endings, the look and the colour');
select is((public.create_bot(pg_temp.id(101), 'Research', 'Be brief.', pg_temp.id(902),
  E'Find prior art.\nSummarise it.\tTwice.', 'scout', 'teal')).id, pg_temp.bot('research'),
  'a replay with the same normalized input returns the same bot');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Research', 'Be brief.', pg_temp.id(902),
  'Another job', 'scout', 'teal')$$, 'P0005', null, 'a replay with another job is refused');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Research', 'Be brief.', pg_temp.id(902),
  E'Find prior art.\nSummarise it.\tTwice.', 'scout', 'pink')$$, 'P0005', null, 'or another colour');
select throws_ok($$select public.create_bot(pg_temp.id(101), 'Research', 'Be brief.', pg_temp.id(902))$$, 'P0005', null,
  'or no profile at all');

select is(pg_temp.error_of($$select public.create_bot(pg_temp.id(101), 'Looks', '', pg_temp.id(903), null, 'Classic')$$),
  '22023|unknown|look', 'an unknown look is 22023 with HINT look (keys are exact)');
select is(pg_temp.error_of($$select public.create_bot(pg_temp.id(101), 'Colours', '', pg_temp.id(904), null, null, '#ff0000')$$),
  '22023|unknown|color', 'an unknown colour is 22023 with HINT color');
select is(pg_temp.error_of(format('select public.create_bot(%L, %L, %L, %L, %L)', pg_temp.id(101), 'Long', '',
    pg_temp.id(905), repeat('j', 601))),
  '22023|too_long|job', 'a 601-character job is 22023 too_long with HINT job');
select is(pg_temp.error_of(format('select public.create_bot(%L, %L, %L, %L, %L)', pg_temp.id(101), 'Bell', '',
    pg_temp.id(906), E'ring\u0007')),
  '22023|control_characters|job', 'a control character in the job is refused');
select is(pg_temp.error_of(format('select public.create_bot(%L, %L, %L, %L, %L)', pg_temp.id(101), 'Hidden', '',
    pg_temp.id(907), E'zero\u200bwidth')),
  '22023|invisible_characters|job', 'an invisible formatting character in the job is refused');
select is(pg_temp.error_of(format('select public.create_bot(%L, %L, %L, %L, %L)', pg_temp.id(101), 'Flip', '',
    pg_temp.id(908), E'flip\u202eme')),
  '22023|invisible_characters|job', 'and a bidirectional override');
select is(pg_temp.error_of($$select public.create_bot(pg_temp.id(101), E'Two\nlines', '', pg_temp.id(909), 'Fine')$$),
  '22023|control_characters|', 'a name problem still has no HINT, so routes tell it from a job problem');
insert into named_bots select 'full', (public.create_bot(pg_temp.id(101), 'Full', '', pg_temp.id(910),
  repeat('é', 600), 'visor', 'slate')).id;
select is((select char_length(job) from public.bots where id = pg_temp.bot('full')), 600,
  'a 600-character job (characters, not bytes) is accepted');
select is((select count(*)::integer from public.bots), 4, 'refused creates made nothing');
reset role;

-- The column checks accept exactly the pinned keys.
create function pg_temp.accepts(field text, value text) returns boolean language plpgsql as $$
begin
  execute format('update public.bots set %I = %L where id = %L', field, value, pg_temp.bot('plain'));
  return true;
exception when check_violation then
  return false;
end;
$$;
select is(array(select v from unnest((internal.bot_profile_limits()).looks || array['Classic', 'robot', '']) v
    where pg_temp.accepts('look', v)), (internal.bot_profile_limits()).looks,
  'bots_look_check accepts exactly the pinned looks');
select is(array(select v from unnest((internal.bot_profile_limits()).colors || array['Indigo', 'red', '#4f46e5']) v
    where pg_temp.accepts('color', v)), (internal.bot_profile_limits()).colors,
  'bots_color_check accepts exactly the pinned colours');
select ok(not pg_temp.accepts('job', repeat('j', 601)) and pg_temp.accepts('job', repeat('j', 600)),
  'bots_job_check allows 600 characters');
update public.bots set job = '', look = 'classic', color = 'indigo' where id = pg_temp.bot('plain');
select throws_ok(format($$update public.bots set look = 'scout' where id = %L$$, pg_temp.bot('wallie')), '23514', null,
  'a default bot cannot leave the classic look, even by a direct write');
select throws_ok(format($$update public.bots set color = 'teal' where id = %L$$, pg_temp.bot('wallie')), '23514', null,
  'or indigo');

-- ===========================================================================
-- set_bot_profile
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select ok((select b.job = 'Watch releases.' and b.look = 'boxy' and b.color = 'amber' and b.name = 'Plain'
    from public.set_bot_profile(pg_temp.bot('plain'), null, E' Watch releases.\r\n', 'boxy', 'amber') b),
  'the owner sets the job, look and colour; the job is normalized');
select ok((select b.job = 'Watch releases.' and b.look = 'dot' and b.color = 'amber'
    from public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_look => 'dot') b),
  'null leaves the other fields as they are');
select ok((select b.job = '' from public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_job => '  ') b),
  'a blank job clears it');
select is((public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_name => ' Releases ')).name, 'Releases',
  'it also renames, by rename_bot''s rules');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_name => 'RESEARCH')$$, '23505',
  'You already have a bot with this name.', 'a name another bot uses is refused');
select is(pg_temp.error_of($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_name => E'Tab\tname')$$),
  '22023|control_characters|', 'a bad name is 22023 without HINT');
select is((select name || ':' || look from public.set_bot_profile(pg_temp.bot('plain'), 'Releases', '', 'dot', 'amber')),
  'Releases:dot', 'the stored values again are a no-op that succeeds');
select throws_ok($$select public.set_bot_profile(pg_temp.bot('plain'))$$, '22023', 'Nothing to change.',
  'at least one field is required');
select is(pg_temp.error_of($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_look => 'robot')$$),
  '22023|unknown|look', 'an unknown look is refused with HINT look');
select is(pg_temp.error_of($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_color => 'red')$$),
  '22023|unknown|color', 'an unknown colour with HINT color');
select is(pg_temp.error_of(format('select public.set_bot_profile(p_bot_id => %L, p_job => %L)', pg_temp.bot('plain'),
    repeat('j', 601))),
  '22023|too_long|job', 'an overlong job with HINT job');
select is(pg_temp.error_of(format('select public.set_bot_profile(p_bot_id => %L, p_job => %L)', pg_temp.bot('plain'),
    E'a\u2066b')),
  '22023|invisible_characters|job', 'an isolate in the job');
select ok((select look = 'dot' and color = 'amber' and job = '' from public.bots where id = pg_temp.bot('plain')),
  'refused changes changed nothing');

-- The default bot: its job may change, its name, look and colour may not.
select is((public.set_bot_profile(p_bot_id => pg_temp.bot('wallie'), p_job => 'Keep me on top of reviews.')).job,
  'Keep me on top of reviews.', 'the default bot''s job may be edited');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('wallie'), p_look => 'scout')$$, 'PT403',
  'The default bot keeps its name, look and colour.', 'the default bot keeps its look');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('wallie'), p_color => 'teal')$$, 'PT403', null,
  'and its colour');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('wallie'), p_name => 'Walter')$$, 'PT403', null,
  'and its name');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('wallie'), p_look => 'bogus')$$, 'PT403', null,
  'any other look is refused as a change, before validation, as rename_bot does');
select is((select job || ':' || look || ':' || color from public.set_bot_profile(pg_temp.bot('wallie'), 'Wallie',
    'Keep me on top of reviews.', 'classic', 'indigo')),
  'Keep me on top of reviews.:classic:indigo', 'sending its own values is accepted');

-- Archived bots, deleting workspaces.
select public.archive_bot(pg_temp.bot('full'));
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('full'), p_job => 'New job')$$, 'P0003',
  'Bot is archived.', 'an archived bot''s profile cannot be edited');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('full'), p_look => 'visor')$$, 'P0003', null,
  'not even with its current values');
reset role;
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(101);
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_job => 'Late')$$, 'P0010', null,
  'a workspace being deleted refuses profile changes');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(101);

-- Nobody else.
select pg_temp.login(2);
set local role authenticated;
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_job => 'Mine now')$$, '42501',
  'Bot is unavailable.', 'another member cannot change a bot''s profile');
reset role;
select pg_temp.login(3);
set local role authenticated;
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('plain'), p_color => 'pink')$$, '42501', null,
  'nor can a workspace admin');
select throws_ok($$select public.set_bot_profile(p_bot_id => 'b0770000-0000-4000-8000-000000009999', p_job => 'x')$$,
  '42501', 'Bot is unavailable.', 'a missing bot reads as unavailable');
reset role;
select ok((select job = '' and color = 'amber' from public.bots where id = pg_temp.bot('plain')),
  'the bot is unchanged');

-- ===========================================================================
-- list_my_bots: profile, preview, has_active_turn
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is(array(select row(l.name, l.job, l.look, l.color, l.preview_text, l.preview_author, l.has_active_turn)::text
    from public.list_my_bots(pg_temp.id(101)) l order by l.is_default desc, l.name),
  array[
    row('Wallie', 'Keep me on top of reviews.', 'classic', 'indigo', null, null, false)::text,
    row('Full', repeat('é', 600), 'visor', 'slate', null, null, false)::text,
    row('Releases', '', 'dot', 'amber', null, null, false)::text,
    row('Research', E'Find prior art.\nSummarise it.\tTwice.', 'scout', 'teal', null, null, false)::text
  ],
  'each bot lists its job, look and colour; no messages means no preview and no active turn');
select is(array(select l.bot_id from public.list_my_bots(pg_temp.id(101)) l),
  array(select b.id from public.bots b where b.owner_member_id = pg_temp.id(1) and b.workspace_id = pg_temp.id(101)
    order by b.is_default desc, b.created_at, b.id),
  'in the old order: the default first, then oldest first (one transaction here, so by id)');

-- A member message: the preview is theirs, plain text, and a turn is queued.
select public.post_bot_message(pg_temp.bot('research'), E'## Find\n\nLook up **prior art** for [issue 7](https://example.test/7).',
  pg_temp.id(1001));
select is((select row(l.preview_text, l.preview_author, l.has_active_turn)::text from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id = pg_temp.bot('research')),
  row('Find Look up prior art for issue 7.', 'user', true)::text,
  'a member message is the preview, as plain text, by user; the queued turn makes the bot active');
reset role;

-- The worker claims the turn: still active while it runs.
select pg_temp.as_service();
set local role service_role;
create temp table claimed on commit drop as select * from public.claim_bot_turn();
grant select on claimed to authenticated;
select is((select bot_id from claimed), pg_temp.bot('research'), 'fixture: the research turn is claimed');
select is((select public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id)->>'bot_job' from claimed c),
  E'Find prior art.\nSummarise it.\tTwice.', 'begin_bot_turn carries the bot''s job as bot_job');
reset role;
select pg_temp.login(1);
set local role authenticated;
select ok((select l.has_active_turn from public.list_my_bots(pg_temp.id(101)) l where l.bot_id = pg_temp.bot('research')),
  'a running turn keeps the bot active');
reset role;

-- Tool steps, cards and notices after a message never become the preview.
select internal.append_bot_message(b, c.turn_id, pg_temp.id(1002), 'bot', 'tool_step', 'Read session #7',
  '{"tool": "get_session", "status": "ok", "step": 1}')
from public.bots b, claimed c where b.id = pg_temp.bot('research');
select internal.append_bot_message(b, c.turn_id, pg_temp.id(1003), 'bot', 'card', 'Archive #7?', '{"step": 2}')
from public.bots b, claimed c where b.id = pg_temp.bot('research');
select internal.append_bot_message(b, null, pg_temp.id(1004), 'system', 'notice', 'Session #7 is ready.',
  '{"code": "session_event"}')
from public.bots b where b.id = pg_temp.bot('research');
select pg_temp.login(1);
set local role authenticated;
select is((select row(l.preview_text, l.preview_author)::text from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id = pg_temp.bot('research')),
  row('Find Look up prior art for issue 7.', 'user')::text,
  'tool steps, cards and notices after it do not replace the member''s message');
reset role;

-- The bot's reply becomes the preview, cut to 140 characters.
select internal.append_bot_message(b, c.turn_id, pg_temp.id(1005), 'bot', 'message',
  E'- First points: ' || repeat('lorem ipsum ', 20) || E'\n- Second point', '{"final": true, "step": 3}')
from public.bots b, claimed c where b.id = pg_temp.bot('research');
select internal.append_bot_message(b, c.turn_id, pg_temp.id(1006), 'system', 'notice', 'Reply failed.',
  '{"code": "reply_failed", "final": true}')
from public.bots b, claimed c where b.id = pg_temp.bot('research');
select pg_temp.as_service();
set local role service_role;
select ok(public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 10, 5, 0.01), 'fixture: the turn finishes')
from claimed c;
reset role;
select pg_temp.login(1);
set local role authenticated;
select is((select row(left(l.preview_text, 26), char_length(l.preview_text), right(l.preview_text, 1), l.preview_author,
      l.has_active_turn)::text
    from public.list_my_bots(pg_temp.id(101)) l where l.bot_id = pg_temp.bot('research')),
  row('First points: lorem ipsum ', 140, '…', 'bot', false)::text,
  'the bot''s reply is the preview, list markers gone, cut to 140 characters with an ellipsis; no active turn after finishing');
select ok((select l.preview_text !~ '[[:cntrl:]]' from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id = pg_temp.bot('research')), 'on one line');
reset role;
select is((select internal.bot_message_preview(E'Short\u202e reply\u200b.\n\nDone.')), 'Short reply. Done.',
  'short text keeps its words; invisible formatting goes and white space collapses');
select is((select internal.bot_message_preview('**')), '**', 'a body that is only markup keeps its characters');
select is((select internal.bot_message_preview(repeat('x', 140))), repeat('x', 140), 'exactly 140 characters are not cut');
select is((select internal.bot_message_preview(repeat('x', 141))), repeat('x', 139) || '…',
  '141 characters are cut to 139 and an ellipsis');
select is((select internal.bot_message_preview(E'```ts\nconst a = `b`;\n```')), 'const a = b;',
  'code fences and backticks go');
select is((select internal.bot_message_preview('Use snake_case_names and 2 * 3')), 'Use snake_case_names and 2 3',
  'single underscores stay; asterisks are emphasis marks and go');

select is(internal.bot_message_preview(null), null, 'no message, no preview');

-- Another bot of the same member is unaffected.
select pg_temp.login(1);
set local role authenticated;
select ok((select l.preview_text is null and not l.has_active_turn from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id = pg_temp.bot('plain')), 'another bot has its own (empty) preview');
reset role;

-- ===========================================================================
-- Privacy: nobody else reads a bot, its job or its preview
-- ===========================================================================
select pg_temp.login(2);
set local role authenticated;
select ok(not exists (select 1 from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id in (select bot_id from named_bots)), 'another member lists none of member 1''s bots');
select ok(not exists (select 1 from public.list_my_bots(pg_temp.id(101)) l
    where l.preview_text like '%prior art%' or l.job like '%prior art%'), 'and sees no job or preview of theirs');
select is((select count(*)::integer from public.bots where id in (select bot_id from named_bots)), 0,
  'RLS hides the bots rows, job included');
reset role;
select pg_temp.login(3);
set local role authenticated;
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101)) l
    where l.bot_id in (select bot_id from named_bots)), 0, 'a workspace admin lists none of them either');
select is((select count(*)::integer from public.bots where id in (select bot_id from named_bots)), 0,
  'or reads their rows');
reset role;
select pg_temp.login(1);
set local role authenticated;
select ok(not exists (select 1 from public.list_my_bots(pg_temp.id(102)) l
    where l.bot_id in (select bot_id from named_bots)), 'the owner''s W1 bots do not appear in W2');
reset role;

-- An inactive member gets nothing, even for their own bot.
select pg_temp.login(4);
set local role authenticated;
insert into named_bots select 'four', (public.create_bot(pg_temp.id(101), 'Fours', '', pg_temp.id(1101), 'Secret job')).id;
reset role;
update public.workspace_members set is_active = false where id = pg_temp.id(4);
select pg_temp.login(4);
set local role authenticated;
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101))), 0, 'an inactive member lists nothing');
select is((select count(*)::integer from public.bots where id = pg_temp.bot('four')), 0, 'and reads no bot row');
select throws_ok($$select public.set_bot_profile(p_bot_id => pg_temp.bot('four'), p_job => 'x')$$, '42501', null,
  'and cannot change the profile');
reset role;

-- Without a user, as anon or as the service role, the RPCs give nothing.
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select is((select count(*)::integer from public.list_my_bots(pg_temp.id(101))), 0, 'nothing without a user id');
reset role;
set local role anon;
select throws_ok(format('select * from public.list_my_bots(%L)', pg_temp.id(101)), '42501', null,
  'anon cannot call list_my_bots');
reset role;
select pg_temp.as_service();
set local role service_role;
select throws_ok(format('select * from public.list_my_bots(%L)', pg_temp.id(101)), '42501', null,
  'nor can the service role');
select throws_ok(format('select public.set_bot_profile(%L, null, %L)', pg_temp.bot('plain'), 'x'), '42501', null,
  'or set a profile');
reset role;

select * from finish();
rollback;
