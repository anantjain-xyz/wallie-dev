-- Migration: bot_briefs
--
-- Briefs: when a session needs a member, their default bot reads the session
-- and writes a short brief next to the session-event notice
-- (docs/architecture/bots.md, "Briefs"). Approving, rejecting and every other
-- session change stay the member's clicks; a brief turn is read-only in SQL.
--
-- 1. `bots.briefs_enabled` (off by default, default bots only) and
--    `bots.briefs_revision`, changed by `public.set_bot_briefs` (authenticated,
--    owner only, revision-guarded like set_bot_instructions).
-- 2. `bot_turns.brief_of_message_id`: the session-event notice a brief turn
--    answers (wake_reason 'session_event'). One turn per notice
--    (`bot_turns_one_per_brief`). Brief turns do not count toward the one
--    queued turn per bot: a member's message never joins a brief turn, and
--    several briefs may wait. `internal.bot_turn_has_member_message` is false
--    for a brief turn, so cards and notes are refused (not_allowed_on_this_turn).
-- 3. `internal.append_bot_session_notice` queues the brief turn in the same
--    transaction as the notice, under the bot row lock, for the events in
--    `internal.bot_brief_events()` while the owner has briefs on and the bot is
--    under `internal.bot_brief_limits()` (20 brief turns per rolling 24 hours).
--    Over the cap the notice still arrives and no turn is queued.
-- 4. `claim_bot_turn` claims turns that answer a member (member messages and
--    Try again) before brief turns, oldest first within each group. Because a
--    bot may now hold several queued turns, it claims under the bot row lock,
--    so two workers never start two turns of one bot.
-- 5. Recovery, Try again and `begin_bot_turn` know about brief turns:
--    `begin_bot_turn` returns `brief` (the notice the turn answers).
--
-- Lock order is unchanged: the drain's advisory lock, outbox rows, plain reads
-- (and stage share locks), the recipient bot rows in id order, then the new
-- bot_messages and bot_turns rows. Inserting a turn waits on nothing another
-- bot writer holds after its bot row.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Columns, constraints and indexes
-- ---------------------------------------------------------------------------

alter table public.bots
  add column briefs_enabled boolean not null default false,
  add column briefs_revision integer not null default 0;

comment on column public.bots.briefs_enabled is
  'The owner asked the bot to write a brief for session-event notices. Default bots only; changed by set_bot_briefs.';
comment on column public.bots.briefs_revision is
  'Saves of briefs_enabled that changed it. set_bot_briefs requires the revision the owner last saw.';

-- Both columns were added just above with constant defaults, so every row passes.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_briefs_revision_check check (briefs_revision >= 0);
-- Every row has briefs_enabled false, which satisfies the check.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_briefs_default_only_check check (not briefs_enabled or is_default);

alter table public.bot_turns add column brief_of_message_id uuid;

comment on column public.bot_turns.brief_of_message_id is
  'The session-event notice this brief turn answers. Null for turns that answer member messages.';

-- The target of the turn's (brief_of_message_id, bot_id) foreign key: a brief
-- answers a notice of its own bot. Ids are already unique.
create unique index bot_messages_id_bot_unique on public.bot_messages (id, bot_id);

-- The column was added just above and is null in every row, so validation
-- finds nothing to check, and bot_turns holds only recent bot turns.
-- squawk-ignore adding-foreign-key-constraint, constraint-missing-not-valid
alter table public.bot_turns add constraint bot_turns_brief_of_message_fk foreign key (brief_of_message_id, bot_id)
  references public.bot_messages(id, bot_id) on delete cascade;
-- brief_of_message_id is null in every row, which satisfies the check.
-- squawk-ignore constraint-missing-not-valid
alter table public.bot_turns add constraint bot_turns_brief_shape_check check (
  brief_of_message_id is null or (wake_reason = 'session_event' and retry_of_turn_id is null)
);

create unique index bot_turns_one_per_brief
  on public.bot_turns (brief_of_message_id) where brief_of_message_id is not null;
create index bot_turns_brief_bot_created_idx
  on public.bot_turns (bot_id, created_at) where brief_of_message_id is not null;

-- At most one queued turn per bot that answers the member; brief turns queue
-- beside it. Created before the old index is dropped so the invariant never
-- lapses inside the transaction.
create unique index bot_turns_one_queued_member_turn_per_bot
  on public.bot_turns (bot_id) where status = 'queued' and brief_of_message_id is null;
drop index public.bot_turns_one_queued_per_bot;

-- Members may see which turns are briefs (the chat hides their failures).
grant select (brief_of_message_id) on table public.bot_turns to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The cap, in one place. per_bot_rolling_day: brief turns one bot may queue in
-- any rolling 24 hours; past it the notice still arrives and no turn is
-- queued. Mirrored by BOT_BRIEF_LIMITS in src/lib/bots/brief-contracts.ts;
-- pgTAP pins both.
create function internal.bot_brief_limits(out per_bot_rolling_day integer)
    language sql immutable
    set search_path to ''
    as $$
  select 20
$$;

revoke all on function internal.bot_brief_limits() from public, anon, authenticated, service_role;

-- The session events a brief is written for: the member has a decision to
-- make (review, answer, retry or let go). session_done is left out: nothing
-- waits on the member. Mirrored by BOT_BRIEF_EVENTS.
create function internal.bot_brief_events()
returns text[]
    language sql immutable
    set search_path to ''
    as $$
  select array['review_ready', 'clarification_asked', 'run_failed']::text[]
$$;

revoke all on function internal.bot_brief_events() from public, anon, authenticated, service_role;

-- Unchanged from 20261220203500_bots.sql except that brief turns are skipped:
-- a member's message joins or creates the bot's one queued member turn, never
-- a brief turn, so the brief turn stays read-only.
create or replace function internal.enqueue_bot_turn(p_bot public.bots, p_wake_reason public.bot_turn_wake_reason)
returns uuid
    language plpgsql
    set search_path to ''
    as $$
declare turn_id uuid;
begin
  select turn.id into turn_id from public.bot_turns turn
  where turn.bot_id = p_bot.id and turn.status = 'queued' and turn.brief_of_message_id is null for update;
  if found then return turn_id; end if;
  insert into public.bot_turns (bot_id, workspace_id, wake_reason)
  values (p_bot.id, p_bot.workspace_id, p_wake_reason)
  returning id into turn_id;
  return turn_id;
end;
$$;

revoke all on function internal.enqueue_bot_turn(public.bots, public.bot_turn_wake_reason)
  from public, anon, authenticated, service_role;

-- Unchanged from 20261220204100_bot_settings.sql except that a brief turn
-- never answers a member message, whatever is linked to it: it cannot propose
-- a card or save or forget a note.
create or replace function internal.bot_turn_has_member_message(p_turn_id uuid)
returns boolean
    language sql stable
    set search_path to ''
    as $$
  select not exists (
      select 1 from public.bot_turns turn where turn.id = p_turn_id and turn.brief_of_message_id is not null
    )
    and internal.bot_turn_member_message_sequence(p_turn_id) is not null
$$;

revoke all on function internal.bot_turn_has_member_message(uuid) from public, anon, authenticated, service_role;

-- Unchanged from 20261220203500_bots.sql except for brief turns. A member
-- turn whose lease expired is canceled as superseded only when the bot has a
-- queued member turn (a queued brief reads nothing of the member's). A brief
-- turn is requeued (several may wait), unless it used its 3 attempts.
create or replace function internal.recover_expired_bot_turns(p_limit integer) returns integer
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
    elsif turn.brief_of_message_id is null and exists (
      select 1 from public.bot_turns queued
      where queued.bot_id = turn.bot_id and queued.status = 'queued' and queued.brief_of_message_id is null
    ) then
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
-- Claim order: the member first
-- ---------------------------------------------------------------------------

-- Changed from 20261220203500_bots.sql in two ways.
--
-- The order: a ready turn that answers the member (a message or Try again) is
-- claimed before any brief turn, so a member's message never waits behind a
-- backlog of briefs. Within each group the oldest ready turn goes first, and
-- a requeued turn keeps its place. A bot still runs one turn at a time, so a
-- member turn can wait for at most the one brief already running for its bot.
--
-- Per-bot serialization: a bot may now hold several queued turns (briefs
-- beside its one member turn), so two workers claiming at once could each pick
-- a different turn of the same bot, and the second would fail on
-- bot_turns_one_running_per_bot. Each candidate is therefore claimed under its
-- bot row lock (the lock every other bot writer takes first), skipping a bot
-- another transaction holds, and the turn is read again under that lock: a
-- turn of that bot that started meanwhile is seen and the candidate is passed
-- over. A skipped candidate is claimed by a later call.
create or replace function public.claim_bot_turn() returns table (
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
  candidate record;
  claimed public.bot_turns;
  owner_id uuid;
  opened_at timestamptz;
begin
  perform internal.recover_expired_bot_turns(32);
  if not exists (select 1 from public.bot_turns queued where queued.status = 'queued') then
    return;
  end if;

  for candidate in
    select turn.id, turn.bot_id from public.bot_turns turn
    join public.bots bot on bot.id = turn.bot_id and bot.status = 'active'
    join public.workspace_members member on member.id = bot.owner_member_id
      and member.workspace_id = bot.workspace_id and member.kind = 'human' and member.is_active
    join public.workspaces workspace on workspace.id = turn.workspace_id and workspace.deletion_requested_at is null
    where turn.status = 'queued'
      and turn.attempt_count < 3
      and not exists (select 1 from public.bot_turns running
        where running.bot_id = turn.bot_id and running.status = 'running')
    order by (turn.brief_of_message_id is not null), turn.queued_at, turn.id
    limit 32
  loop
    perform 1 from public.bots bot
    where bot.id = candidate.bot_id and bot.status = 'active' for no key update skip locked;
    if not found then continue; end if;
    select turn.* into claimed from public.bot_turns turn
    where turn.id = candidate.id and turn.status = 'queued' and turn.attempt_count < 3
      and not exists (select 1 from public.bot_turns running
        where running.bot_id = turn.bot_id and running.status = 'running')
    for update of turn skip locked;
    if not found then continue; end if;

    -- Hold the deletion fence until commit; skip a workspace whose fence is busy.
    perform 1 from public.workspaces workspace
    where workspace.id = claimed.workspace_id and workspace.deletion_requested_at is null for share skip locked;
    if found then exit; end if;
    claimed := null;
  end loop;
  if claimed.id is null then return; end if;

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

-- ---------------------------------------------------------------------------
-- Session-event notices: queue a brief
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204300_bot_management.sql except that, after a new
-- notice is appended, a brief turn is queued for it when the event is in
-- internal.bot_brief_events(), the bot's owner has briefs on, and the bot
-- queued fewer than internal.bot_brief_limits() brief turns in the last 24
-- hours. Both checks run under the bot row lock, so a burst of events cannot
-- pass the cap. A redelivered event appends nothing and queues nothing: the
-- notice's request id already exists. Recipients are unchanged.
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
  brief_limits record;
  recipient_ids uuid[];
  bot public.bots;
  notice public.bot_messages;
  notice_request_id uuid;
  recent integer;
  appended integer := 0;
begin
  if p_recipients is null or p_recipients not in ('reviewer', 'creator', 'viewer') then
    raise exception 'Unknown recipient rule.' using errcode = '22023';
  end if;
  select * into limits from internal.bot_session_event_limits();
  select * into brief_limits from internal.bot_brief_limits();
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
    notice := internal.append_bot_message(bot, null, notice_request_id, 'system', 'notice', p_body, p_payload);
    appended := appended + 1;

    if bot.briefs_enabled and bot.is_default and p_event = any(internal.bot_brief_events()) then
      select count(*) into recent from public.bot_turns turn
      where turn.bot_id = bot.id and turn.brief_of_message_id is not null
        and turn.created_at > clock_timestamp() - interval '24 hours';
      if recent < brief_limits.per_bot_rolling_day then
        insert into public.bot_turns (bot_id, workspace_id, wake_reason, brief_of_message_id)
        values (bot.id, bot.workspace_id, 'session_event', notice.id)
        on conflict (brief_of_message_id) where brief_of_message_id is not null do nothing;
      end if;
    end if;
  end loop;
  return appended;
end;
$$;

revoke all on function internal.append_bot_session_notice(public.sessions, text, uuid, text, text, text, jsonb)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds brief
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204200_bot_memory.sql except for `brief`: null for a
-- turn that answers the member, and for a brief turn the notice it answers,
-- {notice_message_id, notice_sequence, notice, event, session, stage?,
-- artifact?, reason?}, copied from the notice row (written in SQL from
-- database values). The runner treats every field as untrusted data.
create or replace function public.begin_bot_turn(p_turn_id uuid, p_attempt_id uuid, p_lease_id uuid)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  bot public.bots;
  turn public.bot_turns;
  workspace public.workspaces;
  cipher text;
  factory_list jsonb;
  brief jsonb;
begin
  begin
    owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  exception
    when sqlstate 'PT409' then return null;
    when insufficient_privilege then
      -- Heartbeat cancels the turn as authorization_revoked under the lease.
      perform public.heartbeat_bot_turn(p_turn_id, p_attempt_id, p_lease_id);
      return null;
  end;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;
  select b.* into strict bot from public.bots b where b.id = turn.bot_id;
  select w.* into strict workspace from public.workspaces w where w.id = bot.workspace_id;
  select secret.encrypted_value into cipher from public.workspace_secrets secret
  where (secret.workspace_id, secret.key) = (bot.workspace_id, 'OPENROUTER_API_KEY');

  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', listed.slug, 'name', listed.name, 'status', listed.status
    ) order by listed.is_default desc, listed.name, listed.id), '[]'::jsonb)
  into factory_list
  from (
    select f.* from public.factories f
    where f.workspace_id = bot.workspace_id
      and internal.member_can_access_factory(f.workspace_id, f.id, owner.id)
    order by f.is_default desc, f.name, f.id
    limit 50
  ) listed;

  if turn.brief_of_message_id is not null then
    select jsonb_strip_nulls(jsonb_build_object(
        'notice_message_id', notice.id,
        'notice_sequence', notice.sequence,
        'notice', notice.body_md,
        'event', notice.payload->'event',
        'session', notice.payload->'session',
        'stage', notice.payload->'stage',
        'artifact', notice.payload->'artifact',
        'reason', notice.payload->'reason'
      ))
    into brief
    from public.bot_messages notice
    where (notice.id, notice.bot_id) = (turn.brief_of_message_id, bot.id);
  end if;

  return jsonb_build_object(
    'bot_id', bot.id,
    'bot_name', bot.name,
    'instructions_md', bot.instructions_md,
    'workspace_id', workspace.id,
    'workspace_slug', workspace.slug,
    'workspace_name', workspace.name,
    'owner_member_id', owner.id,
    'owner_name', coalesce(nullif(btrim(owner.full_name), ''), nullif(btrim(owner.username), '')),
    'owner_role', owner.role,
    'factories', factory_list,
    'encrypted_openrouter_api_key', cipher,
    'lease_expires_at', turn.lease_expires_at,
    'deadline_at', turn.deadline_at,
    'writes_allowed', internal.bot_turn_has_member_message(turn.id),
    'member_message_sequence', internal.bot_turn_member_message_sequence(turn.id),
    'notes', internal.bot_note_list(bot.id),
    'brief', brief
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Try again: brief turns do not get in the way
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204100_bot_settings.sql except for brief turns. A
-- brief turn answers no member message, so retrying one is refused as
-- nothing_to_answer (its failure is quiet: the notice is already there). A
-- failed brief turn does not make a member turn not_newest, and only a queued
-- member turn or a running turn is turn_active: a queued brief never blocks
-- Try again, and the retry is claimed before it.
create or replace function public.retry_bot_turn(p_bot_id uuid, p_turn_id uuid, p_request_id uuid)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  target public.bot_turns;
  retry public.bot_turns;
  answered integer;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_turn_id is null or p_request_id is null then
    raise exception 'A turn and a request id are required.' using errcode = '22023';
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
  select b.* into strict bot from public.bots b where b.id = p_bot_id for no key update;

  select t.* into retry from public.bot_turns t
  where t.bot_id = bot.id and t.retry_request_id = p_request_id;
  if found then
    if retry.retry_of_turn_id is distinct from p_turn_id then
      raise exception 'This retry request id was already used for another turn.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'queued', 'replayed', true, 'turn', jsonb_build_object(
      'id', retry.id, 'status', retry.status, 'retry_of_turn_id', retry.retry_of_turn_id,
      'queued_at', retry.queued_at, 'updated_at', retry.updated_at));
  end if;

  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  select t.* into target from public.bot_turns t where t.id = p_turn_id and t.bot_id = bot.id for update;
  if not found then
    return jsonb_build_object('status', 'refused', 'reason', 'not_found');
  end if;
  if target.status <> 'failed' then
    return jsonb_build_object('status', 'refused', 'reason', 'not_failed');
  end if;
  if not (target.error_code = any(internal.bot_turn_retryable_error_codes())) then
    return jsonb_build_object('status', 'refused', 'reason', 'not_retryable');
  end if;
  if exists (select 1 from public.bot_turns t where t.retry_of_turn_id = target.id) then
    return jsonb_build_object('status', 'refused', 'reason', 'already_retried');
  end if;
  if exists (select 1 from public.bot_turns t where t.bot_id = bot.id and t.status = 'failed'
    and t.brief_of_message_id is null
    and (t.queued_at, t.id) > (target.queued_at, target.id)) then
    return jsonb_build_object('status', 'refused', 'reason', 'not_newest');
  end if;
  answered := case when target.brief_of_message_id is null
    then internal.bot_turn_member_message_sequence(target.id) end;
  if answered is null then
    return jsonb_build_object('status', 'refused', 'reason', 'nothing_to_answer');
  end if;
  if exists (select 1 from public.bot_messages message where message.bot_id = bot.id
    and message.author = 'user' and message.sequence > answered) then
    return jsonb_build_object('status', 'refused', 'reason', 'newer_message');
  end if;
  if exists (select 1 from public.bot_turns t where t.bot_id = bot.id
    and (t.status = 'running' or (t.status = 'queued' and t.brief_of_message_id is null))) then
    return jsonb_build_object('status', 'refused', 'reason', 'turn_active');
  end if;

  insert into public.bot_turns (bot_id, workspace_id, wake_reason, retry_of_turn_id, retry_request_id)
  values (bot.id, bot.workspace_id, 'user_message', target.id, p_request_id)
  returning * into retry;
  return jsonb_build_object('status', 'queued', 'replayed', false, 'turn', jsonb_build_object(
    'id', retry.id, 'status', retry.status, 'retry_of_turn_id', retry.retry_of_turn_id,
    'queued_at', retry.queued_at, 'updated_at', retry.updated_at));
end;
$$;

revoke all on function public.retry_bot_turn(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.retry_bot_turn(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The switch
-- ---------------------------------------------------------------------------

-- Turns briefs on or off for the caller's default bot and answers
-- {briefs_enabled, briefs_revision, canceled_turns}. Owner only (42501),
-- authorized before any lock. Only the default bot gets session-event notices,
-- so only it takes briefs (PT403 for any other bot). p_expected_revision must
-- be the revision the owner last saw (PT409 otherwise), unless the value is
-- already stored, which is a no-op that succeeds (a replayed save is
-- harmless). Turning briefs on is refused in a deleting workspace (P0010);
-- turning them off is always allowed, and cancels the bot's queued brief turns
-- as briefs_off (a running one finishes). 22023 for a null value or a
-- negative revision. Lock order: the owner's member row (share), the bot row,
-- then turn rows, as the other bot writers.
create function public.set_bot_briefs(p_bot_id uuid, p_enabled boolean, p_expected_revision integer)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  canceled integer := 0;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_enabled is null or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'A value and the revision it replaces are required.' using errcode = '22023';
  end if;
  bot := internal.lock_owned_bot(p_bot_id, false);
  if not bot.is_default then
    raise exception 'Only the default bot writes briefs.' using errcode = 'PT403';
  end if;
  if bot.briefs_enabled = p_enabled then
    return jsonb_build_object('briefs_enabled', bot.briefs_enabled, 'briefs_revision', bot.briefs_revision,
      'canceled_turns', 0);
  end if;
  if bot.briefs_revision <> p_expected_revision then
    raise exception 'The setting changed since it was read. Reload before saving.' using errcode = 'PT409';
  end if;
  if p_enabled then
    perform internal.assert_workspace_accepts_work(bot.workspace_id);
  end if;

  update public.bots b set briefs_enabled = p_enabled, briefs_revision = b.briefs_revision + 1
  where b.id = bot.id
  returning b.* into strict bot;
  if not p_enabled then
    with stopped as (
      update public.bot_turns turn set status = 'canceled', finished_at = clock_timestamp(),
        error_code = 'briefs_off', error_detail = 'Briefs were turned off before this brief started.'
      where turn.bot_id = bot.id and turn.status = 'queued' and turn.brief_of_message_id is not null
      returning 1
    )
    select count(*) into canceled from stopped;
  end if;
  return jsonb_build_object('briefs_enabled', bot.briefs_enabled, 'briefs_revision', bot.briefs_revision,
    'canceled_turns', canceled);
end;
$$;

revoke all on function public.set_bot_briefs(uuid, boolean, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_bot_briefs(uuid, boolean, integer) to authenticated;
