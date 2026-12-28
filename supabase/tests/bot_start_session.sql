-- start_bot_session (migration start_bot_session_in_one_command,
-- docs/architecture/bots.md "Starting a session"): one command creates the
-- session as the bot's owner and appends one session_started notice, never a
-- card. Covers grants, the lease and step fences, refusals that write nothing,
-- replays, limits, the session's origin, a turn that already has a card, and a
-- turn no member asked for. The races are in bot_start_session_concurrency.sql.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.login(user_id uuid) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', user_id::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;
create temp table claim(turn_id uuid, bot_id uuid, attempt_id uuid, lease_id uuid);
create function pg_temp.start_step(p_step integer, p_prompt text, p_factory text default 'default',
  p_title text default null, p_generated text default null) returns jsonb language sql as $$
  select public.start_bot_session(claim.turn_id, claim.attempt_id, claim.lease_id, p_step,
    internal.bot_step_uuid('wallie.bot-turn-message.v1', claim.turn_id, p_step), p_factory, p_prompt,
    p_title, p_generated, 'codex', 'fixture-model')
  from claim
$$;
create function pg_temp.next_turn(p_message text) returns void language plpgsql as $$
begin
  if exists (select 1 from claim) then
    perform pg_temp.as_service();
    perform public.finish_bot_turn(turn_id, attempt_id, lease_id, 'succeeded', 1, 1, 0.001) from claim;
    delete from claim;
  end if;
  perform pg_temp.login('a1b2c3d4-0001-4000-8000-000000000001');
  perform public.post_bot_message(
    (public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id, p_message, gen_random_uuid());
  perform pg_temp.as_service();
  insert into claim select c.turn_id, c.bot_id, c.attempt_id, c.lease_id from public.claim_bot_turn() c;
end;
$$;
create function pg_temp.session_count() returns integer language sql as $$
  select count(*)::integer from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
$$;
create function pg_temp.own_rows() returns integer language sql as $$
  select count(*)::integer from public.bot_messages message join claim on claim.turn_id = message.turn_id
  where message.author <> 'user'
$$;

select ok(has_function_privilege('service_role',
    'public.start_bot_session(uuid,uuid,uuid,integer,uuid,text,text,text,text,text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'public.start_bot_session(uuid,uuid,uuid,integer,uuid,text,text,text,text,text,text)', 'EXECUTE')
  and not has_function_privilege('anon',
    'public.start_bot_session(uuid,uuid,uuid,integer,uuid,text,text,text,text,text,text)', 'EXECUTE'),
  'only the service role may start a session for a bot');

-- One start.
select pg_temp.next_turn('Start a session to add CSV export.');
select is((select count(*)::integer from claim where turn_id is not null), 1, 'fixture: the turn is claimed');
create temp table before_start as select pg_temp.session_count() as sessions;
create temp table started as
select pg_temp.start_step(0, 'Add a CSV export of the sessions list.', 'default', 'CSV export') as body;
select is((select body->>'status' from started), 'started', 'the command starts the session');
select is((select body->'session'->>'path' from started),
  '/w/acme-corp/sessions/' || (select body->'session'->>'number' from started), 'and returns its relative path');
select is(pg_temp.session_count(), (select sessions + 1 from before_start), 'exactly one session is created');
select results_eq($$
  select message.author::text, message.kind::text, message.payload->>'code', message.request_id
  from public.bot_messages message join claim on claim.turn_id = message.turn_id
  where message.author <> 'user' order by message.sequence$$,
  $$select 'system', 'notice', 'session_started', internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 0)
  from claim$$, 'the step''s only message says the session started: no card');
select is_empty($$
  select message.id from public.bot_messages message join claim on claim.bot_id = message.bot_id
  where message.payload->>'code' = 'card_resolved' or message.kind = 'card'$$,
  'nothing says a card was proposed or confirmed');
select is((
  select message.payload - 'session' - 'factory' || jsonb_build_object('path', message.payload->'session'->'path',
    'factory', message.payload->'factory'->'slug', 'session_exists', exists(
      select 1 from public.sessions session where session.id = (message.payload->'session'->>'id')::uuid))
  from public.bot_messages message where message.payload->>'code' = 'session_started'
), (select jsonb_build_object('code', 'session_started', 'step', 0, 'path', body->'session'->'path',
  'factory', 'default', 'session_exists', true, 'input',
  jsonb_build_object('title', 'CSV export', 'prompt', 'Add a CSV export of the sessions list.')) from started),
  'the notice names the session, the factory and what was sent');
select results_eq($$
  select session.creator_member_id, session.title, attribution.source::text
  from public.sessions session
  join internal.factory_request_attribution attribution on attribution.session_id = session.id
  where session.prompt_md = 'Add a CSV export of the sessions list.'$$,
  $$values ('c1b2c3d4-0001-4000-8000-000000000001'::uuid, 'CSV export', 'bot')$$,
  'the session belongs to the bot''s owner and its origin is the bot');
select is(coalesce(current_setting('wallie.session_origin', true), ''), '', 'the origin setting is cleared');

-- Replays.
select is(pg_temp.start_step(0, 'Add a CSV export of the sessions list.', 'default', 'CSV export'),
  (select body || '{"replayed":true}'::jsonb from started), 'the same step again returns the same session');
select throws_ok($$select pg_temp.start_step(0, 'Something else.', 'default', 'CSV export')$$,
  'P0005', null, 'the same step with other text is a conflict');
select is(pg_temp.session_count(), (select sessions + 1 from before_start), 'and neither starts another session');

-- Titles.
select is(pg_temp.start_step(1, 'Tidy the importer.', 'default', null, 'Tidier importer')->'session'->>'title',
  'Tidier importer', 'a session without a drafted title takes the generated one');
select is(pg_temp.start_step(1, 'Tidy the importer.', 'default', null, 'Another title')->'session'->>'title',
  'Tidier importer', 'and a replay with another generated title keeps it');

-- Fences.
select throws_ok($$select public.start_bot_session(turn_id, gen_random_uuid(), lease_id, 2,
  internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 2), 'default', 'x') from claim$$,
  'PT409', 'Bot turn lease is no longer held.', 'a lost lease starts nothing');
select throws_ok($$select public.start_bot_session(turn_id, attempt_id, lease_id, 2,
  internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 3), 'default', 'x') from claim$$,
  '22023', 'The message request id does not belong to this turn and step.',
  'a request id of another step is refused');

-- Refusals write nothing.
create temp table quiet as select pg_temp.session_count() as sessions, pg_temp.own_rows() as rows;
select is(pg_temp.start_step(2, '  '), '{"status":"refused","code":"invalid_arguments","reason":"prompt_empty"}'::jsonb,
  'an empty prompt');
select is(pg_temp.start_step(2, repeat('p', 6001)),
  '{"status":"refused","code":"invalid_arguments","reason":"prompt_too_long","limit":6000}'::jsonb,
  'a prompt over the limit is refused, never cut');
select is(pg_temp.start_step(2, 'x', 'nope'),
  '{"status":"refused","code":"not_found","reason":"factory_not_found"}'::jsonb, 'an unknown factory');
select public.create_factory('b1b2c3d4-0001-4000-8000-000000000001', 'a1b2c3d4-0001-4000-8000-000000000001',
  'Platform', 'platform');
select is(pg_temp.start_step(2, 'x', 'platform'),
  '{"status":"refused","code":"invalid_state","reason":"factory_definition_required"}'::jsonb,
  'a factory without a published definition');
update public.factories set status = 'archived', archived_at = now()
where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and slug = 'platform';
select is(pg_temp.start_step(2, 'x', 'platform'),
  '{"status":"refused","code":"invalid_state","reason":"factory_archived"}'::jsonb, 'an archived factory');
select results_eq('select pg_temp.session_count(), pg_temp.own_rows()', 'select sessions, rows from quiet',
  'refusals store no session and no message');

-- Limits.
select is(pg_temp.start_step(2, 'Third.')->>'status', 'started', 'the third start of a turn is allowed');
select is(pg_temp.start_step(3, 'Fourth.'),
  '{"status":"refused","code":"limit_reached","reason":"per_turn","limit":3}'::jsonb, 'the fourth is not');
create or replace function internal.bot_card_limits(out per_turn integer, out per_rolling_day integer)
    language sql immutable set search_path to '' as 'select 10, 3';
select pg_temp.next_turn('One more.');
select is(pg_temp.start_step(0, 'Over the day.'),
  '{"status":"refused","code":"limit_reached","reason":"per_day","limit":3}'::jsonb,
  'starts count against a rolling day of their own');
create or replace function internal.bot_card_limits(out per_turn integer, out per_rolling_day integer)
    language sql immutable set search_path to '' as 'select 10, 30';

-- A card an earlier worker stored on this turn keeps waiting for the member.
select is((select public.propose_bot_session_action(turn_id, attempt_id, lease_id, 0,
  internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 0), 'create_session', null,
  '{"factory":"default","prompt":"From an earlier worker."}')->>'status' from claim),
  'confirmation_requested', 'fixture: an earlier worker stored a new-session card');
select is(pg_temp.start_step(1, 'From an earlier worker.'),
  '{"status":"refused","code":"invalid_state","reason":"new_session_card_exists"}'::jsonb,
  'the turn''s next attempt does not start it a second time');
select is_empty($$select message.id from public.bot_messages message join claim on claim.bot_id = message.bot_id
  where message.payload->>'code' = 'card_resolved'$$, 'and leaves the card to the member');

-- A turn no member message asked for.
select pg_temp.as_service();
select public.finish_bot_turn(turn_id, attempt_id, lease_id, 'succeeded', 1, 1, 0.001) from claim;
delete from claim;
select ok(internal.enqueue_bot_turn(bot, 'session_event') is not null, 'fixture: an event-woken turn')
from public.bots bot where bot.owner_member_id = 'c1b2c3d4-0001-4000-8000-000000000001';
insert into claim select c.turn_id, c.bot_id, c.attempt_id, c.lease_id from public.claim_bot_turn() c;
select is(pg_temp.start_step(0, 'On my own.'),
  '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb, 'a brief cannot start a session');

select * from finish();
rollback;
