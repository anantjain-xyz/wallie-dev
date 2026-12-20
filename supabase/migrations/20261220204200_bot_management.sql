-- Migration: bot management
--
-- More than one bot per member (docs/architecture/bots.md, "Several bots").
-- Until now each member had exactly the default bot `ensure_my_bot` creates.
-- A member can now keep several private bots in a workspace, each with its own
-- name, instructions, conversation and usage. Nothing about who can read a bot
-- changes: a bot is still private to its one human owner.
--
-- 1. `create_bot`: a new non-default bot with a name and optional
--    instructions, idempotent by a request id (`bots.create_request_id` and a
--    digest of the normalized input). At most 10 active and 50 bots in all
--    per member and workspace (`internal.bot_limits`, PT429). Names are unique
--    per member and workspace, ignoring case (`bots_owner_name_unique`, 23505).
-- 2. `rename_bot`: the same name rules. The default bot keeps "Wallie"
--    (PT403): the product names the default bot, the nav label and the URL
--    after it.
-- 3. `archive_bot` / `unarchive_bot`: archiving cancels the bot's queued and
--    running turns as `bot_archived`; the default bot cannot be archived
--    (PT403). Unarchiving counts against the active cap.
-- 4. `list_my_bots`: the caller's bots in a workspace with what the switcher
--    and the nav badge need, including each bot's unread count.
-- 5. Session-event notices go to the owner's default bot only.
--
-- Lock order: the owner's member row (share), the owner's advisory lock (only
-- when creating or unarchiving, to serialize the caps), the workspace row
-- (share, admission), the bot row, then its turn rows: the order of every
-- other bot writer.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Columns and indexes
-- ---------------------------------------------------------------------------

-- The request that created a non-default bot, and a SHA-256 digest of the
-- normalized name and instructions it carried, so a repeated create returns
-- the same bot and a different input under the same id is refused.
alter table public.bots
  add column create_request_id uuid,
  add column create_request_digest bytea;

comment on column public.bots.create_request_id is
  'The create_bot request id that created this bot; null for default bots.';

-- Both columns were added just above and are null in every row.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_create_request_check
  check ((create_request_id is null) = (create_request_digest is null));

create unique index bots_create_request_per_owner
  on public.bots (owner_member_id, create_request_id) where create_request_id is not null;

-- One name per owner and workspace, ignoring case, so the switcher never shows
-- two bots a member cannot tell apart. Archived bots keep their name. Every
-- existing row is a default bot (one per owner and workspace), so none clash.
create unique index bots_owner_name_unique
  on public.bots (workspace_id, owner_member_id, lower(name));

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The caps per member and workspace, in one place. Mirrored by BOT_LIMITS in
-- src/features/bots/bot-management-contracts.ts; pgTAP pins both.
create function internal.bot_limits(out active_per_member integer, out total_per_member integer)
    language sql immutable
    set search_path to ''
    as $$
  select 10, 50
$$;

revoke all on function internal.bot_limits() from public, anon, authenticated, service_role;

-- A name as stored: white space (including the Unicode spaces
-- internal.bot_card_input_problem treats as space) trimmed from both ends.
create function internal.normalize_bot_name(p_name text) returns text
    language sql immutable
    set search_path to ''
    as $$
  select regexp_replace(p_name,
    '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
    '', 'g')
$$;

revoke all on function internal.normalize_bot_name(text) from public, anon, authenticated, service_role;

-- Raises 22023 unless the normalized name is 1-80 characters on one line with
-- no control, zero-width or bidirectional formatting characters (the rules of
-- drafted card text, internal.bot_card_input_problem). The detail names the
-- problem: empty, too_long, control_characters or invisible_characters.
create function internal.assert_bot_name(p_name text) returns void
    language plpgsql immutable
    set search_path to ''
    as $$
declare problem text;
begin
  problem := internal.bot_card_input_problem(p_name, 80, true);
  if problem is not null then
    raise exception 'A bot name needs 1 to 80 characters on one line, without control or invisible characters.'
      using errcode = '22023', detail = problem;
  end if;
end;
$$;

revoke all on function internal.assert_bot_name(text) from public, anon, authenticated, service_role;

-- Authorizes the caller as the bot's active human owner before taking any
-- lock (42501 otherwise, also for a missing bot), share-locks the owner's
-- member row, optionally takes the owner's advisory lock, then locks and
-- returns the bot row. The owner and workspace of a bot never change.
create function internal.lock_owned_bot(p_bot_id uuid, p_serialize_owner boolean) returns public.bots
    language plpgsql
    set search_path to ''
    as $$
declare
  bot public.bots;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  select b.* into bot from public.bots b where b.id = p_bot_id;
  if not found then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  perform 1 from public.workspace_members member
  where member.id = bot.owner_member_id and member.workspace_id = bot.workspace_id
    and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
  for share;
  if not found then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_serialize_owner then
    perform pg_advisory_xact_lock(hashtextextended('wallie.bot_owner:' || bot.owner_member_id::text, 0));
  end if;
  select b.* into strict bot from public.bots b where b.id = p_bot_id for no key update;
  return bot;
end;
$$;

revoke all on function internal.lock_owned_bot(uuid, boolean) from public, anon, authenticated, service_role;

-- Raises PT429 (detail active_limit) when the owner already has the most
-- active bots allowed. The caller holds the owner's advisory lock.
create function internal.assert_bot_active_capacity(p_workspace_id uuid, p_owner_member_id uuid) returns void
    language plpgsql
    set search_path to ''
    as $$
declare
  limits record;
  active_count integer;
begin
  select * into limits from internal.bot_limits();
  select count(*) into active_count from public.bots bot
  where (bot.workspace_id, bot.owner_member_id) = (p_workspace_id, p_owner_member_id) and bot.status = 'active';
  if active_count >= limits.active_per_member then
    raise exception 'You can have at most % active bots in a workspace. Archive one first.', limits.active_per_member
      using errcode = 'PT429', detail = 'active_limit';
  end if;
end;
$$;

revoke all on function internal.assert_bot_active_capacity(uuid, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPCs
-- ---------------------------------------------------------------------------

-- Creates a non-default bot for the caller in the workspace and returns it.
-- The name is trimmed and checked (22023); the instructions are normalized as
-- set_bot_instructions does (\n line endings, trimmed, no control characters
-- but newline and tab, at most 20,000 characters; 22023). A repeated request
-- id with the same normalized input returns the bot it created, even after a
-- rename or archive; different input is P0005. The caller's default bot is
-- created first if it does not exist yet, so "Wallie" stays its name. Refuses
-- a name the caller already uses, ignoring case (23505), more than the active
-- or total bots allowed (PT429, detail active_limit or total_limit), and a
-- deleting workspace (P0010). Requires active human membership (42501).
create function public.create_bot(
  p_workspace_id uuid,
  p_name text,
  p_instructions_md text,
  p_request_id uuid
) returns public.bots
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  limits record;
  name_value text;
  instructions_value text;
  digest bytea;
  bot public.bots;
  total_count integer;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  if p_request_id is null or p_name is null then
    raise exception 'A name and a request id are required.' using errcode = '22023';
  end if;
  name_value := internal.normalize_bot_name(p_name);
  instructions_value := btrim(replace(replace(coalesce(p_instructions_md, ''), E'\r\n', E'\n'), E'\r', E'\n'),
    E' \t\n');
  digest := sha256(convert_to(jsonb_build_array(name_value, instructions_value)::text, 'UTF8'));

  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active
  for share;
  if not found then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  -- One create or unarchive at a time per owner, so the caps cannot race.
  perform pg_advisory_xact_lock(hashtextextended('wallie.bot_owner:' || member.id::text, 0));

  select b.* into bot from public.bots b
  where b.owner_member_id = member.id and b.create_request_id = p_request_id;
  if found then
    if bot.create_request_digest <> digest then
      raise exception 'This request id was already used for different input.' using errcode = 'P0005';
    end if;
    return bot;
  end if;

  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform internal.assert_bot_name(name_value);
  if regexp_replace(instructions_value, E'[\n\t]', '', 'g') ~ '[\u0001-\u001f\u007f-\u009f]' then
    raise exception 'Instructions cannot contain control characters other than newline and tab.'
      using errcode = '22023';
  end if;
  if length(instructions_value) > 20000 then
    raise exception 'Instructions can be at most 20000 characters.' using errcode = '22023';
  end if;

  insert into public.bots (workspace_id, owner_member_id, is_default)
  values (p_workspace_id, member.id, true)
  on conflict (workspace_id, owner_member_id) where is_default do nothing;

  select * into limits from internal.bot_limits();
  perform internal.assert_bot_active_capacity(p_workspace_id, member.id);
  select count(*) into total_count from public.bots b
  where (b.workspace_id, b.owner_member_id) = (p_workspace_id, member.id);
  if total_count >= limits.total_per_member then
    raise exception 'You can have at most % bots in a workspace, archived ones included.', limits.total_per_member
      using errcode = 'PT429', detail = 'total_limit';
  end if;
  if exists (
    select 1 from public.bots b
    where (b.workspace_id, b.owner_member_id) = (p_workspace_id, member.id) and lower(b.name) = lower(name_value)
  ) then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end if;

  begin
    insert into public.bots (workspace_id, owner_member_id, name, is_default, instructions_md,
      create_request_id, create_request_digest)
    values (p_workspace_id, member.id, name_value, false, instructions_value, p_request_id, digest)
    returning * into bot;
  exception when unique_violation then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end;
  return bot;
end;
$$;

revoke all on function public.create_bot(uuid, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.create_bot(uuid, text, text, uuid) to authenticated;

-- Renames one of the caller's bots and returns it. Owner only (42501). The
-- default bot keeps its name (PT403). The name rules are create_bot's (22023,
-- 23505 for a name another of the caller's bots uses, ignoring case; changing
-- only the case of the bot's own name is allowed). The current name is a
-- no-op that succeeds. Archived bot P0003, deleting workspace P0010.
create function public.rename_bot(p_bot_id uuid, p_name text) returns public.bots
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  name_value text;
begin
  bot := internal.lock_owned_bot(p_bot_id, false);
  if p_name is null then
    raise exception 'A name is required.' using errcode = '22023';
  end if;
  if bot.is_default then
    raise exception 'The default bot keeps its name.' using errcode = 'PT403';
  end if;
  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);
  name_value := internal.normalize_bot_name(p_name);
  perform internal.assert_bot_name(name_value);
  if bot.name = name_value then return bot; end if;
  if exists (
    select 1 from public.bots b
    where (b.workspace_id, b.owner_member_id) = (bot.workspace_id, bot.owner_member_id)
      and b.id <> bot.id and lower(b.name) = lower(name_value)
  ) then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end if;
  begin
    update public.bots b set name = name_value where b.id = bot.id returning b.* into strict bot;
  exception when unique_violation then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end;
  return bot;
end;
$$;

revoke all on function public.rename_bot(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.rename_bot(uuid, text) to authenticated;

-- Archives one of the caller's bots and answers {id, status, canceled_turns}.
-- Owner only (42501); the default bot cannot be archived (PT403). Archiving
-- an archived bot is a no-op that succeeds. The bot's queued and running
-- turns are canceled as bot_archived: a running attempt then fails its lease
-- fence on the next heartbeat, append or finish and stops, and its usage is
-- not recorded, as for any canceled turn. Messages and cards stay; while the
-- bot is archived nobody can post to it or resolve its cards. Allowed in a
-- deleting workspace: it only stops work.
create function public.archive_bot(p_bot_id uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  canceled integer := 0;
begin
  bot := internal.lock_owned_bot(p_bot_id, false);
  if bot.is_default then
    raise exception 'The default bot cannot be archived.' using errcode = 'PT403';
  end if;
  if bot.status = 'active' then
    update public.bots b set status = 'archived' where b.id = bot.id returning b.* into strict bot;
    with stopped as (
      update public.bot_turns turn set status = 'canceled', finished_at = clock_timestamp(),
        error_code = 'bot_archived', error_detail = 'The bot was archived before it finished this reply.'
      where turn.bot_id = bot.id and turn.status in ('queued', 'running')
      returning 1
    )
    select count(*) into canceled from stopped;
  end if;
  return jsonb_build_object('id', bot.id, 'status', bot.status, 'canceled_turns', canceled);
end;
$$;

revoke all on function public.archive_bot(uuid) from public, anon, authenticated, service_role;
grant execute on function public.archive_bot(uuid) to authenticated;

-- Makes one of the caller's archived bots active again and answers {id,
-- status}. Owner only (42501). An active bot is a no-op that succeeds. Counts
-- against the active cap (PT429, detail active_limit); refused in a deleting
-- workspace (P0010). Turns canceled by archiving stay canceled: the owner
-- sends again.
create function public.unarchive_bot(p_bot_id uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
begin
  bot := internal.lock_owned_bot(p_bot_id, true);
  if bot.status = 'archived' then
    perform internal.assert_workspace_accepts_work(bot.workspace_id);
    perform internal.assert_bot_active_capacity(bot.workspace_id, bot.owner_member_id);
    update public.bots b set status = 'active' where b.id = bot.id returning b.* into strict bot;
  end if;
  return jsonb_build_object('id', bot.id, 'status', bot.status);
end;
$$;

revoke all on function public.unarchive_bot(uuid) from public, anon, authenticated, service_role;
grant execute on function public.unarchive_bot(uuid) to authenticated;

-- The caller's bots in the workspace, the default first, then oldest first:
-- name, status, unread count (internal.bot_unread_count, capped at 100), the
-- read marker, and when the newest message was written (null without
-- messages). No rows when the caller is not an active human member. Bounded
-- by the total cap. The nav badge sums the unread counts of active bots.
create function public.list_my_bots(p_workspace_id uuid)
returns table (
  bot_id uuid,
  name text,
  is_default boolean,
  status public.bot_status,
  unread integer,
  last_read_sequence integer,
  last_message_sequence integer,
  last_activity_at timestamptz,
  created_at timestamptz
)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  if auth.uid() is null or p_workspace_id is null then return; end if;
  return query
  select bot.id, bot.name, bot.is_default, bot.status,
    internal.bot_unread_count(bot.id, bot.last_read_sequence),
    bot.last_read_sequence, bot.last_message_sequence,
    (select message.created_at from public.bot_messages message
      where message.bot_id = bot.id and message.sequence = bot.last_message_sequence),
    bot.created_at
  from public.bots bot
  join public.workspace_members member on member.id = bot.owner_member_id
    and member.workspace_id = bot.workspace_id
  where bot.workspace_id = p_workspace_id
    and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
  order by bot.is_default desc, bot.created_at, bot.id;
end;
$$;

revoke all on function public.list_my_bots(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_my_bots(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Session-event notices: the default bot only
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220203900_bot_session_events except that recipients are
-- default bots only: a member hears about their sessions once, from Wallie,
-- however many bots they keep. Recipients are the active default bots of
-- active human members who can see the session
-- (internal.member_can_access_factory, as the read tools), and in addition:
--   reviewer: may review p_stage_id (internal.can_review_session_stage);
--   creator:  created the session (sessions.creator_member_id);
--   viewer:   nothing more (a pending clarification, as the Inbox shows it).
-- Recipients are read first (the review check share-locks live stage rows),
-- then the bot rows are locked in id order. Returns the notices appended.
create or replace function internal.append_bot_session_notice(
  p_session public.sessions,
  p_recipients text,
  p_stage_id uuid,
  p_event text,
  p_identity text,
  p_body text,
  p_payload jsonb
) returns integer
    language plpgsql
    set search_path to ''
    as $$
declare
  limits record;
  recipient_ids uuid[];
  bot public.bots;
  notice_request_id uuid;
  recent integer;
  appended integer := 0;
begin
  if p_recipients is null or p_recipients not in ('reviewer', 'creator', 'viewer') then
    raise exception 'Unknown recipient rule.' using errcode = '22023';
  end if;
  select * into limits from internal.bot_session_event_limits();
  select coalesce(array_agg(candidate.id order by candidate.id), '{}') into recipient_ids
  from (
    select bot_row.id
    from public.bots bot_row
    join public.workspace_members member on member.id = bot_row.owner_member_id
      and member.workspace_id = bot_row.workspace_id and member.kind = 'human' and member.is_active
    where bot_row.workspace_id = p_session.workspace_id
      and bot_row.is_default
      and bot_row.status = 'active'
      and (p_recipients <> 'creator' or member.id = p_session.creator_member_id)
      and internal.member_can_access_factory(p_session.workspace_id, p_session.factory_id, member.id)
      and (p_recipients <> 'reviewer'
        or internal.can_review_session_stage(p_session.id, p_session.workspace_id, p_stage_id, member))
    order by bot_row.created_at, bot_row.id
    limit limits.recipients_per_event
  ) candidate;

  for bot in
    select b.* from public.bots b where b.id = any(recipient_ids) order by b.id for no key update
  loop
    continue when bot.status <> 'active';
    notice_request_id := internal.bot_session_event_request_id(bot.id, p_event, p_identity);
    continue when exists (
      select 1 from public.bot_messages message
      where message.bot_id = bot.id and message.request_id = notice_request_id
    );
    select count(*) into recent from public.bot_messages message
    where message.bot_id = bot.id and message.author = 'system' and message.kind = 'notice'
      and message.payload->>'code' = 'session_event'
      and message.created_at > clock_timestamp() - interval '24 hours';
    continue when recent >= limits.per_bot_rolling_day;
    perform internal.append_bot_message(bot, null, notice_request_id, 'system', 'notice', p_body, p_payload);
    appended := appended + 1;
  end loop;
  return appended;
end;
$$;

revoke all on function internal.append_bot_session_notice(public.sessions, text, uuid, text, text, text, jsonb)
  from public, anon, authenticated, service_role;
