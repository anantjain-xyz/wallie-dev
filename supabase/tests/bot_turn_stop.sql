-- Stop (migration 20261220204900_bot_turn_stop, docs/architecture/bots.md,
-- "Stop"): stop_bot_turn's grants and authority (other members, admins,
-- inactive members, anon, service_role, missing and foreign bots and turns
-- alike), stopping queued and running turns, turns that already ended
-- (idempotent, real status reported, nothing rewritten), lease fencing of the
-- stopped attempt (heartbeat, append, finish, model calls), a stopped queued
-- turn never claimed, the next message's turn proceeding normally and reading
-- the stopped message, earlier turns stopped with the named one and later
-- ones left alone, brief and retry turns, usage and spend (the ledger keeps
-- and records the stopped attempt's calls, which count toward the limits),
-- archived bots and deleting workspaces.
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

-- W1 (101): 1 owner, 2 member, 3 admin, 5 member (deactivated later).
-- W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-turn-stop-' || n || '@example.test' from generate_series(1, 5) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-turn-stop-one', 'Bot turn stop one'),
  (pg_temp.id(102), 'bot-turn-stop-two', 'Bot turn stop two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'admin', true),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true);
-- Bots: 201 member 1's default, 202 member 1's second bot, 203 member 2's
-- default, 205 member 5's default, 204 member 4's default (W2).
insert into public.bots(id, workspace_id, owner_member_id, name, is_default) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.id(1), 'Wallie', true),
  (pg_temp.id(202), pg_temp.id(101), pg_temp.id(1), 'Research', false),
  (pg_temp.id(203), pg_temp.id(101), pg_temp.id(2), 'Wallie', true),
  (pg_temp.id(205), pg_temp.id(101), pg_temp.id(5), 'Wallie', true),
  (pg_temp.id(204), pg_temp.id(102), pg_temp.id(4), 'Wallie', true);

create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role, authenticated;
create temp table posted(label text primary key, message_id uuid, sequence integer, turn_id uuid);
grant all on posted to service_role, authenticated, anon;

create function pg_temp.post(member integer, bot integer, label text) returns uuid language plpgsql as $$
declare message public.bot_messages;
begin
  perform pg_temp.login(member);
  set local role authenticated;
  message := public.post_bot_message(pg_temp.id(bot), 'Message ' || label, gen_random_uuid());
  reset role;
  insert into posted values (label, message.id, message.sequence, message.turn_id);
  return message.turn_id;
end;
$$;
create function pg_temp.turn(label text) returns uuid language sql stable as $$
  select turn_id from posted where posted.label = turn.label
$$;
create function pg_temp.claim(label text) returns uuid language plpgsql as $$
declare claimed uuid;
begin
  perform pg_temp.as_service();
  set local role service_role;
  insert into claims select label, * from public.claim_bot_turn() returning turn_id into claimed;
  reset role;
  return claimed;
end;
$$;
create function pg_temp.stop(member integer, bot integer, turn uuid) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.login(member);
  set local role authenticated;
  result := public.stop_bot_turn(pg_temp.id(bot), turn);
  reset role;
  return result;
end;
$$;
create function pg_temp.retry(member integer, bot integer, turn uuid) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.login(member);
  set local role authenticated;
  result := public.retry_bot_turn(pg_temp.id(bot), turn, gen_random_uuid());
  reset role;
  return result;
end;
$$;
create function pg_temp.finish(label text, code text default null) returns boolean language plpgsql as $$
declare c claims; result boolean;
begin
  select * into strict c from claims where claims.label = $1;
  perform pg_temp.as_service();
  set local role service_role;
  if code is null then
    result := public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 1, 1, 0.001);
  else
    result := public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'failed', null, null, null, code, 'Detail.');
  end if;
  reset role;
  return result;
end;
$$;
create function pg_temp.status(turn uuid) returns text language sql stable as $$
  select status::text || coalesce(':' || error_code, '') from public.bot_turns where id = turn
$$;
-- A session-event notice on a bot and a queued brief turn for it, as the drain writes them.
create function pg_temp.queue_brief(bot integer) returns uuid language plpgsql as $$
declare notice public.bot_messages; brief uuid;
begin
  notice := internal.append_bot_message((select b from public.bots b where b.id = pg_temp.id(bot)), null,
    gen_random_uuid(), 'system', 'notice', 'Review is ready.', '{"code": "session_event", "event": "review_ready"}');
  insert into public.bot_turns (bot_id, workspace_id, wake_reason, brief_of_message_id)
  values (notice.bot_id, notice.workspace_id, 'session_event', notice.id) returning id into brief;
  return brief;
end;
$$;

-- ===========================================================================
-- Catalog and grants
-- ===========================================================================
select ok(has_function_privilege('authenticated', 'public.stop_bot_turn(uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.stop_bot_turn(uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.stop_bot_turn(uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('public', 'public.stop_bot_turn(uuid,uuid)', 'EXECUTE'),
  'stop_bot_turn is executable by signed-in members only');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
    where oid = 'public.stop_bot_turn(uuid,uuid)'::regprocedure),
  'and is security definer with an empty search_path');
select ok(bool_and(not has_function_privilege(role, 'internal.bot_turn_stop_view(public.bot_turns)', 'EXECUTE')),
  'its view helper is not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role', 'public']) role;

-- ===========================================================================
-- Authority
-- ===========================================================================
select pg_temp.post(1, 201, 'first');
select is(pg_temp.status(pg_temp.turn('first')), 'queued', 'fixture: member 1''s message queued a turn');
select pg_temp.post(2, 203, 'other');
select pg_temp.post(5, 205, 'five');

set local role anon;
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(201), pg_temp.turn('first')),
  '42501', null, 'an anonymous caller cannot stop a turn');
reset role;
select pg_temp.as_service();
set local role service_role;
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(201), pg_temp.turn('first')),
  '42501', null, 'nor can the service role');
reset role;

select pg_temp.login(2);
set local role authenticated;
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(201), pg_temp.turn('first')),
  '42501', 'Bot is unavailable.', 'another member cannot stop the owner''s turn');
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(999), pg_temp.turn('first')),
  '42501', 'Bot is unavailable.', 'a missing bot answers the same');
reset role;
select pg_temp.login(3);
set local role authenticated;
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(201), pg_temp.turn('first')),
  '42501', 'Bot is unavailable.', 'a workspace admin cannot stop a member''s turn');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(201), pg_temp.turn('first')),
  '42501', 'Bot is unavailable.', 'nor can someone from another workspace');
reset role;
select pg_temp.login(1);
set local role authenticated;
select throws_ok(format('select public.stop_bot_turn(null, %L)', pg_temp.turn('first')),
  '42501', 'Bot is unavailable.', 'a null bot reads as unavailable');
select throws_ok(format('select public.stop_bot_turn(%L, null)', pg_temp.id(201)),
  '22023', 'A turn is required.', 'a null turn is refused');
reset role;

select is(pg_temp.stop(1, 201, pg_temp.turn('other')), '{"status": "refused", "reason": "not_found"}'::jsonb,
  'another member''s turn is not found on the owner''s bot');
select is(pg_temp.stop(1, 201, pg_temp.id(998)), '{"status": "refused", "reason": "not_found"}'::jsonb,
  'exactly as a turn that does not exist');
select is(pg_temp.stop(1, 202, pg_temp.turn('first')), '{"status": "refused", "reason": "not_found"}'::jsonb,
  'and as the owner''s own turn named under another of their bots');
select is(pg_temp.status(pg_temp.turn('other')), 'queued', 'the other member''s turn is untouched');

update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.login(5);
set local role authenticated;
select throws_ok(format('select public.stop_bot_turn(%L, %L)', pg_temp.id(205), pg_temp.turn('five')),
  '42501', 'Bot is unavailable.', 'a deactivated owner cannot stop their bot''s turn');
reset role;
select is(pg_temp.status(pg_temp.turn('five')), 'queued', 'which stays queued');
update public.workspace_members set is_active = true where id = pg_temp.id(5);

-- ===========================================================================
-- A queued turn
-- ===========================================================================
create temp table stopped_first as select pg_temp.stop(1, 201, pg_temp.turn('first')) as result;
select is((select result->>'status' from stopped_first), 'stopped', 'the owner stops their queued turn');
select is((select (result->>'stopped_turns')::integer from stopped_first), 1, 'one turn was stopped');
select ok((select result->'turn'->>'id' = pg_temp.turn('first')::text
    and result->'turn'->>'status' = 'canceled'
    and result->'turn'->>'error_code' = 'stopped_by_member'
    and result->'turn'->>'error_detail' = 'You stopped this reply.'
    and result->'turn'->>'finished_at' is not null
    and jsonb_array_length(result->'turns') = 1
    and result->'turns'->0 = result->'turn'
  from stopped_first), 'it answers the canceled turn, with the stable code and fixed detail');
select is((select array(select jsonb_object_keys(result->'turn') order by 1) from stopped_first),
  array['brief_of_message_id', 'error_code', 'error_detail', 'finished_at', 'id', 'queued_at', 'retry_of_turn_id',
    'status', 'updated_at'],
  'and only the columns members may read: no fencing ids or retry request id');
select ok((select status = 'canceled' and error_code = 'stopped_by_member' and finished_at is not null
    and attempt_id is null and lease_id is null and num_nonnulls(input_tokens, output_tokens, cost_usd) = 0
  from public.bot_turns where id = pg_temp.turn('first')), 'the row is canceled with no attempt and no usage');

-- Pressing Stop again reports the stored outcome and rewrites nothing.
create temp table stopped_again as select pg_temp.stop(1, 201, pg_temp.turn('first')) as result;
select is((select result->>'status' from stopped_again), 'finished', 'stopping it again reports it finished');
select ok((select again.result->'turn' = first.result->'turn' and (again.result->>'stopped_turns')::integer = 0
    and again.result->'turns' = '[]'::jsonb
  from stopped_again again, stopped_first first), 'with the same turn, unchanged, and nothing stopped');

select pg_temp.login(1);
set local role authenticated;
select is((select error_code from public.bot_turns where id = pg_temp.turn('first')), 'stopped_by_member',
  'the owner reads the stopped turn through RLS');
reset role;

-- A stopped queued turn is never claimed; the other members' turns are.
select pg_temp.claim('other');
select is((select turn_id from claims where label = 'other'), pg_temp.turn('other'), 'the next claim takes member 2''s turn');
select pg_temp.claim('five');
select is((select turn_id from claims where label = 'five'), pg_temp.turn('five'), 'then member 5''s');
select pg_temp.claim('nothing');
select is((select turn_id from claims where label = 'nothing'), null, 'and the stopped turn is never claimed');
select ok(pg_temp.finish('other') and pg_temp.finish('five'), 'fixture: those turns finish');

-- ===========================================================================
-- The next message after a stop
-- ===========================================================================
select pg_temp.post(1, 201, 'second');
select isnt(pg_temp.turn('second'), pg_temp.turn('first'), 'the next message queues a new turn');
select is(pg_temp.status(pg_temp.turn('second')), 'queued', 'which is queued, not superseded');
select is((select turn_id from posted where label = 'first'), pg_temp.turn('first'),
  'the stopped message stays linked to its stopped turn');
select pg_temp.claim('second');
select is((select turn_id from claims where label = 'second'), pg_temp.turn('second'), 'and is claimed at once');
select pg_temp.as_service();
set local role service_role;
create temp table second_context as
select public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id) as context from claims c where c.label = 'second';
reset role;
select is((select (context->>'member_message_sequence')::integer from second_context),
  (select sequence from posted where label = 'second'), 'it answers the newest message');
select ok((select sequence from posted where label = 'first')
    < (select (context->>'member_message_sequence')::integer from second_context),
  'and the stopped message is before that cutoff, so the new turn reads it as conversation');
select ok((select (context->>'writes_allowed')::boolean from second_context), 'it may propose cards as usual');

-- ===========================================================================
-- A running turn: the lease is gone at once
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select ok((select public.append_bot_turn_message(c.turn_id, c.attempt_id, c.lease_id, gen_random_uuid(), 'bot',
    'tool_step', 'Read session #1', '{"tool": "get_session", "step": 0}') is not null from claims c where c.label = 'second'),
  'fixture: the running turn appended a tool step');
select is((select public.begin_bot_model_call(c.turn_id, c.attempt_id, c.lease_id, 1, 'test/model')->>'status'
  from claims c where c.label = 'second'), 'allowed', 'fixture: and began a model call');
reset role;

create temp table stopped_second as select pg_temp.stop(1, 201, pg_temp.turn('second')) as result;
select ok((select result->>'status' = 'stopped' and (result->>'stopped_turns')::integer = 1
    and result->'turn'->>'status' = 'canceled' and result->'turn'->>'error_code' = 'stopped_by_member'
  from stopped_second), 'the owner stops the running turn');

select pg_temp.as_service();
set local role service_role;
select is((select public.heartbeat_bot_turn(c.turn_id, c.attempt_id, c.lease_id) from claims c where c.label = 'second'),
  null, 'its heartbeat answers null');
select throws_ok((select format($$select public.append_bot_turn_message(%L, %L, %L, %L, 'bot', 'message', 'Late', '{}')$$,
    c.turn_id, c.attempt_id, c.lease_id, gen_random_uuid()) from claims c where c.label = 'second'),
  'PT409', 'Bot turn lease is no longer held.', 'its append is refused');
select throws_ok((select format($$select public.begin_bot_model_call(%L, %L, %L, 2, 'test/model')$$,
    c.turn_id, c.attempt_id, c.lease_id) from claims c where c.label = 'second'),
  'PT409', null, 'it cannot begin another model call');
select is((select public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 10, 5, 0.01)
  from claims c where c.label = 'second'), false, 'and cannot finish the turn');
select is((select public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id) from claims c where c.label = 'second'),
  null, 'nor begin it again');

-- The call that was in flight answers after the stop: its usage is still recorded.
select is((select public.record_bot_model_call(c.turn_id, c.attempt_id, c.lease_id, 1, 1200, 300, 0.25)->>'status'
  from claims c where c.label = 'second'), 'recorded', 'the in-flight call''s usage is recorded after the stop');
select is(public.recover_expired_bot_turns(100), 0, 'lease recovery has nothing to do with a stopped turn');
reset role;
select is(pg_temp.status(pg_temp.turn('second')), 'canceled:stopped_by_member', 'the turn stays stopped');
select is((select count(*)::integer from public.bot_messages
    where turn_id = pg_temp.turn('second') and kind = 'tool_step'), 1, 'the tool step it appended stays');
select ok((select num_nonnulls(input_tokens, output_tokens, cost_usd) = 0 from public.bot_turns
  where id = pg_temp.turn('second')), 'the turn row records no usage (no attempt finished it)');
select ok((select input_tokens = 1200 and output_tokens = 300 and cost_usd = 0.25 and usage_recorded_at is not null
    from public.bot_model_calls where turn_id = pg_temp.turn('second') and step = 1),
  'the ledger has the stopped attempt''s call with its usage');

-- That money counts: at a $0.25 limit, member 1's next turn is refused.
select pg_temp.login(1);
set local role authenticated;
select is((public.set_workspace_bot_spend_limits(pg_temp.id(101), 0.25, 2000, 0))->>'daily_limit_usd', '0.25',
  'fixture: the owner sets a $0.25 daily limit');
select ok((select (s->'cost_usd'->>'sum')::numeric = 0.25 and (s->>'model_calls')::integer = 1
    and (s->>'spend_limit_reached')::boolean
  from (select public.get_my_bot_spend(pg_temp.id(201)) as s) report),
  'the member''s spend report counts the stopped call and says the limit is reached');
select is((public.get_bot_usage(pg_temp.id(201))->'windows'->0->'turns'->>'canceled')::integer, 2,
  'the usage report counts both stopped turns as canceled');
reset role;
select pg_temp.post(1, 201, 'third');
select pg_temp.claim('third');
select pg_temp.as_service();
set local role service_role;
select is((select public.begin_bot_model_call(c.turn_id, c.attempt_id, c.lease_id, 0, 'test/model')->>'code'
  from claims c where c.label = 'third'), 'bot_spend_limit_reached',
  'stopping a turn does not dodge the dollar limit');
reset role;
select ok(pg_temp.finish('third', 'bot_spend_limit_reached'), 'fixture: that turn fails on the limit');
select pg_temp.login(1);
set local role authenticated;
select is((public.set_workspace_bot_spend_limits(pg_temp.id(101), null, 2000, 1))->>'daily_limit_usd', null,
  'fixture: the owner lifts the limit');
reset role;

-- ===========================================================================
-- Earlier turns stop with the named one; later ones do not
-- ===========================================================================
-- A brief queued first, then a member turn running and a newer one queued.
create temp table brief_one as select pg_temp.queue_brief(201) as id;
select pg_temp.post(1, 201, 'fourth');
select pg_temp.claim('fourth');
select is((select turn_id from claims where label = 'fourth'), pg_temp.turn('fourth'),
  'fixture: the member turn is claimed before the brief');
select pg_temp.post(1, 201, 'fifth');
select is(pg_temp.status(pg_temp.turn('fifth')), 'queued', 'fixture: a newer member turn is queued');

create temp table stopped_fourth as select pg_temp.stop(1, 201, pg_temp.turn('fourth')) as result;
select is((select (result->>'stopped_turns')::integer from stopped_fourth), 2,
  'stopping the running turn also stops the brief queued before it');
select is((select array(select t->>'id' from jsonb_array_elements(result->'turns') t) from stopped_fourth),
  array[(select id from brief_one)::text, pg_temp.turn('fourth')::text], 'listed oldest first');
select is(pg_temp.status((select id from brief_one)), 'canceled:stopped_by_member', 'the brief is stopped');
select is(pg_temp.status(pg_temp.turn('fifth')), 'queued', 'the turn queued after it is left alone');
select pg_temp.claim('fifth');
select is((select turn_id from claims where label = 'fifth'), pg_temp.turn('fifth'), 'and is claimed next');

-- Stopping the newest turn stops everything before it.
select pg_temp.post(1, 201, 'sixth');
create temp table stopped_sixth as select pg_temp.stop(1, 201, pg_temp.turn('sixth')) as result;
select is((select (result->>'stopped_turns')::integer from stopped_sixth), 2,
  'stopping the queued newest turn also stops the running one before it');
select ok(pg_temp.status(pg_temp.turn('fifth')) = 'canceled:stopped_by_member'
    and pg_temp.status(pg_temp.turn('sixth')) = 'canceled:stopped_by_member', 'both are stopped');
select is(pg_temp.finish('fifth'), false, 'and the running one''s worker cannot finish');
select ok(not exists (select 1 from public.bot_turns where bot_id = pg_temp.id(201) and status in ('queued', 'running')),
  'the bot has nothing queued or running');

-- A running brief on its own.
create temp table brief_two as select pg_temp.queue_brief(201) as id;
select pg_temp.claim('brief');
select is((select turn_id from claims where label = 'brief'), (select id from brief_two), 'fixture: a brief runs');
select is((pg_temp.stop(1, 201, (select id from brief_two)))->'turn'->>'error_code', 'stopped_by_member',
  'a running brief can be stopped');
select is(pg_temp.finish('brief'), false, 'and its worker cannot finish');

-- ===========================================================================
-- Try again
-- ===========================================================================
select pg_temp.post(1, 201, 'failing');
select pg_temp.claim('failing');
select ok(pg_temp.finish('failing', 'provider_unavailable'), 'fixture: a turn fails with a retryable code');
create temp table retried as select pg_temp.retry(1, 201, pg_temp.turn('failing')) as result;
select is((select result->>'status' from retried), 'queued', 'fixture: Try again queues a retry');
select is((pg_temp.stop(1, 201, (select (result->'turn'->>'id')::uuid from retried)))->>'status', 'stopped',
  'the queued retry can be stopped');
select is(pg_temp.retry(1, 201, pg_temp.turn('failing'))->>'reason', 'already_retried',
  'the failed turn is not offered again: it was retried');
select is(pg_temp.retry(1, 201, (select (result->'turn'->>'id')::uuid from retried))->>'reason', 'not_failed',
  'and a stopped turn did not fail, so it cannot be retried');
select is(pg_temp.retry(1, 201, pg_temp.turn('first'))->>'reason', 'not_failed', 'nor can any other stopped turn');

-- A stopped turn does not hide an older failure from Try again.
select pg_temp.post(1, 201, 'failing-two');
select pg_temp.claim('failing-two');
select ok(pg_temp.finish('failing-two', 'turn_timeout'), 'fixture: another turn fails');
create temp table brief_three as select pg_temp.queue_brief(201) as id;
select is((pg_temp.stop(1, 201, (select id from brief_three)))->>'status', 'stopped', 'fixture: a later brief is stopped');
select is(pg_temp.retry(1, 201, pg_temp.turn('failing-two'))->>'status', 'queued',
  'the failed turn can still be tried again');

-- ===========================================================================
-- Turns that already ended
-- ===========================================================================
select pg_temp.claim('retry-two');
select ok(pg_temp.finish('retry-two'), 'fixture: the retry succeeds');
select ok((select result->>'status' = 'finished' and result->'turn'->>'status' = 'succeeded'
    and result->'turn'->>'error_code' is null and (result->>'stopped_turns')::integer = 0
  from (select pg_temp.stop(1, 201, (select turn_id from claims where label = 'retry-two')) as result) stop),
  'a succeeded turn is reported as succeeded and left as it is');
select ok((select result->>'status' = 'finished' and result->'turn'->>'status' = 'failed'
    and result->'turn'->>'error_code' = 'turn_timeout'
  from (select pg_temp.stop(1, 201, pg_temp.turn('failing-two')) as result) stop),
  'a failed turn is reported with its failure');
select is(pg_temp.status(pg_temp.turn('failing-two')), 'failed:turn_timeout', 'and keeps it');

-- ===========================================================================
-- Archived bots and deleting workspaces
-- ===========================================================================
select pg_temp.post(1, 202, 'research');
select pg_temp.claim('research');
select is((select turn_id from claims where label = 'research'), pg_temp.turn('research'), 'fixture: a second bot runs');
select pg_temp.login(1);
set local role authenticated;
select is((public.archive_bot(pg_temp.id(202)))->>'canceled_turns', '1', 'fixture: archiving cancels its turn');
reset role;
select ok((select result->>'status' = 'finished' and result->'turn'->>'error_code' = 'bot_archived'
  from (select pg_temp.stop(1, 202, pg_temp.turn('research')) as result) stop),
  'on an archived bot Stop reports the archive''s cancel and rewrites nothing');

select pg_temp.post(2, 203, 'deleting');
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(101);
select is((pg_temp.stop(2, 203, pg_temp.turn('deleting')))->>'status', 'stopped',
  'Stop works while the workspace is being deleted: it only ends work');
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(101);
select is(pg_temp.status(pg_temp.turn('deleting')), 'canceled:stopped_by_member', 'and the turn is stopped');

select * from finish();
rollback;
