-- Migration: bot_card_sent_text
--
-- Editable card drafts (docs/architecture/bots.md, "Text cards"). A member may
-- change a text card's drafted text before Confirm; what their browser sends
-- to their own route is what they confirmed. `resolve_bot_card` now records
-- that text, so the thread and the bot's next turns know what was really sent.
--
-- `public.resolve_bot_card` gains `p_sent_text text default null`:
--
-- * Only for a text card (request_changes feedback, answer_clarification
--   answer, new_session prompt) and only with `confirmed` or `failed`: a
--   failed send may still have gone out (`unconfirmed`). Any other card, or
--   `dismissed`, refuses a sent text (22023).
-- * Validated exactly as the card's own drafted text was when the card was
--   stored: `internal.bot_card_input_problem` with that field's limit from
--   `internal.bot_card_input_limits()` (22023 on any problem). The text is
--   never repaired: the browser trims it before sending, as the routes do.
-- * A sent text equal to the drafted text is "not edited" and stored as
--   nothing, so the notice is the same as before. An edited text is stored
--   in the `card_resolved` notice's payload as `sent_text`. Existing notices
--   stay valid: no `sent_text` means the drafted text was sent.
-- * A repeat must match the stored notice in every argument, as before: the
--   same outcome, result code and (normalized) sent text returns the stored
--   notice; anything different, including another sent text, is P0005 and
--   never overwrites it.
--
-- The 4-argument signature is dropped (a 4-argument call would otherwise be
-- ambiguous); named calls with the old arguments resolve to the new one.
-- Grants, `security definer`, the empty search_path and every other check
-- are unchanged.

set lock_timeout = '5s';

-- Safe to drop: the only caller is the card resolution route, which calls by
-- name, and a call with the old four named arguments resolves to the
-- replacement below. Keeping both would make those calls ambiguous.
-- squawk-ignore ban-drop-function
drop function public.resolve_bot_card(uuid, uuid, text, text);

-- Records the owner's outcome for one of their bot's cards: confirmed (the
-- member's route accepted the action), dismissed, or failed (the route
-- refused it; p_result_code is a short code such as stale). For a text card,
-- p_sent_text is the text the member's browser sent when it differs from the
-- drafted text. Appends a system notice with no turn, keyed by the card's
-- resolution_request_id, so a card has at most one resolution: the same call
-- again returns the stored notice, and a different outcome, code or sent text
-- is P0005. Owner only (42501). A card that is not the bot's is P0002. An
-- archived bot is P0003 and a deleting workspace P0010, unless the call
-- repeats a stored resolution. Never enqueues a turn.
create function public.resolve_bot_card(
  p_bot_id uuid,
  p_card_message_id uuid,
  p_outcome text,
  p_result_code text default null,
  p_sent_text text default null
) returns public.bot_messages
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  card public.bot_messages;
  prior public.bot_messages;
  resolution_id uuid;
  limits record;
  drafted text;
  text_limit integer;
  sent text;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_card_message_id is null or p_outcome is null or p_outcome not in ('confirmed', 'dismissed', 'failed') then
    raise exception 'A card and an outcome of confirmed, dismissed or failed are required.' using errcode = '22023';
  end if;
  if p_result_code is not null and p_result_code !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'A result code is a short lowercase code.' using errcode = '22023';
  end if;
  if p_sent_text is not null and p_outcome = 'dismissed' then
    raise exception 'A dismissed card sent no text.' using errcode = '22023';
  end if;
  -- Authorize before locking, as post_bot_message does.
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

  select message.* into card from public.bot_messages message
  where message.bot_id = bot.id and message.id = p_card_message_id
    and message.kind = 'card' and message.author = 'bot';
  if not found then
    raise exception 'Card not found.' using errcode = 'P0002';
  end if;
  if coalesce(card.payload->>'card', '') not in ('session_action', 'new_session')
    or coalesce(card.payload->>'resolution_request_id', '')
      !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'This card cannot be resolved.' using errcode = '22023';
  end if;
  resolution_id := (card.payload->>'resolution_request_id')::uuid;

  if p_sent_text is not null then
    -- The card's drafted text and its limit, by the rules it was stored under.
    select l.* into limits from internal.bot_card_input_limits() l;
    if card.payload->>'card' = 'new_session' then
      drafted := card.payload->'input'->>'prompt';
      text_limit := limits.prompt;
    elsif card.payload->>'action' = 'request_changes' then
      drafted := card.payload->'input'->>'feedback';
      text_limit := limits.feedback;
    elsif card.payload->>'action' = 'answer_clarification' then
      drafted := card.payload->'input'->>'answer';
      text_limit := limits.answer;
    end if;
    if drafted is null then
      raise exception 'This card has no text to send.' using errcode = '22023';
    end if;
    if internal.bot_card_input_problem(p_sent_text, text_limit, false) is not null then
      raise exception 'The sent text is not text a card may send.' using errcode = '22023';
    end if;
    -- The drafted text unchanged is not an edit.
    sent := nullif(p_sent_text, drafted);
  end if;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id and message.request_id = resolution_id;
  if found then
    if prior.kind <> 'notice' or prior.payload->>'card_message_id' is distinct from card.id::text
      or prior.payload->>'outcome' is distinct from p_outcome
      or prior.payload->>'result_code' is distinct from p_result_code
      or prior.payload->>'sent_text' is distinct from sent then
      raise exception 'This card was already resolved differently.' using errcode = 'P0005';
    end if;
    return prior;
  end if;

  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  return internal.append_bot_message(bot, null, resolution_id, 'system', 'notice',
    case p_outcome when 'confirmed' then 'Confirmed.' when 'dismissed' then 'Dismissed.' else 'Failed.' end,
    jsonb_build_object('code', 'card_resolved', 'card_message_id', card.id, 'outcome', p_outcome,
      'result_code', p_result_code)
      || case when sent is null then '{}'::jsonb else jsonb_build_object('sent_text', sent) end);
end;
$$;

revoke all on function public.resolve_bot_card(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.resolve_bot_card(uuid, uuid, text, text, text) to authenticated;
