-- The bot reply stream's private Realtime topic (migration
-- 20261221004400_bot_reply_stream, docs/architecture/bots.md "Reply stream"):
-- only the bot's owner receives on `bot:<bot id>`, nobody in a browser sends.
--
-- Realtime authorizes a private channel by row level security on
-- `realtime.messages`, in a transaction where it sets the caller's role and
-- JWT claims (`request.jwt.claims`) and the channel's topic
-- (`realtime.topic`, read by `realtime.topic()`), then checks that the caller
-- can select (receive) or insert (send) a broadcast row of that topic. These
-- tests do the same: a broadcast row per topic is inserted as postgres, and
-- each caller looks for it with the same settings.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0800000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.topic(bot_n integer) returns text language sql immutable as $$
  select 'bot:' || pg_temp.id(bot_n)::text
$$;

-- Whether user n (null: anon) can receive a row of `target_topic` with
-- `extension`, as Realtime checks it with `realtime.topic` = `channel_topic`.
create function pg_temp.receives(
  user_n integer,
  target_topic text,
  extension text default 'broadcast',
  channel_topic text default null
) returns boolean language plpgsql as $$
declare
  seen boolean;
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', case when user_n is null
    then json_build_object('role', 'anon')
    else json_build_object('sub', pg_temp.id(user_n), 'role', 'authenticated') end::text, true);
  perform set_config('realtime.topic', coalesce(channel_topic, target_topic), true);
  if user_n is null then
    set local role anon;
  else
    set local role authenticated;
  end if;
  select exists (
    select 1 from realtime.messages message
    where message.topic = target_topic and message.extension = receives.extension
  ) into seen;
  reset role;
  return seen;
end;
$$;

-- Whether user n can send (insert) a broadcast on `target_topic`.
create function pg_temp.sends(user_n integer, target_topic text) returns boolean
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', case when user_n is null
    then json_build_object('role', 'anon')
    else json_build_object('sub', pg_temp.id(user_n), 'role', 'authenticated') end::text, true);
  perform set_config('realtime.topic', target_topic, true);
  if user_n is null then
    set local role anon;
  else
    set local role authenticated;
  end if;
  begin
    insert into realtime.messages(topic, extension, event, payload, private)
    values (target_topic, 'broadcast', 'reply_delta', '{}'::jsonb, true);
  exception when insufficient_privilege then
    reset role;
    return false;
  end;
  reset role;
  return true;
end;
$$;

-- W1 (101): user 1 owner, 2 admin, 3 member, 5 member (deactivated later).
-- W2 (102): user 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'reply-stream-' || n || '@example.test' from generate_series(1, 5) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'reply-stream-one', 'Reply stream one'),
  (pg_temp.id(102), 'reply-stream-two', 'Reply stream two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'admin', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true);

-- Bot 201: member 3's. Bot 202: member 3's, archived. Bot 203: member 5's.
-- Bot 204: workspace owner 1's.
insert into public.bots(id, workspace_id, owner_member_id, name, status) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.id(3), 'Helper', 'active'),
  (pg_temp.id(202), pg_temp.id(101), pg_temp.id(3), 'Old helper', 'archived'),
  (pg_temp.id(203), pg_temp.id(101), pg_temp.id(5), 'Fives', 'active'),
  (pg_temp.id(204), pg_temp.id(101), pg_temp.id(1), 'Owners', 'active');

-- One broadcast row per topic, and a presence row on bot 201's topic.
insert into realtime.messages(topic, extension, event, payload, private)
select topic, 'broadcast', 'reply_delta', '{}'::jsonb, true
from unnest(array[
  pg_temp.topic(201), pg_temp.topic(202), pg_temp.topic(203), pg_temp.topic(204),
  'bot:' || upper(pg_temp.id(201)::text),
  'bot:' || pg_temp.id(201)::text || '-x',
  'bot:not-a-uuid',
  'bot:',
  'session:' || pg_temp.id(201)::text,
  'bot:' || pg_temp.id(999)::text
]) topic;
insert into realtime.messages(topic, extension, event, payload, private)
values (pg_temp.topic(201), 'presence', 'sync', '{}'::jsonb, true);

-- ===========================================================================
-- Catalog
-- ===========================================================================
select policies_are('realtime', 'messages', array['bot_owner_receives_reply_stream'],
  'realtime.messages has only the reply stream policy');
select is(
  (select array_agg(cmd || ':' || array_to_string(roles, ',')) from pg_policies
    where schemaname = 'realtime' and tablename = 'messages'
      and policyname = 'bot_owner_receives_reply_stream'),
  array['SELECT:authenticated'],
  'the reply stream policy is select-only, for authenticated');
-- A future send policy must keep `bot:` topics out, and update this check.
select is(
  (select count(*) from pg_policies
    where schemaname = 'realtime' and tablename = 'messages'
      and cmd in ('INSERT', 'UPDATE', 'ALL')
      and roles && array['authenticated', 'anon', 'public']::name[]),
  0::bigint,
  'no policy lets a browser role send on realtime.messages');

-- ===========================================================================
-- Receiving
-- ===========================================================================
select ok(pg_temp.receives(3, pg_temp.topic(201)), 'the owner receives on their bot''s topic');
select ok(not pg_temp.receives(1, pg_temp.topic(201)),
  'the workspace owner does not receive on a member''s bot topic');
select ok(not pg_temp.receives(2, pg_temp.topic(201)),
  'a workspace admin does not receive on a member''s bot topic');
select ok(not pg_temp.receives(5, pg_temp.topic(201)),
  'another member of the workspace does not receive on it');
select ok(not pg_temp.receives(4, pg_temp.topic(201)),
  'a member of another workspace does not receive on it');
select ok(not pg_temp.receives(null, pg_temp.topic(201)), 'anon does not receive on it');
select ok(pg_temp.receives(1, pg_temp.topic(204)) and not pg_temp.receives(3, pg_temp.topic(204)),
  'the workspace owner receives on their own bot''s topic only');

-- can_access_bot does not look at the bot's status: the owner of an archived
-- bot still reads its thread, so they still receive on its topic.
select ok(pg_temp.receives(3, pg_temp.topic(202)),
  'an archived bot''s owner still receives on its topic (can_access_bot ignores status)');
select ok(not pg_temp.receives(5, pg_temp.topic(202)),
  'nobody else receives on an archived bot''s topic');

select ok(not pg_temp.receives(3, 'bot:' || upper(pg_temp.id(201)::text)),
  'an uppercase bot topic is not a bot topic');
select ok(not pg_temp.receives(3, 'bot:' || pg_temp.id(201)::text || '-x'),
  'a bot topic with trailing text is denied, not an error');
select ok(not pg_temp.receives(3, 'bot:not-a-uuid'), 'a malformed bot topic is denied');
select ok(not pg_temp.receives(3, 'bot:'), 'an empty bot id is denied');
select ok(not pg_temp.receives(3, 'session:' || pg_temp.id(201)::text),
  'another kind of topic naming the bot is denied');
select ok(not pg_temp.receives(3, 'bot:' || pg_temp.id(999)::text), 'an unknown bot is denied');
select ok(not pg_temp.receives(3, pg_temp.topic(201), 'presence'),
  'presence on a bot topic is denied: broadcast only');
select ok(not pg_temp.receives(3, pg_temp.topic(203), 'broadcast', pg_temp.topic(201)),
  'being allowed on one bot''s topic shows no row of another topic');

-- A deactivated member no longer receives on their own bot's topic.
select ok(pg_temp.receives(5, pg_temp.topic(203)), 'an active member receives on their bot''s topic');
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select ok(not pg_temp.receives(5, pg_temp.topic(203)),
  'once deactivated, they no longer receive on it');

-- ===========================================================================
-- Sending
-- ===========================================================================
select ok(not pg_temp.sends(3, pg_temp.topic(201)), 'the owner cannot send on their bot''s topic');
select ok(not pg_temp.sends(1, pg_temp.topic(201)), 'the workspace owner cannot send on it');
select ok(not pg_temp.sends(null, pg_temp.topic(201)), 'anon cannot send on it');

select * from finish();
rollback;
