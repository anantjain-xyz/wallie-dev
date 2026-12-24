-- Lease recovery of a bot turn whose final message is already stored
-- (docs/architecture/bots.md, "Turns and leases"): the worker appends the answer or the
-- failure notice, then stops before finish_bot_turn. Recovery settles the turn
-- as that message says, so it never waits in the queue where a new member
-- message could join a turn that will not read it.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0780000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;

-- Members 1 to 7 each own the default bot 200 + n.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-turn-recovery-' || n || '@example.test' from generate_series(1, 7) n;
insert into public.workspaces(id, slug, name) values (pg_temp.id(101), 'bot-turn-recovery', 'Bot turn recovery');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
select pg_temp.id(n), pg_temp.id(101), pg_temp.id(n), 'human',
  (case when n = 1 then 'owner' else 'member' end)::public.member_role, true
from generate_series(1, 7) n;
insert into public.bots(id, workspace_id, owner_member_id, name, is_default)
select pg_temp.id(200 + n), pg_temp.id(101), pg_temp.id(n), 'Wallie', true from generate_series(1, 7) n;

create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
create temp table posted(label text primary key, turn_id uuid);
grant all on claims, posted to service_role, authenticated;

create function pg_temp.post(member integer, label text) returns uuid language plpgsql as $$
declare message public.bot_messages;
begin
  perform pg_temp.login(member);
  set local role authenticated;
  message := public.post_bot_message(pg_temp.id(200 + member), 'Message ' || label, gen_random_uuid());
  reset role;
  insert into posted values (label, message.turn_id);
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
create function pg_temp.append(label text, author public.bot_message_author, kind public.bot_message_kind,
  body text, payload jsonb) returns void language plpgsql as $$
declare c claims;
begin
  select * into strict c from claims where claims.label = $1;
  perform pg_temp.as_service();
  set local role service_role;
  perform public.append_bot_turn_message(c.turn_id, c.attempt_id, c.lease_id, gen_random_uuid(), $2, $3, $4, $5);
  reset role;
end;
$$;
create function pg_temp.answer(label text) returns void language sql as $$
  select pg_temp.append($1, 'bot', 'message', 'The answer.', '{"final": true, "step": 0}'::jsonb)
$$;
create function pg_temp.expire(turn uuid) returns void language sql as $$
  update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second' where id = $1
$$;
create function pg_temp.recover() returns integer language plpgsql as $$
declare recovered integer;
begin
  perform pg_temp.as_service();
  set local role service_role;
  recovered := public.recover_expired_bot_turns(100);
  reset role;
  return recovered;
end;
$$;
create function pg_temp.status(turn uuid) returns text language sql stable as $$
  select status::text || coalesce(':' || error_code, '') from public.bot_turns where id = turn
$$;

-- A message posted after recovery gets a turn of its own.
select pg_temp.post(2, 'other');
select is(pg_temp.claim('other'), pg_temp.turn('other'), 'fixture: another member''s turn runs');
select pg_temp.post(1, 'first');
select is(pg_temp.claim('first'), pg_temp.turn('first'), 'fixture: the member''s turn runs');
select pg_temp.answer('first');
select pg_temp.expire(pg_temp.turn('first'));
select pg_temp.expire(pg_temp.turn('other'));
select is(pg_temp.claim('other-again'), pg_temp.turn('other'),
  'one claim recovers both turns and runs the unanswered one');
select is(pg_temp.status(pg_temp.turn('first')), 'succeeded', 'the answered turn is settled, not queued again');
select ok(finished_at is not null and num_nonnulls(error_detail, input_tokens, output_tokens, cost_usd) = 0,
  'its usage stays unrecorded') from public.bot_turns where id = pg_temp.turn('first');
select pg_temp.post(1, 'second');
select isnt(pg_temp.turn('second'), pg_temp.turn('first'),
  'a message posted after the answer does not join the answered turn');
select is(pg_temp.claim('second'), pg_temp.turn('second'), 'the next claim runs a turn that can answer it');

-- A newer queued member turn does not supersede an answered one.
select pg_temp.post(3, 'answered');
select is(pg_temp.claim('answered'), pg_temp.turn('answered'), 'fixture: a turn runs');
select pg_temp.answer('answered');
select pg_temp.post(3, 'next');
select pg_temp.expire(pg_temp.turn('answered'));
select is(pg_temp.recover(), 1, 'fixture: recovery settles it');
select is(pg_temp.status(pg_temp.turn('answered')), 'succeeded', 'an answered turn is not canceled as superseded');
select is(pg_temp.status(pg_temp.turn('next')), 'queued', 'the next turn still waits');
select is(pg_temp.claim('next'), pg_temp.turn('next'), 'and runs next');

-- Nor does the last attempt's expiry fail it, which would offer Try again.
select pg_temp.post(4, 'last');
select is(pg_temp.claim('last'), pg_temp.turn('last'), 'fixture: a turn runs');
update public.bot_turns set attempt_count = 3 where id = pg_temp.turn('last');
select pg_temp.answer('last');
select pg_temp.expire(pg_temp.turn('last'));
select is(pg_temp.recover(), 1, 'fixture: recovery settles it');
select is(pg_temp.status(pg_temp.turn('last')), 'succeeded', 'an answered last attempt is not failed as lease_expired');

-- A stored failure notice fails the turn with its code and text.
select pg_temp.post(5, 'failed');
select is(pg_temp.claim('failed'), pg_temp.turn('failed'), 'fixture: a turn runs');
select pg_temp.append('failed', 'system', 'notice', 'The AI provider did not respond.',
  '{"final": true, "step": 0, "code": "bot_turn_failed", "error_code": "provider_unavailable"}'::jsonb);
select pg_temp.expire(pg_temp.turn('failed'));
select is(pg_temp.recover(), 1, 'fixture: recovery settles it');
select is(pg_temp.status(pg_temp.turn('failed')), 'failed:provider_unavailable',
  'a turn with a stored failure notice fails with its code');
select is((select error_detail from public.bot_turns where id = pg_temp.turn('failed')),
  'The AI provider did not respond.', 'and with its text');

-- A code the turn cannot store counts as none, as in the runner.
select pg_temp.post(6, 'malformed');
select is(pg_temp.claim('malformed'), pg_temp.turn('malformed'), 'fixture: a turn runs');
select pg_temp.append('malformed', 'system', 'notice', 'Something happened.',
  '{"final": true, "step": 0, "error_code": "Not A Code"}'::jsonb);
select pg_temp.expire(pg_temp.turn('malformed'));
select is(pg_temp.recover(), 1, 'fixture: recovery settles it');
select is(pg_temp.status(pg_temp.turn('malformed')), 'succeeded', 'an unreadable error code does not block recovery');

-- Steps without a final message still requeue the turn.
select pg_temp.post(7, 'unfinished');
select is(pg_temp.claim('unfinished'), pg_temp.turn('unfinished'), 'fixture: a turn runs');
select pg_temp.append('unfinished', 'bot', 'tool_step', 'Read the inbox.', '{"step": 0}'::jsonb);
select pg_temp.expire(pg_temp.turn('unfinished'));
select is(pg_temp.recover(), 1, 'fixture: recovery requeues it');
select is(pg_temp.status(pg_temp.turn('unfinished')), 'queued', 'a turn without a final message is tried again');

select * from finish();
rollback;
