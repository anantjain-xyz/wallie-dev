-- Migration: bot thread summary
--
-- A turn's model sees only the newest part of its thread (a bounded window of
-- messages and thread records). This migration stores, per bot, a rolling
-- summary of the older conversation that the runner writes with one extra
-- model call and puts in later turns' prompts as untrusted data
-- (docs/architecture/bots.md, "Thread summary").
--
-- 1. `public.bot_thread_summaries`: at most one row per bot, private to the
--    bot's owner like the rest of the bot (`internal.can_access_bot`), written
--    only through the RPCs below, deleted with the bot. `body` is at most
--    2,000 code points with the drafted-text rules of
--    `internal.bot_card_input_problem` (newlines and tabs allowed);
--    `covers_through_sequence` is the newest message the summary covers.
--    `revision` counts every write and clear, so a summary computed from an
--    older state cannot overwrite a newer one or a clear.
-- 2. `public.get_bot_thread_summary` (service role, lease fenced like the read
--    tools): the summary a turn reads. Separate from `begin_bot_turn`, which
--    this migration does not change.
-- 3. `public.save_bot_thread_summary` (service role, lease fenced like
--    `save_bot_note`): stores a new summary when the expected revision still
--    holds and the covered sequence moves forward; idempotent per turn and
--    step.
-- 4. `public.clear_bot_thread_summary` (authenticated, owner only): the Clear
--    button in the bot's settings. Safe to repeat.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- The longest summary, in code points. Mirrored by BOT_THREAD_SUMMARY_LIMITS
-- in src/lib/bots/contracts.ts; supabase/tests/bot_thread_summary.sql and
-- contracts.test.ts pin both.
create function internal.bot_thread_summary_limits(out max_chars integer)
    language sql immutable
    set search_path to ''
    as $$
  select 2000
$$;

revoke all on function internal.bot_thread_summary_limits() from public, anon, authenticated, service_role;

-- Why a text cannot be a summary, or null when it can: the drafted-text rules
-- of the card texts (empty, too_long, untrimmed, control_characters other
-- than newline and tab, invisible_characters).
create function internal.bot_thread_summary_problem(p_text text)
returns text
    language sql immutable
    set search_path to ''
    as $$
  select internal.bot_card_input_problem(p_text, (select l.max_chars from internal.bot_thread_summary_limits() l), false)
$$;

revoke all on function internal.bot_thread_summary_problem(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

create table public.bot_thread_summaries (
  bot_id uuid not null primary key,
  workspace_id uuid not null,
  -- The summary; null when there is none (never written, or cleared).
  body text constraint bot_thread_summaries_body_check
    check (body is null or internal.bot_thread_summary_problem(body) is null),
  -- The newest bot_messages.sequence the summary covers; 0 when there is none.
  covers_through_sequence integer not null default 0 check (covers_through_sequence >= 0),
  -- Bumped by every save and clear: the runner names the revision it read.
  revision integer not null default 0 check (revision >= 0),
  -- The turn and step that wrote the summary: a repeat of that write is a replay.
  turn_id uuid,
  step integer check (step >= 0),
  written_at timestamptz,
  cleared_at timestamptz,
  foreign key (bot_id, workspace_id) references public.bots(id, workspace_id) on delete cascade,
  constraint bot_thread_summaries_state_check check (
    (body is null and covers_through_sequence = 0 and turn_id is null and step is null and written_at is null)
    or (body is not null and covers_through_sequence > 0 and turn_id is not null and step is not null
      and written_at is not null)
  )
);

comment on table public.bot_thread_summaries is
  'A bot''s rolling summary of its older conversation, written by the turn runner with one model call. Private to the bot''s owner. Written only through save_bot_thread_summary and clear_bot_thread_summary.';

alter table public.bot_thread_summaries enable row level security;
revoke all on table public.bot_thread_summaries from public, anon, authenticated, service_role;
grant select on table public.bot_thread_summaries to authenticated, service_role;

create policy bot_thread_summaries_owner_read on public.bot_thread_summaries
  for select to authenticated using (internal.can_access_bot(bot_id));

-- The summary as the runner reads it: {summary, covers_through_sequence,
-- revision, written_at}; summary null and revision 0 when there is no row.
create function internal.bot_thread_summary_state(p_bot_id uuid)
returns jsonb
    language sql stable
    set search_path to ''
    as $$
  select coalesce(
    (select jsonb_build_object('summary', s.body, 'covers_through_sequence', s.covers_through_sequence,
       'revision', s.revision, 'written_at', s.written_at)
     from public.bot_thread_summaries s where s.bot_id = p_bot_id),
    jsonb_build_object('summary', null, 'covers_through_sequence', 0, 'revision', 0, 'written_at', null))
$$;

revoke all on function internal.bot_thread_summary_state(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Worker RPCs (service role only)
-- ---------------------------------------------------------------------------

-- The bot's summary for the turn holding this lease:
-- internal.bot_thread_summary_state. PT409 when the lease is lost, 42501 when
-- the bot was archived or its owner lost access (internal.bot_turn_owner).
create function public.get_bot_thread_summary(p_turn_id uuid, p_attempt_id uuid, p_lease_id uuid)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;
  return internal.bot_thread_summary_state(turn.bot_id);
end;
$$;

revoke all on function public.get_bot_thread_summary(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_bot_thread_summary(uuid, uuid, uuid) to service_role;

-- Replaces the bot's summary with one the turn holding this lease wrote at
-- p_step. Returns {status: 'saved', replayed, revision,
-- covers_through_sequence} or {status: 'refused', code, reason?, limit?,
-- revision?, covers_through_sequence?}, which writes nothing:
--   invalid_summary    reason summary_<problem>, limit for too_long
--   stale              the summary changed (saved by another turn, or
--                      cleared) since the runner read p_expected_revision
--   not_forward        p_covers_through_sequence does not move past what the
--                      stored summary covers: a summary never goes backwards
--
-- Fenced like save_bot_note: PT409 when the lease is lost (also rechecked
-- under the locks), 42501 when the bot was archived or the owner lost
-- access, 22023 for missing arguments or a covered sequence past the bot's
-- newest message. The stored summary written by this turn and step is a
-- replay: the same text and sequence return it (replayed true), anything else
-- is P0005. Lock order: the bot row, the turn row (share), the summary row.
create function public.save_bot_thread_summary(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_expected_revision integer,
  p_covers_through_sequence integer,
  p_summary text
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  current_summary public.bot_thread_summaries;
  problem text;
  next_revision integer;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_step is null or p_step < 0 or p_expected_revision is null or p_expected_revision < 0
    or p_covers_through_sequence is null or p_covers_through_sequence < 1 or p_summary is null then
    raise exception 'A step, an expected revision, a covered sequence and a summary are required.'
      using errcode = '22023';
  end if;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;

  -- Bot row, then turn row; the lease is checked again under the locks.
  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  if p_covers_through_sequence > bot.last_message_sequence then
    raise exception 'The covered sequence is past the bot''s newest message.' using errcode = '22023';
  end if;

  select s.* into current_summary from public.bot_thread_summaries s where s.bot_id = bot.id for update;
  if found and current_summary.turn_id = p_turn_id and current_summary.step = p_step then
    if current_summary.body is distinct from p_summary
      or current_summary.covers_through_sequence <> p_covers_through_sequence then
      raise exception 'This summary step was already used for different input.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'saved', 'replayed', true, 'revision', current_summary.revision,
      'covers_through_sequence', current_summary.covers_through_sequence);
  end if;

  problem := internal.bot_thread_summary_problem(p_summary);
  if problem is not null then
    return jsonb_build_object('status', 'refused', 'code', 'invalid_summary', 'reason', 'summary_' || problem)
      || case when problem = 'too_long'
        then jsonb_build_object('limit', (select l.max_chars from internal.bot_thread_summary_limits() l))
        else '{}'::jsonb end;
  end if;
  if coalesce(current_summary.revision, 0) <> p_expected_revision then
    return jsonb_build_object('status', 'refused', 'code', 'stale',
      'revision', coalesce(current_summary.revision, 0),
      'covers_through_sequence', coalesce(current_summary.covers_through_sequence, 0));
  end if;
  if p_covers_through_sequence <= coalesce(current_summary.covers_through_sequence, 0) then
    return jsonb_build_object('status', 'refused', 'code', 'not_forward',
      'revision', coalesce(current_summary.revision, 0),
      'covers_through_sequence', coalesce(current_summary.covers_through_sequence, 0));
  end if;

  next_revision := coalesce(current_summary.revision, 0) + 1;
  insert into public.bot_thread_summaries as s (bot_id, workspace_id, body, covers_through_sequence, revision,
    turn_id, step, written_at)
  values (bot.id, bot.workspace_id, p_summary, p_covers_through_sequence, next_revision, p_turn_id, p_step,
    clock_timestamp())
  on conflict (bot_id) do update set body = excluded.body,
    covers_through_sequence = excluded.covers_through_sequence, revision = excluded.revision,
    turn_id = excluded.turn_id, step = excluded.step, written_at = excluded.written_at;
  return jsonb_build_object('status', 'saved', 'replayed', false, 'revision', next_revision,
    'covers_through_sequence', p_covers_through_sequence);
end;
$$;

revoke all on function public.save_bot_thread_summary(uuid, uuid, uuid, integer, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_bot_thread_summary(uuid, uuid, uuid, integer, integer, integer, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPC: the owner clears the summary
-- ---------------------------------------------------------------------------

-- Clears the caller's bot's summary: the text and what it covered are
-- removed, the revision moves on (so a summary being written from the old
-- one is refused as stale), and the next summary starts from the oldest
-- message. The thread itself is not touched. Returns {status: 'cleared',
-- revision} or {status: 'already_clear', revision} when there was nothing to
-- clear (a repeat, or no summary yet), which changes nothing.
--
-- Owner only (42501), authorized before any lock like delete_bot_note.
-- Allowed on an archived bot and in a deleting workspace: it only removes
-- what the bot keeps about its owner. It never queues a turn and appends no
-- message. Lock order: the owner's member row (share), the bot row, then the
-- summary row.
create function public.clear_bot_thread_summary(p_bot_id uuid)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  current_summary public.bot_thread_summaries;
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
  select b.* into strict bot from public.bots b where b.id = p_bot_id for no key update;

  select s.* into current_summary from public.bot_thread_summaries s where s.bot_id = bot.id for update;
  if not found or current_summary.body is null then
    return jsonb_build_object('status', 'already_clear', 'revision', coalesce(current_summary.revision, 0));
  end if;
  update public.bot_thread_summaries s set body = null, covers_through_sequence = 0,
    revision = s.revision + 1, turn_id = null, step = null, written_at = null, cleared_at = clock_timestamp()
  where s.bot_id = bot.id;
  return jsonb_build_object('status', 'cleared', 'revision', current_summary.revision + 1);
end;
$$;

revoke all on function public.clear_bot_thread_summary(uuid) from public, anon, authenticated, service_role;
grant execute on function public.clear_bot_thread_summary(uuid) to authenticated;
