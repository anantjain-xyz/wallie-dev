-- Migration: bots
--
-- Persistent bots (docs/architecture/bots.md). Each workspace member gets a
-- private bot, shown as "Wallie", that they chat with and that later drives
-- their sessions. This migration adds the database layer only.
--
-- 1. `public.bots`: one row per bot, owned by exactly one human
--    `workspace_members` row. At most one default bot per owner and
--    workspace; the schema allows more non-default bots later.
-- 2. `public.bot_messages`: the bot's append-only conversation log, ordered
--    by a per-bot `sequence` allocated under the bot row lock. Every message
--    carries a request id, so a retried append returns the original row.
-- 3. `public.bot_turns`: the leased turn queue. A turn is one wake of the bot:
--    the worker claims it, builds context, runs the model, appends messages
--    and finishes it. At most one queued and one running turn per bot.
--    Claim, heartbeat, append and finish are fenced by the attempt and lease
--    ids, so a worker that lost its lease cannot write.
-- 4. Only the owner can read their bot, its messages and its turns, through
--    `internal.can_access_bot`. Workspace owners and admins cannot. No browser
--    role writes the tables directly: `ensure_my_bot` and `post_bot_message`
--    are the authenticated write path; the worker uses the service-role RPCs.
-- 5. `bot_messages` and `bot_turns` join the realtime publication, so the
--    owner's browser can subscribe. RLS applies to realtime.

set lock_timeout = '5s';

create type public.bot_status as enum ('active', 'archived');
create type public.bot_message_author as enum ('user', 'bot', 'system');
create type public.bot_message_kind as enum ('message', 'tool_step', 'card', 'notice');
create type public.bot_turn_wake_reason as enum ('user_message', 'session_event');
create type public.bot_turn_status as enum ('queued', 'running', 'succeeded', 'failed', 'canceled');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.bots (
  id uuid not null default gen_random_uuid() primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_member_id uuid not null references public.workspace_members(id) on delete cascade,
  name text not null default 'Wallie' check (
    length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'
  ),
  is_default boolean not null default false,
  status public.bot_status not null default 'active',
  instructions_md text not null default '' check (length(instructions_md) <= 20000),
  -- The sequence of the latest message. Appends bump it under the row lock.
  last_message_sequence integer not null default 0 check (last_message_sequence >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id)
);

comment on table public.bots is
  'Persistent bots. Private to owner_member_id: only that active human member can read the bot, its messages and its turns. Written only through ensure_my_bot and the bot RPCs.';

create unique index bots_one_default_per_owner
  on public.bots (workspace_id, owner_member_id) where is_default;
create index bots_owner_member_idx on public.bots (owner_member_id);

create table public.bot_turns (
  id uuid not null default gen_random_uuid() primary key,
  bot_id uuid not null,
  workspace_id uuid not null,
  wake_reason public.bot_turn_wake_reason not null,
  status public.bot_turn_status not null default 'queued',
  -- Claims so far, including the current one. Recovery stops at 3.
  attempt_count integer not null default 0 check (attempt_count between 0 and 3),
  -- Fencing for the current attempt. Set by claim, cleared by requeue, and
  -- kept after finish so a late writer still fails the fence.
  attempt_id uuid,
  lease_id uuid,
  lease_expires_at timestamptz,
  deadline_at timestamptz,
  queued_at timestamptz not null default clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  -- Usage the finishing attempt reported. Null means unavailable, never zero.
  input_tokens bigint check (input_tokens >= 0),
  output_tokens bigint check (output_tokens >= 0),
  cost_usd numeric check (cost_usd >= 0),
  error_code text check (error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  error_detail text check (length(error_detail) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, bot_id),
  foreign key (bot_id, workspace_id) references public.bots(id, workspace_id) on delete cascade,
  check ((status in ('queued', 'running')) = (finished_at is null)),
  check (num_nonnulls(attempt_id, lease_id, lease_expires_at, deadline_at) in (0, 4)),
  check (status <> 'running' or (lease_id is not null and started_at is not null and attempt_count >= 1)),
  check (status <> 'queued' or lease_id is null),
  check (deadline_at is null or lease_expires_at <= deadline_at),
  check ((status in ('failed', 'canceled')) = (error_code is not null)),
  check (error_detail is null or error_code is not null),
  check (status not in ('queued', 'running')
    or num_nonnulls(input_tokens, output_tokens, cost_usd) = 0)
);

comment on table public.bot_turns is
  'Leased bot turn queue. At most one queued and one running turn per bot. Written only through the bot RPCs.';
comment on column public.bot_turns.input_tokens is
  'Input tokens the finishing attempt reported; null when unavailable. Usage of attempts that lost their lease is not recorded.';

create unique index bot_turns_one_queued_per_bot on public.bot_turns (bot_id) where status = 'queued';
create unique index bot_turns_one_running_per_bot on public.bot_turns (bot_id) where status = 'running';
create index bot_turns_queued_order_idx on public.bot_turns (queued_at, id) where status = 'queued';
create index bot_turns_running_lease_idx on public.bot_turns (lease_expires_at, id) where status = 'running';
create index bot_turns_bot_created_idx on public.bot_turns (bot_id, created_at desc, id desc);

create table public.bot_messages (
  id uuid not null default gen_random_uuid() primary key,
  bot_id uuid not null,
  workspace_id uuid not null,
  sequence integer not null check (sequence > 0),
  request_id uuid not null,
  author public.bot_message_author not null,
  kind public.bot_message_kind not null,
  body_md text not null check (length(body_md) <= 16000),
  payload jsonb not null default '{}'::jsonb check (
    jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 32768
  ),
  turn_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  unique (bot_id, sequence),
  unique (bot_id, request_id),
  foreign key (bot_id, workspace_id) references public.bots(id, workspace_id) on delete cascade,
  foreign key (turn_id, bot_id) references public.bot_turns(id, bot_id) on delete cascade,
  check (kind <> 'message' or btrim(body_md, E' \t\r\n') <> ''),
  check (author <> 'user' or kind = 'message'),
  check (author = 'system' or turn_id is not null)
);

comment on table public.bot_messages is
  'Append-only bot conversation log, ordered by sequence per bot. Written only through post_bot_message and append_bot_turn_message.';

create index bot_messages_turn_idx on public.bot_messages (turn_id) where turn_id is not null;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- The owner is a human member of the bot's workspace, and a bot never moves
-- to another workspace or owner. Named to sort after bots_workspace_admission.
create function internal.enforce_bot_refs() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if tg_op = 'UPDATE' and (new.workspace_id, new.owner_member_id) is distinct from (old.workspace_id, old.owner_member_id) then
    raise exception 'A bot cannot change its workspace or owner.' using errcode = '23514';
  end if;
  perform 1 from public.workspace_members member
  where member.id = new.owner_member_id and member.workspace_id = new.workspace_id and member.kind = 'human';
  if not found then
    raise exception 'A bot owner must be a human member of the bot''s workspace.' using errcode = '23503';
  end if;
  return new;
end;
$$;

revoke all on function internal.enforce_bot_refs() from public, anon, authenticated, service_role;

create trigger bots_workspace_admission before insert on public.bots
  for each row execute function internal.guard_workspace_work_admission();
create trigger bots_workspace_refs before insert or update of workspace_id, owner_member_id on public.bots
  for each row execute function internal.enforce_bot_refs();
create trigger bots_touch_updated_at before update on public.bots
  for each row execute function internal.touch_updated_at();

create trigger bot_turns_workspace_admission before insert or update of status on public.bot_turns
  for each row when (new.status in ('queued', 'running'))
  execute function internal.guard_workspace_work_admission();
create trigger bot_turns_touch_updated_at before update on public.bot_turns
  for each row execute function internal.touch_updated_at();

create function internal.preserve_bot_message_history() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  -- Deleting the bot (directly, or with its owner or workspace) removes its log.
  if tg_op = 'DELETE' and not exists (select 1 from public.bots bot where bot.id = old.bot_id) then
    return old;
  end if;
  raise exception 'Bot conversation history is append-only.' using errcode = '23514';
end;
$$;

revoke all on function internal.preserve_bot_message_history() from public, anon, authenticated, service_role;

create trigger preserve_bot_messages before update or delete on public.bot_messages
  for each row execute function internal.preserve_bot_message_history();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

-- RLS helper: true when the caller is the bot's owner, an active human member
-- of the bot's workspace. Workspace role does not matter: owners and admins
-- see only their own bots.
create function internal.can_access_bot(target_bot_id uuid) returns boolean
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  return exists (
    select 1 from public.bots bot
    join public.workspace_members member on member.id = bot.owner_member_id
    where bot.id = target_bot_id
      and member.workspace_id = bot.workspace_id
      and member.user_id = (select auth.uid())
      and member.kind = 'human'
      and member.is_active
  );
end;
$$;

comment on function internal.can_access_bot(uuid) is
  'RLS helper: true when the caller is the active human member who owns the bot. Workspace owners and admins get no extra access.';

revoke all on function internal.can_access_bot(uuid) from public, anon, authenticated, service_role;
grant execute on function internal.can_access_bot(uuid) to authenticated;

alter table public.bots enable row level security;
alter table public.bot_turns enable row level security;
alter table public.bot_messages enable row level security;

revoke all on table public.bots from public, anon, authenticated, service_role;
revoke all on table public.bot_turns from public, anon, authenticated, service_role;
revoke all on table public.bot_messages from public, anon, authenticated, service_role;

grant select on table public.bots to authenticated, service_role;
grant select on table public.bot_messages to authenticated, service_role;
-- The attempt and lease ids are worker fencing tokens: members read every
-- other column, so RLS-client reads and realtime payloads omit them.
grant select (
  id, bot_id, workspace_id, wake_reason, status, attempt_count, lease_expires_at, deadline_at,
  queued_at, started_at, finished_at, input_tokens, output_tokens, cost_usd, error_code, error_detail,
  created_at, updated_at
) on table public.bot_turns to authenticated;
grant select on table public.bot_turns to service_role;

create policy bots_owner_read on public.bots
  for select to authenticated using (internal.can_access_bot(id));
create policy bot_turns_owner_read on public.bot_turns
  for select to authenticated using (internal.can_access_bot(bot_id));
create policy bot_messages_owner_read on public.bot_messages
  for select to authenticated using (internal.can_access_bot(bot_id));

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- Appends one message to a bot's log, or returns the message already stored
-- under the same request id. The caller holds the bot row lock.
create function internal.append_bot_message(
  p_bot public.bots,
  p_turn_id uuid,
  p_request_id uuid,
  p_author public.bot_message_author,
  p_kind public.bot_message_kind,
  p_body_md text,
  p_payload jsonb
) returns public.bot_messages
    language plpgsql
    set search_path to ''
    as $$
declare
  prior public.bot_messages;
  appended public.bot_messages;
  next_sequence integer;
begin
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select message.* into prior from public.bot_messages message
  where message.bot_id = p_bot.id and message.request_id = p_request_id;
  if found then
    if (prior.author, prior.kind, prior.body_md, prior.payload, prior.turn_id)
      is distinct from (p_author, p_kind, p_body_md, coalesce(p_payload, '{}'::jsonb), p_turn_id) then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return prior;
  end if;

  update public.bots bot set last_message_sequence = bot.last_message_sequence + 1
  where bot.id = p_bot.id returning bot.last_message_sequence into strict next_sequence;
  insert into public.bot_messages (bot_id, workspace_id, sequence, request_id, author, kind, body_md, payload, turn_id)
  values (p_bot.id, p_bot.workspace_id, next_sequence, p_request_id, p_author, p_kind, p_body_md,
    coalesce(p_payload, '{}'::jsonb), p_turn_id)
  returning * into appended;
  return appended;
end;
$$;

revoke all on function internal.append_bot_message(public.bots, uuid, uuid, public.bot_message_author,
  public.bot_message_kind, text, jsonb) from public, anon, authenticated, service_role;

-- Returns the bot's queued turn, enqueueing one when there is none. A running
-- turn does not absorb new work: the queued turn runs after it. Every enqueue
-- path holds the bot row lock, so the one-queued-turn index never races.
create function internal.enqueue_bot_turn(p_bot public.bots, p_wake_reason public.bot_turn_wake_reason)
returns uuid
    language plpgsql
    set search_path to ''
    as $$
declare turn_id uuid;
begin
  select turn.id into turn_id from public.bot_turns turn
  where turn.bot_id = p_bot.id and turn.status = 'queued' for update;
  if found then return turn_id; end if;
  insert into public.bot_turns (bot_id, workspace_id, wake_reason)
  values (p_bot.id, p_bot.workspace_id, p_wake_reason)
  returning id into turn_id;
  return turn_id;
end;
$$;

revoke all on function internal.enqueue_bot_turn(public.bots, public.bot_turn_wake_reason)
  from public, anon, authenticated, service_role;

-- Requeues or closes running turns whose lease expired. A turn that used all
-- 3 attempts fails. A turn whose bot already has a queued turn is canceled as
-- superseded: the queued turn reads the same log, and requeueing would break
-- the one-queued-turn invariant. A turn in a workspace being deleted is
-- canceled. Lock order matches the writers: bot row, then turn row.
create function internal.recover_expired_bot_turns(p_limit integer) returns integer
    language plpgsql
    set search_path to ''
    as $$
declare
  candidate record;
  turn public.bot_turns;
  recovered integer := 0;
begin
  for candidate in
    select expired.id, expired.bot_id, expired.workspace_id from public.bot_turns expired
    where expired.status = 'running' and expired.lease_expires_at <= clock_timestamp()
    order by expired.lease_expires_at, expired.id
    limit greatest(1, least(coalesce(p_limit, 32), 100))
  loop
    perform 1 from public.bots bot where bot.id = candidate.bot_id for no key update skip locked;
    if not found then continue; end if;
    select expired.* into turn from public.bot_turns expired
    where expired.id = candidate.id and expired.status = 'running'
      and expired.lease_expires_at <= clock_timestamp()
    for update skip locked;
    if not found then continue; end if;

    if turn.attempt_count >= 3 then
      update public.bot_turns set status = 'failed', finished_at = clock_timestamp(), error_code = 'lease_expired',
        error_detail = 'The turn stopped responding on each of its 3 attempts and was not retried.'
      where id = turn.id;
    elsif exists (select 1 from public.bot_turns queued where queued.bot_id = turn.bot_id and queued.status = 'queued') then
      update public.bot_turns set status = 'canceled', finished_at = clock_timestamp(), error_code = 'superseded',
        error_detail = 'The turn stopped responding; the bot''s next queued turn picks up its messages.'
      where id = turn.id;
    else
      -- SHARE conflicts with the deletion fence, so the requeue below cannot
      -- race a deletion request.
      perform 1 from public.workspaces workspace
      where workspace.id = turn.workspace_id and workspace.deletion_requested_at is null for share;
      if found then
        update public.bot_turns set status = 'queued', attempt_id = null, lease_id = null,
          lease_expires_at = null, deadline_at = null
        where id = turn.id;
      else
        update public.bot_turns set status = 'canceled', finished_at = clock_timestamp(),
          error_code = 'workspace_deleting', error_detail = 'The workspace is being deleted.'
        where id = turn.id;
      end if;
    end if;
    recovered := recovered + 1;
  end loop;
  return recovered;
end;
$$;

revoke all on function internal.recover_expired_bot_turns(integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPCs
-- ---------------------------------------------------------------------------

-- Returns the caller's default bot in the workspace, creating it on first use.
create function public.ensure_my_bot(p_workspace_id uuid) returns public.bots
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  bot public.bots;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active
  for share;
  if not found then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;

  select b.* into bot from public.bots b
  where (b.workspace_id, b.owner_member_id) = (p_workspace_id, member.id) and b.is_default;
  if found then return bot; end if;

  insert into public.bots (workspace_id, owner_member_id, is_default)
  values (p_workspace_id, member.id, true)
  on conflict (workspace_id, owner_member_id) where is_default do nothing;
  -- Separate statement so a concurrent winner's row is visible.
  select b.* into strict bot from public.bots b
  where (b.workspace_id, b.owner_member_id) = (p_workspace_id, member.id) and b.is_default;
  return bot;
end;
$$;

revoke all on function public.ensure_my_bot(uuid) from public, anon, authenticated, service_role;
grant execute on function public.ensure_my_bot(uuid) to authenticated;

-- Appends the owner's message and returns it. The message's turn_id is the
-- queued turn that will answer it: the bot's existing queued turn, or a new
-- one (also while another turn is running). A repeated request id with the
-- same body returns the original message.
create function public.post_bot_message(p_bot_id uuid, p_body_md text, p_request_id uuid)
returns public.bot_messages
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  prior public.bot_messages;
  turn_id uuid;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  -- Authorize before locking, so a caller who is not the owner never holds the
  -- bot row. The owner and workspace of a bot never change.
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
  select b.* into strict bot from public.bots b where b.id = p_bot_id for no key update;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id and message.request_id = p_request_id;
  if found then
    if prior.author <> 'user' or prior.body_md is distinct from p_body_md then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return prior;
  end if;

  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  if p_body_md is null or btrim(p_body_md, E' \t\r\n') = '' or length(p_body_md) > 16000 then
    raise exception 'A message needs between 1 and 16000 characters.' using errcode = '22023';
  end if;
  -- Also when the message joins an existing queued turn, which skips the
  -- bot_turns admission trigger.
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  turn_id := internal.enqueue_bot_turn(bot, 'user_message');
  return internal.append_bot_message(bot, turn_id, p_request_id, 'user', 'message', p_body_md, '{}'::jsonb);
end;
$$;

revoke all on function public.post_bot_message(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.post_bot_message(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Worker RPCs (service role only)
-- ---------------------------------------------------------------------------

-- Claims the oldest ready queued turn and starts its next attempt: a 90-second
-- lease, renewable by heartbeat up to a 15-minute attempt deadline. Recovers
-- expired leases first. A turn is ready when its bot is active, its owner is
-- an active member, its workspace is not being deleted, and the bot has no
-- running turn. Returns no row when nothing is ready.
create function public.claim_bot_turn() returns table (
  turn_id uuid,
  bot_id uuid,
  workspace_id uuid,
  owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason,
  attempt_count integer,
  attempt_id uuid,
  lease_id uuid,
  lease_expires_at timestamptz,
  deadline_at timestamptz
)
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  claimed public.bot_turns;
  owner_id uuid;
  opened_at timestamptz;
begin
  perform internal.recover_expired_bot_turns(32);
  if not exists (select 1 from public.bot_turns queued where queued.status = 'queued') then
    return;
  end if;

  select turn.* into claimed from public.bot_turns turn
  join public.bots bot on bot.id = turn.bot_id and bot.status = 'active'
  join public.workspace_members member on member.id = bot.owner_member_id
    and member.workspace_id = bot.workspace_id and member.kind = 'human' and member.is_active
  join public.workspaces workspace on workspace.id = turn.workspace_id and workspace.deletion_requested_at is null
  where turn.status = 'queued'
    and turn.attempt_count < 3
    and not exists (select 1 from public.bot_turns running
      where running.bot_id = turn.bot_id and running.status = 'running')
  order by turn.queued_at, turn.id
  limit 1
  for update of turn skip locked;
  if not found then return; end if;

  -- Hold the deletion fence until commit; skip a workspace whose fence is busy.
  perform 1 from public.workspaces workspace
  where workspace.id = claimed.workspace_id and workspace.deletion_requested_at is null for share skip locked;
  if not found then return; end if;

  opened_at := clock_timestamp();
  update public.bot_turns turn set status = 'running', attempt_count = turn.attempt_count + 1,
    attempt_id = gen_random_uuid(), lease_id = gen_random_uuid(),
    lease_expires_at = opened_at + interval '90 seconds', deadline_at = opened_at + interval '15 minutes',
    started_at = coalesce(turn.started_at, opened_at)
  where turn.id = claimed.id
  returning * into claimed;
  select bot.owner_member_id into owner_id from public.bots bot where bot.id = claimed.bot_id;

  return query select claimed.id, claimed.bot_id, claimed.workspace_id, owner_id, claimed.wake_reason,
    claimed.attempt_count, claimed.attempt_id, claimed.lease_id, claimed.lease_expires_at, claimed.deadline_at;
end;
$$;

revoke all on function public.claim_bot_turn() from public, anon, authenticated, service_role;
grant execute on function public.claim_bot_turn() to service_role;

-- Extends the current attempt's lease by 90 seconds, capped at its deadline.
-- Returns the new expiry, or null when the caller no longer holds the lease or
-- the deadline has passed. When the bot was archived, its owner lost active
-- membership, or the workspace is being deleted, the turn is canceled with
-- authorization_revoked and null is returned: the worker must stop.
create function public.heartbeat_bot_turn(p_turn_id uuid, p_attempt_id uuid, p_lease_id uuid)
returns timestamptz
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  turn public.bot_turns;
  renewed_at timestamptz;
begin
  select t.* into turn from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for update;
  if not found then return null; end if;

  if not exists (
    select 1 from public.bots bot
    join public.workspace_members member on member.id = bot.owner_member_id
      and member.workspace_id = bot.workspace_id and member.kind = 'human' and member.is_active
    join public.workspaces workspace on workspace.id = bot.workspace_id and workspace.deletion_requested_at is null
    where bot.id = turn.bot_id and bot.status = 'active'
  ) then
    update public.bot_turns set status = 'canceled', finished_at = clock_timestamp(),
      error_code = 'authorization_revoked',
      error_detail = 'The bot, its owner''s membership or its workspace is no longer available.'
    where id = turn.id;
    return null;
  end if;

  renewed_at := least(clock_timestamp() + interval '90 seconds', turn.deadline_at);
  if renewed_at <= clock_timestamp() then return null; end if;
  update public.bot_turns set lease_expires_at = greatest(lease_expires_at, renewed_at)
  where id = turn.id returning lease_expires_at into renewed_at;
  return renewed_at;
end;
$$;

revoke all on function public.heartbeat_bot_turn(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.heartbeat_bot_turn(uuid, uuid, uuid) to service_role;

-- Appends a bot or system message to the turn's bot log under a live lease.
-- A repeated request id with the same input returns the original message.
-- Raises PT409 when the caller no longer holds the lease.
create function public.append_bot_turn_message(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_request_id uuid,
  p_author public.bot_message_author,
  p_kind public.bot_message_kind,
  p_body_md text,
  p_payload jsonb default '{}'::jsonb
) returns public.bot_messages
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owning_bot_id uuid;
  bot public.bots;
begin
  if p_author is null or p_author = 'user' then
    raise exception 'A turn appends bot or system messages only.' using errcode = '22023';
  end if;
  if p_kind is null or p_body_md is null then
    raise exception 'A message kind and body are required.' using errcode = '22023';
  end if;
  select t.bot_id into owning_bot_id from public.bot_turns t where t.id = p_turn_id;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  select b.* into strict bot from public.bots b where b.id = owning_bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  return internal.append_bot_message(bot, p_turn_id, p_request_id, p_author, p_kind, p_body_md, p_payload);
end;
$$;

revoke all on function public.append_bot_turn_message(uuid, uuid, uuid, uuid, public.bot_message_author,
  public.bot_message_kind, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.append_bot_turn_message(uuid, uuid, uuid, uuid, public.bot_message_author,
  public.bot_message_kind, text, jsonb) to service_role;

-- Finishes the current attempt as succeeded or failed with the usage it
-- measured (null when unavailable). A failure needs an error code; its detail
-- is shown to the owner, so it must not contain secrets, and is cut to 2000
-- characters. Returns false when the caller no longer holds the lease.
create function public.finish_bot_turn(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_status public.bot_turn_status,
  p_input_tokens bigint default null,
  p_output_tokens bigint default null,
  p_cost_usd numeric default null,
  p_error_code text default null,
  p_error_detail text default null
) returns boolean
    language plpgsql security definer
    set search_path to ''
    as $$
declare finished_id uuid;
begin
  if p_status is null or p_status not in ('succeeded', 'failed') then
    raise exception 'A turn finishes as succeeded or failed.' using errcode = '22023';
  end if;
  if (p_status = 'failed') <> (p_error_code is not null) or (p_error_detail is not null and p_error_code is null) then
    raise exception 'A failed turn needs an error code; a succeeded turn takes none.' using errcode = '22023';
  end if;
  update public.bot_turns t set status = p_status, finished_at = clock_timestamp(),
    input_tokens = p_input_tokens, output_tokens = p_output_tokens, cost_usd = p_cost_usd,
    error_code = p_error_code, error_detail = left(nullif(p_error_detail, ''), 2000)
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  returning t.id into finished_id;
  return finished_id is not null;
end;
$$;

revoke all on function public.finish_bot_turn(uuid, uuid, uuid, public.bot_turn_status, bigint, bigint, numeric,
  text, text) from public, anon, authenticated, service_role;
grant execute on function public.finish_bot_turn(uuid, uuid, uuid, public.bot_turn_status, bigint, bigint, numeric,
  text, text) to service_role;

-- Recovers up to p_limit (at most 100) running turns whose lease expired and
-- returns how many it changed. claim_bot_turn also runs it.
create function public.recover_expired_bot_turns(p_limit integer default 32) returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  return internal.recover_expired_bot_turns(p_limit);
end;
$$;

revoke all on function public.recover_expired_bot_turns(integer) from public, anon, authenticated, service_role;
grant execute on function public.recover_expired_bot_turns(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------

alter publication supabase_realtime add table only public.bot_messages;
alter publication supabase_realtime add table only public.bot_turns;
