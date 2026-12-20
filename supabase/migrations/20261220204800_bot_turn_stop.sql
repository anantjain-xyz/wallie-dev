-- Migration: bot_turn_stop
--
-- Stop: the owner stops what their bot is doing in the thread
-- (docs/architecture/bots.md, "Stop"). `public.stop_bot_turn(p_bot_id,
-- p_turn_id)` cancels the named turn, if it is still queued or running, and
-- every other queued or running turn of the bot queued before it, as
-- `canceled` / `stopped_by_member`. A turn that already ended is left as it
-- is and reported with its real final status, so pressing Stop twice, or
-- racing the turn's own finish, never errors or rewrites history.
--
-- A running attempt loses its lease at once, exactly as archive_bot does
-- today: the turn is no longer `running`, so heartbeat_bot_turn returns null,
-- append_bot_turn_message raises PT409, finish_bot_turn returns false, and
-- every lease-fenced worker RPC (read tools, cards, notes, the thread summary,
-- begin_bot_model_call) refuses it. Messages and tool steps the turn already
-- appended stay. The usage ledger is not touched: every model call the
-- attempt began keeps its row and counts toward the owner's call cap, and
-- record_bot_model_call, fenced by the ids stored on the row rather than the
-- live lease, still records a call that answers after the stop, so its cost
-- counts toward the dollar limit.
--
-- Nothing else changes: claim_bot_turn only claims queued turns, so a stopped
-- queued turn is never claimed; a canceled turn is neither `running` nor a
-- queued member turn, so the next message enqueues and runs a new turn
-- normally; retry_bot_turn refuses a canceled turn (not_failed).
--
-- Lock order is every bot writer's: authorize, share-lock the owner's member
-- row, lock the bot row (internal.lock_owned_bot), then the turn rows.

set lock_timeout = '5s';

-- A turn as stop_bot_turn reports it: the columns members may read, never the
-- fencing ids or the retry request id.
create function internal.bot_turn_stop_view(p_turn public.bot_turns) returns jsonb
    language sql immutable
    set search_path to ''
    as $$
  select jsonb_build_object(
    'id', p_turn.id,
    'status', p_turn.status,
    'error_code', p_turn.error_code,
    'error_detail', p_turn.error_detail,
    'queued_at', p_turn.queued_at,
    'retry_of_turn_id', p_turn.retry_of_turn_id,
    'brief_of_message_id', p_turn.brief_of_message_id,
    'finished_at', p_turn.finished_at,
    'updated_at', p_turn.updated_at
  )
$$;

revoke all on function internal.bot_turn_stop_view(public.bot_turns) from public, anon, authenticated, service_role;

-- Stops the owner's bot turn and answers one of:
--   {status: 'stopped', stopped_turns, turn, turns}: the turn was queued or
--     running; it and every other queued or running turn of the bot queued
--     before it ((queued_at, id) order, brief and retry turns included) are
--     now canceled as stopped_by_member. `turn` is the named turn, `turns`
--     every turn this call stopped, oldest first.
--   {status: 'finished', stopped_turns: 0, turn, turns: []}: the turn had
--     already ended; nothing was changed and `turn` says how it ended.
--   {status: 'refused', reason: 'not_found'}: no such turn on this bot.
-- Owner only (42501, also for a missing bot), authorized before any lock. A
-- null turn id is 22023. Allowed on an archived bot and in a deleting
-- workspace: stopping only ever ends work. Turns queued after the named one,
-- such as a message the member sent from another tab after pressing Stop,
-- are left alone.
create function public.stop_bot_turn(p_bot_id uuid, p_turn_id uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  target public.bot_turns;
  stopped jsonb;
  stopped_count integer;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_turn_id is null then
    raise exception 'A turn is required.' using errcode = '22023';
  end if;
  bot := internal.lock_owned_bot(p_bot_id, false);

  select t.* into target from public.bot_turns t where t.id = p_turn_id and t.bot_id = bot.id for update;
  if not found then
    return jsonb_build_object('status', 'refused', 'reason', 'not_found');
  end if;
  if target.status not in ('queued', 'running') then
    return jsonb_build_object('status', 'finished', 'stopped_turns', 0,
      'turn', internal.bot_turn_stop_view(target), 'turns', '[]'::jsonb);
  end if;

  with canceled as (
    update public.bot_turns turn set status = 'canceled', finished_at = clock_timestamp(),
      error_code = 'stopped_by_member', error_detail = 'You stopped this reply.'
    where turn.bot_id = bot.id and turn.status in ('queued', 'running')
      and (turn.queued_at, turn.id) <= (target.queued_at, target.id)
    returning internal.bot_turn_stop_view(turn) as view, turn.queued_at, turn.id
  )
  select count(*)::integer,
    coalesce(jsonb_agg(canceled.view order by canceled.queued_at, canceled.id), '[]'::jsonb)
  into stopped_count, stopped
  from canceled;

  select t.* into strict target from public.bot_turns t where t.id = p_turn_id;
  return jsonb_build_object('status', 'stopped', 'stopped_turns', stopped_count,
    'turn', internal.bot_turn_stop_view(target), 'turns', stopped);
end;
$$;

revoke all on function public.stop_bot_turn(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.stop_bot_turn(uuid, uuid) to authenticated;
