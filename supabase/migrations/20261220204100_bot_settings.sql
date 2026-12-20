-- Migration: bot settings
--
-- Three things the owner needs to run their bot (docs/architecture/bots.md):
--
-- 1. Instructions the owner can edit. `bots.instructions_revision` counts
--    saves, and `public.set_bot_instructions` (authenticated, owner only)
--    replaces `bots.instructions_md` only when the caller names the revision
--    they last saw, so two tabs cannot silently overwrite each other. The
--    column's own check (20,000 characters) stays the one SQL limit.
-- 2. Usage the owner can see. `public.get_bot_usage` (authenticated, owner
--    only) sums what finished turns recorded over the last 24 hours, 7 days
--    and 30 days by the database clock. A turn whose tokens or cost were not
--    recorded is counted as not recorded, never as zero.
-- 3. Try again on a failed turn. `bot_turns.retry_of_turn_id` links a new
--    turn to the failed turn whose member messages it answers, and
--    `public.retry_bot_turn` (authenticated, owner only) queues it. The
--    messages stay where they are: `internal.bot_turn_has_member_message`
--    follows the link, so the retry may propose cards exactly when the failed
--    turn could, and `begin_bot_turn` returns the newest member message the
--    turn answers so the worker reads the log up to it.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

-- Bumped by every save that changes the instructions. Existing bots start at 0.
alter table public.bots
  add column instructions_revision integer not null default 0;

comment on column public.bots.instructions_revision is
  'Saves of instructions_md so far. set_bot_instructions requires the revision the owner last saw.';

-- A retry turn answers the member messages of the failed turn it retries. A
-- turn is retried at most once (bot_turns_one_retry_per_turn), and the request
-- id makes retry_bot_turn idempotent per bot.
alter table public.bot_turns
  add column retry_of_turn_id uuid,
  add column retry_request_id uuid;

-- The columns were added just above and are null in every row, so validation
-- finds nothing to check, and bot_turns holds only recent bot turns.
-- squawk-ignore adding-foreign-key-constraint, constraint-missing-not-valid
alter table public.bot_turns add constraint bot_turns_retry_of_turn_fk foreign key (retry_of_turn_id, bot_id)
  references public.bot_turns(id, bot_id) on delete cascade;
-- Both columns are null in every row, which satisfies the check.
-- squawk-ignore constraint-missing-not-valid
alter table public.bot_turns add constraint bot_turns_retry_fields_check check ((retry_of_turn_id is null) = (retry_request_id is null));
-- retry_of_turn_id is null in every row, which satisfies the check.
-- squawk-ignore constraint-missing-not-valid
alter table public.bot_turns add constraint bot_turns_retry_not_self_check check (retry_of_turn_id is distinct from id);
-- The column was added just above with a constant default, so every row passes.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_instructions_revision_check check (instructions_revision >= 0);

create unique index bot_turns_one_retry_per_turn
  on public.bot_turns (retry_of_turn_id) where retry_of_turn_id is not null;
create unique index bot_turns_retry_request_per_bot
  on public.bot_turns (bot_id, retry_request_id) where retry_request_id is not null;

comment on column public.bot_turns.retry_of_turn_id is
  'The failed turn this turn retries. The retry answers that turn''s member messages, which stay linked to it.';

-- Members may see which turn retries which; the request id stays private.
grant select (retry_of_turn_id) on table public.bot_turns to authenticated;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- The newest member message a turn answers: the user messages linked to the
-- turn or, following retry_of_turn_id, to the failed turns it retries. Null
-- when it answers none. The chain only points at older turns of the same bot
-- and each turn is retried at most once; the depth bound is a backstop.
create function internal.bot_turn_member_message_sequence(p_turn_id uuid)
returns integer
    language sql stable
    set search_path to ''
    as $$
  with recursive chain(id, depth) as (
    select p_turn_id, 0
    union all
    select turn.retry_of_turn_id, chain.depth + 1
    from chain join public.bot_turns turn on turn.id = chain.id
    where turn.retry_of_turn_id is not null and chain.depth < 64
  )
  select max(message.sequence) from public.bot_messages message
  where message.turn_id in (select chain.id from chain) and message.author = 'user'
$$;

revoke all on function internal.bot_turn_member_message_sequence(uuid) from public, anon, authenticated, service_role;

-- Unchanged contract from 20261220203800_bot_action_cards.sql: true when the
-- member posted at least one message that this turn answers. A retry answers
-- the messages of the turn it retries, so the predicate follows the link and
-- is true for a retry exactly when it was true for the failed turn (or a
-- message the member posted while the retry was queued joined it).
create or replace function internal.bot_turn_has_member_message(p_turn_id uuid)
returns boolean
    language sql stable
    set search_path to ''
    as $$
  select internal.bot_turn_member_message_sequence(p_turn_id) is not null
$$;

revoke all on function internal.bot_turn_has_member_message(uuid) from public, anon, authenticated, service_role;

-- The bot_turns.error_code values a member may retry. Everything else needs
-- someone to act first (the OpenRouter key or credit) or did not fail (a
-- canceled turn). Mirrored by BOT_TURN_RETRYABLE_ERROR_CODES in
-- src/lib/bots/contracts.ts; pgTAP pins both.
create function internal.bot_turn_retryable_error_codes()
returns text[]
    language sql immutable
    set search_path to ''
    as $$
  select array['provider_unavailable', 'provider_invalid_response', 'turn_timeout', 'max_steps_exhausted',
    'message_conflict', 'internal_error', 'lease_expired']::text[]
$$;

revoke all on function internal.bot_turn_retryable_error_codes() from public, anon, authenticated, service_role;

-- The usage of a bot's turns that finished in [p_since, now]: counts per
-- outcome, and per axis the exact sum over the turns that recorded it, how
-- many turns that sum covers, and how many finished turns did not record it.
create function internal.bot_usage_window(p_bot_id uuid, p_window text, p_since timestamptz)
returns jsonb
    language sql stable
    set search_path to ''
    as $$
  select jsonb_build_object(
    'window', p_window,
    'since', p_since,
    'turns', jsonb_build_object(
      'finished', count(*),
      'succeeded', count(*) filter (where turn.status = 'succeeded'),
      'failed', count(*) filter (where turn.status = 'failed'),
      'canceled', count(*) filter (where turn.status = 'canceled')
    ),
    'input_tokens', jsonb_build_object(
      'sum', sum(turn.input_tokens),
      'recorded_turns', count(turn.input_tokens),
      'not_recorded_turns', count(*) - count(turn.input_tokens)
    ),
    'output_tokens', jsonb_build_object(
      'sum', sum(turn.output_tokens),
      'recorded_turns', count(turn.output_tokens),
      'not_recorded_turns', count(*) - count(turn.output_tokens)
    ),
    'cost_usd', jsonb_build_object(
      'sum', sum(turn.cost_usd),
      'recorded_turns', count(turn.cost_usd),
      'not_recorded_turns', count(*) - count(turn.cost_usd)
    )
  )
  from public.bot_turns turn
  where turn.bot_id = p_bot_id
    and turn.status in ('succeeded', 'failed', 'canceled')
    and turn.finished_at >= p_since
$$;

revoke all on function internal.bot_usage_window(uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds member_message_sequence
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220203800_bot_action_cards.sql except for
-- `member_message_sequence`, the newest member message the turn answers
-- (following retries). The runner reads the conversation up to it; messages
-- after it belong to the bot's next queued turn.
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
    'member_message_sequence', internal.bot_turn_member_message_sequence(turn.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Authenticated RPCs
-- ---------------------------------------------------------------------------

-- Replaces the caller's bot instructions and returns {instructions_md,
-- instructions_revision}. Owner only (42501), authorized before any lock like
-- post_bot_message. p_expected_revision must be the revision the owner last
-- saw (PT409 otherwise), unless the text is already what is stored, which is
-- a no-op that succeeds (so a retried save after a lost response is safe).
-- The text is normalized to \n line endings and trimmed; control characters
-- (C0, DEL and C1) other than newline and tab are refused (22023) rather than
-- stripped, so what is stored is what the owner typed. Text over the column's
-- 20,000 characters is refused (22023). Empty text clears them. An archived
-- bot is P0003; a deleting workspace P0010.
create function public.set_bot_instructions(
  p_bot_id uuid,
  p_instructions_md text,
  p_expected_revision integer
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  normalized text;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_instructions_md is null or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Instructions and the revision they replace are required.' using errcode = '22023';
  end if;
  normalized := btrim(replace(replace(p_instructions_md, E'\r\n', E'\n'), E'\r', E'\n'), E' \t\n');
  -- C0 and C1 controls and DEL, named explicitly so the result does not depend on the locale.
  if regexp_replace(normalized, E'[\n\t]', '', 'g') ~ '[\u0001-\u001f\u007f-\u009f]' then
    raise exception 'Instructions cannot contain control characters other than newline and tab.'
      using errcode = '22023';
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

  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  if bot.instructions_md = normalized then
    return jsonb_build_object('instructions_md', bot.instructions_md,
      'instructions_revision', bot.instructions_revision);
  end if;
  if bot.instructions_revision <> p_expected_revision then
    raise exception 'The instructions changed since they were read. Reload before saving.' using errcode = 'PT409';
  end if;

  begin
    update public.bots b set instructions_md = normalized, instructions_revision = b.instructions_revision + 1
    where b.id = bot.id
    returning b.* into strict bot;
  exception when check_violation then
    -- The column's check is the one length limit.
    raise exception 'Instructions can be at most 20000 characters.' using errcode = '22023';
  end;
  return jsonb_build_object('instructions_md', bot.instructions_md,
    'instructions_revision', bot.instructions_revision);
end;
$$;

revoke all on function public.set_bot_instructions(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_bot_instructions(uuid, text, integer) to authenticated;

-- What the caller's bot used: for the last 24 hours, 7 days and 30 days by
-- the database clock, the finished turns by outcome and, per axis (input
-- tokens, output tokens, cost in USD as OpenRouter reported it), the exact
-- sum over the turns that recorded it with the number of turns it covers and
-- the number that recorded nothing. A turn's usage is what its finishing
-- attempt measured; attempts that lost their lease are not included anywhere.
-- Also: turns queued or running now, and the model and time of the newest
-- answer (payload.model of the newest final bot message). Owner only
-- (42501); allowed on an archived bot and a deleting workspace, as reading is.
create function public.get_bot_usage(p_bot_id uuid)
returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  measured_at timestamptz := now();
  latest public.bot_messages;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  select b.* into bot from public.bots b where b.id = p_bot_id;
  if not found or not internal.can_access_bot(bot.id) then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;

  select message.* into latest from public.bot_messages message
  where message.bot_id = bot.id and message.author = 'bot' and message.kind = 'message'
    and message.payload->'final' = 'true'::jsonb
  order by message.sequence desc
  limit 1;

  return jsonb_build_object(
    'as_of', measured_at,
    'windows', jsonb_build_array(
      internal.bot_usage_window(bot.id, '24h', measured_at - interval '24 hours'),
      internal.bot_usage_window(bot.id, '7d', measured_at - interval '7 days'),
      internal.bot_usage_window(bot.id, '30d', measured_at - interval '30 days')
    ),
    'active_turns', (select count(*) from public.bot_turns turn
      where turn.bot_id = bot.id and turn.status in ('queued', 'running')),
    'latest_answer', case when latest.id is null then null else jsonb_build_object(
      'at', latest.created_at,
      'model', case when jsonb_typeof(latest.payload->'model') = 'string'
        then left(latest.payload->>'model', 200) end
    ) end
  );
end;
$$;

revoke all on function public.get_bot_usage(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_bot_usage(uuid) to authenticated;

-- Queues a new turn that answers the member messages of a failed turn, and
-- returns {status: 'queued', replayed, turn: {id, status, retry_of_turn_id,
-- queued_at, updated_at}} or {status: 'refused', reason}. The messages are
-- not moved; the new turn's retry_of_turn_id links it to the failed one.
--
-- Owner only (42501), authorized before any lock. A repeated p_request_id for
-- the same turn returns the stored retry (replayed), even after the bot was
-- archived; for another turn it is P0005. Then an archived bot is P0003 and a
-- deleting workspace P0010. Refusals, in order:
--   not_found          the turn is not one of this bot's
--   not_failed         the turn did not fail (still active, succeeded or canceled)
--   not_retryable      its error_code is not in bot_turn_retryable_error_codes()
--   already_retried    a retry of it exists (each failed turn is retried once)
--   not_newest         a later turn of the bot failed
--   nothing_to_answer  it answered no member message
--   newer_message      the member posted after the messages it answered
--   turn_active        the bot has a queued or running turn
-- The last refusal keeps one queued and one running turn per bot without
-- coalescing: whenever the earlier checks pass, an active turn could only be
-- one that answers no member message, so a retry is refused rather than
-- merged into it.
--
-- Lock order: the owner's member row (share), the bot row, the workspace
-- (deletion fence), then turn rows, as post_bot_message.
create function public.retry_bot_turn(p_bot_id uuid, p_turn_id uuid, p_request_id uuid)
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
    and (t.queued_at, t.id) > (target.queued_at, target.id)) then
    return jsonb_build_object('status', 'refused', 'reason', 'not_newest');
  end if;
  answered := internal.bot_turn_member_message_sequence(target.id);
  if answered is null then
    return jsonb_build_object('status', 'refused', 'reason', 'nothing_to_answer');
  end if;
  if exists (select 1 from public.bot_messages message where message.bot_id = bot.id
    and message.author = 'user' and message.sequence > answered) then
    return jsonb_build_object('status', 'refused', 'reason', 'newer_message');
  end if;
  if exists (select 1 from public.bot_turns t where t.bot_id = bot.id and t.status in ('queued', 'running')) then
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
