-- Migration: bot action cards
--
-- The bot proposes, the member confirms (docs/architecture/bots.md). The
-- worker never changes a session. When the member asks Wallie to act on a
-- session, the bot appends an action card to the chat that says exactly what
-- will happen; the member's browser then calls the member's own existing
-- route for that action and records the outcome on the card.
--
-- 1. `internal.bot_step_uuid`: the name-based UUID of src/lib/bots/request-id.ts
--    (SHA-256, version 8) for a namespace, turn and step, so a card's command
--    and resolution keys are stable across retried attempts of a turn.
-- 2. `internal.bot_turn_has_member_message`: whether the member asked in this
--    turn (a `user` message linked to it). Only such turns may propose.
--    `public.begin_bot_turn` now returns it as `writes_allowed`.
-- 3. `internal.bot_card_limits`: at most 3 cards per turn and 30 per bot in
--    any rolling 24 hours.
-- 4. `public.propose_bot_session_action` (service role): under the turn lease,
--    resolves the session as the owner sees it, validates the action against
--    the session's current state, resolves from the database the exact
--    identities the member's route needs, and appends the card in the same
--    transaction. A refusal appends nothing and is a result, not an error.
-- 5. `public.resolve_bot_card` (authenticated, owner only): records one
--    outcome per card (confirmed, dismissed, failed) as a system notice keyed
--    by the card's resolution request id. It never enqueues a bot turn.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- The UUID src/lib/bots/request-id.ts derives for a namespace, turn and step:
-- SHA-256 of "<namespace>:<lowercase turn id>:<step>", laid out as a version 8
-- UUID with the RFC 9562 variant. pgTAP pins it to the TypeScript value.
create function internal.bot_step_uuid(p_namespace text, p_turn_id uuid, p_step integer)
returns uuid
    language plpgsql immutable
    set search_path to ''
    as $$
declare
  hex text;
begin
  if p_namespace is null or p_turn_id is null or p_step is null or p_step < 0 then
    raise exception 'A namespace, turn and non-negative step are required.' using errcode = '22023';
  end if;
  hex := encode(sha256(convert_to(p_namespace || ':' || lower(p_turn_id::text) || ':' || p_step::text, 'UTF8')), 'hex');
  return (substr(hex, 1, 8) || '-' || substr(hex, 9, 4) || '-8' || substr(hex, 14, 3) || '-'
    || to_hex(((strpos('0123456789abcdef', substr(hex, 17, 1)) - 1) & 3) | 8) || substr(hex, 18, 3) || '-'
    || substr(hex, 21, 12))::uuid;
end;
$$;

revoke all on function internal.bot_step_uuid(text, uuid, integer) from public, anon, authenticated, service_role;

-- True when the member posted at least one message that this turn answers.
-- A turn woken only by a session event has none and may not propose actions.
create function internal.bot_turn_has_member_message(p_turn_id uuid)
returns boolean
    language sql stable
    set search_path to ''
    as $$
  select exists (
    select 1 from public.bot_messages message
    where message.turn_id = p_turn_id and message.author = 'user'
  )
$$;

revoke all on function internal.bot_turn_has_member_message(uuid) from public, anon, authenticated, service_role;

-- How many action cards a bot may append: per turn, and per bot in any rolling
-- 24 hours. The one place these numbers live.
create function internal.bot_card_limits(out per_turn integer, out per_rolling_day integer)
    language sql immutable
    set search_path to ''
    as $$
  select 3, 30
$$;

revoke all on function internal.bot_card_limits() from public, anon, authenticated, service_role;

-- Text from the database for a card sentence: on one line, at most p_limit characters.
create function internal.bot_card_text(p_text text, p_limit integer)
returns text
    language sql immutable
    set search_path to ''
    as $$
  select left(btrim(regexp_replace(coalesce(p_text, ''), '[[:space:][:cntrl:]]+', ' ', 'g')), p_limit)
$$;

revoke all on function internal.bot_card_text(text, integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds writes_allowed
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220203600_bot_turn_runner.sql except for
-- `writes_allowed`, the linked-member-message predicate. The runner offers the
-- propose tool only when it is true.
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
    'writes_allowed', internal.bot_turn_has_member_message(turn.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Worker RPC: propose a session action (service role only)
-- ---------------------------------------------------------------------------

-- Appends an action card for one of the owner's sessions, or refuses.
--
-- p_step and p_message_request_id are the runner's step index and that step's
-- message request id (botTurnRequestId), which must match. The card's command
-- key (`request_id`) and resolution key (`resolution_request_id`) derive from
-- (turn, step) in their own namespaces. A call for a step that already stored
-- its card returns that card unchanged, whatever changed since.
--
-- Returns {status: 'confirmation_requested', card: {message_id}, session} or
-- {status: 'refused', code, reason?}. Codes: not_found, invalid_state,
-- not_allowed, budget_exhausted, limit_reached, not_allowed_on_this_turn.
-- PT409 and 42501 come from the fence as in the read tools; 22023 marks
-- invalid arguments; P0005 a step whose request id holds a different message.
--
-- Lock order: the review check may share-lock live pipeline stage rows, then
-- the bot row, then the turn row (the documented bot -> turn order).
create function public.propose_bot_session_action(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_message_request_id uuid,
  p_action text,
  p_session_number integer
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  prior public.bot_messages;
  target public.sessions;
  stage public.pipeline_stages;
  artifact public.session_artifacts;
  latest public.agent_runs;
  active public.agent_runs;
  workspace_slug text;
  per_turn integer;
  per_rolling_day integer;
  turn_cards integer;
  day_cards integer;
  label text;
  body text;
  expected jsonb;
  session_ref jsonb;
  card public.bot_messages;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_action is null or p_action not in ('approve', 'retry', 'cancel', 'archive', 'unarchive') then
    raise exception 'Unknown session action.' using errcode = '22023';
  end if;
  if p_session_number is null or p_step is null or p_step < 0 then
    raise exception 'A session number and a non-negative step are required.' using errcode = '22023';
  end if;
  if p_message_request_id is distinct from internal.bot_step_uuid('wallie.bot-turn-message.v1', p_turn_id, p_step) then
    raise exception 'The message request id does not belong to this turn and step.' using errcode = '22023';
  end if;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;

  -- A card this step already stored: return it unchanged.
  select message.* into prior from public.bot_messages message
  where message.bot_id = turn.bot_id and message.request_id = p_message_request_id;
  if found then
    if prior.kind <> 'card' or prior.turn_id is distinct from p_turn_id
      or prior.payload->>'action' is distinct from p_action
      or prior.payload->'session'->>'number' is distinct from p_session_number::text then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'confirmation_requested', 'replayed', true,
      'card', jsonb_build_object('message_id', prior.id),
      'session', (prior.payload->'session') - 'workspace_id' - 'factory_id');
  end if;

  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;

  target := internal.bot_owner_session(owner, p_session_number, null);
  if target.id is null then
    return jsonb_build_object('status', 'refused', 'code', 'not_found');
  end if;
  label := '#' || target.number || ' "' || internal.bot_card_text(target.title, 120) || '"';

  select run.* into latest from public.agent_runs run
  where run.workspace_id = target.workspace_id and run.session_id = target.id
  order by run.created_at desc, run.id desc limit 1;
  select run.* into active from public.agent_runs run
  where run.workspace_id = target.workspace_id and run.session_id = target.id
    and run.status in ('queued', 'started', 'running')
  order by run.created_at desc, run.id desc limit 1;

  case p_action
  when 'approve' then
    if target.archived_at is not null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
    end if;
    if target.phase_status <> 'awaiting_review' or target.current_artifact_id is null
      or target.current_stage_id is null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'not_awaiting_review');
    end if;
    select a.* into artifact from public.session_artifacts a
    where (a.id, a.workspace_id, a.session_id, a.stage_id, a.version) =
      (target.current_artifact_id, target.workspace_id, target.id, target.current_stage_id,
        target.current_artifact_version);
    select s.* into stage from internal.session_execution_stages(target) s where s.id = target.current_stage_id;
    if artifact.id is null or stage.id is null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'not_awaiting_review');
    end if;
    -- The Inbox's viewer check: the stage's approver list, else owners and admins.
    if not internal.can_review_session_stage(target.id, target.workspace_id, stage.id, owner) then
      return jsonb_build_object('status', 'refused', 'code', 'not_allowed', 'reason', 'not_an_approver');
    end if;
    if exists (
      select 1 from public.session_specification_clarifications question
      where (question.workspace_id, question.session_id, question.artifact_id) =
        (target.workspace_id, target.id, artifact.id) and question.status = 'pending'
    ) then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'clarification_pending');
    end if;
    if exists (
      select 1 from public.artifact_review_threads thread
      where (thread.workspace_id, thread.session_id) = (target.workspace_id, target.id)
        and thread.kind = 'blocking' and thread.status = 'open'
    ) then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'blocking_feedback_open');
    end if;
    expected := jsonb_build_object('stage_id', stage.id, 'stage_slug', left(stage.slug, 60),
      'stage_name', internal.bot_card_text(stage.name, 80), 'artifact_id', artifact.id,
      'artifact_version', artifact.version, 'review_revision', target.artifact_review_revision);
    body := 'Approve the ' || internal.bot_card_text(stage.name, 80) || ' stage (version '
      || artifact.version || ') of ' || label || '.';
  when 'retry' then
    if target.archived_at is not null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
    end if;
    if target.phase_status = 'approved' then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'approved');
    end if;
    if active.id is not null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'run_active');
    end if;
    if latest.id is null or latest.status not in ('error', 'canceled') then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'latest_run_not_failed');
    end if;
    if target.execution_exhaustion_code is not null then
      return jsonb_build_object('status', 'refused', 'code', 'budget_exhausted',
        'reason', target.execution_exhaustion_code);
    end if;
    expected := jsonb_build_object('run_id', latest.id, 'run_status', latest.status,
      'stage_slug', left(latest.stage_slug, 60), 'stage_name', nullif(internal.bot_card_text(latest.stage_name, 80), ''));
    body := 'Retry the ' || case when latest.status = 'error' then 'failed' else 'canceled' end
      || coalesce(' ' || nullif(internal.bot_card_text(latest.stage_name, 80), ''), '')
      || ' run of ' || label || '.';
  when 'cancel' then
    if target.archived_at is not null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
    end if;
    -- A generating session stops through the session's cancel command; a
    -- re-run queued after a rejection (phase rejected) only through the run's.
    if active.id is null or target.phase_status not in ('in_progress', 'rejected') then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'nothing_running');
    end if;
    expected := jsonb_build_object('run_id', active.id,
      'cancel_via', case when target.phase_status = 'in_progress' then 'session' else 'run' end,
      'stage_slug', left(active.stage_slug, 60), 'stage_name', nullif(internal.bot_card_text(active.stage_name, 80), ''));
    body := 'Stop the running'
      || coalesce(' ' || nullif(internal.bot_card_text(active.stage_name, 80), ''), '')
      || ' work of ' || label || '.';
  when 'archive' then
    if target.archived_at is not null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'already_archived');
    end if;
    expected := jsonb_build_object('archived_at', null, 'run_id', active.id);
    body := 'Archive ' || label || '.'
      || case when active.id is not null then ' This also stops its running work.' else '' end;
  when 'unarchive' then
    if target.archived_at is null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'not_archived');
    end if;
    expected := jsonb_build_object('archived_at', target.archived_at);
    body := 'Unarchive ' || label || '.';
  end case;

  -- Bot row, then turn row; the lease is checked again under the locks.
  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.bot_messages message
    where message.bot_id = bot.id and message.request_id = p_message_request_id) then
    raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
  end if;

  select limits.per_turn, limits.per_rolling_day into per_turn, per_rolling_day from internal.bot_card_limits() limits;
  select count(*) filter (where message.turn_id = p_turn_id),
    count(*) filter (where message.created_at > clock_timestamp() - interval '24 hours')
  into turn_cards, day_cards
  from public.bot_messages message
  where message.bot_id = bot.id and message.kind = 'card' and message.author = 'bot';
  if turn_cards >= per_turn then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_turn', 'limit', per_turn);
  end if;
  if day_cards >= per_rolling_day then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_day',
      'limit', per_rolling_day);
  end if;

  select w.slug into strict workspace_slug from public.workspaces w where w.id = target.workspace_id;
  session_ref := jsonb_build_object(
    'id', target.id,
    'number', target.number,
    'title', left(target.title, 200),
    'path', '/w/' || workspace_slug || '/sessions/' || target.number
  );
  card := internal.append_bot_message(bot, p_turn_id, p_message_request_id, 'bot', 'card', body,
    jsonb_build_object(
      'card', 'session_action',
      'version', 1,
      'action', p_action,
      'step', p_step,
      'request_id', internal.bot_step_uuid('wallie.bot-card-command.v1', p_turn_id, p_step),
      'resolution_request_id', internal.bot_step_uuid('wallie.bot-card-resolution.v1', p_turn_id, p_step),
      'expires_at', clock_timestamp() + interval '24 hours',
      'session', session_ref || jsonb_build_object('workspace_id', target.workspace_id,
        'factory_id', target.factory_id),
      'expected', expected
    ));
  return jsonb_build_object('status', 'confirmation_requested',
    'card', jsonb_build_object('message_id', card.id), 'session', session_ref);
end;
$$;

revoke all on function public.propose_bot_session_action(uuid, uuid, uuid, integer, uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.propose_bot_session_action(uuid, uuid, uuid, integer, uuid, text, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPC: resolve a card
-- ---------------------------------------------------------------------------

-- Records the owner's outcome for one of their bot's action cards: confirmed
-- (the member's route accepted the action), dismissed, or failed (the route
-- refused it; p_result_code is a short code such as stale). Appends a system
-- notice with no turn, keyed by the card's resolution_request_id, so a card
-- has at most one resolution: the same call again returns the stored notice,
-- and a different outcome or code is P0005. Owner only (42501). A card that is
-- not the bot's is P0002. An archived bot is P0003 and a deleting workspace
-- P0010, unless the call repeats a stored resolution. Never enqueues a turn.
create function public.resolve_bot_card(
  p_bot_id uuid,
  p_card_message_id uuid,
  p_outcome text,
  p_result_code text default null
) returns public.bot_messages
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  card public.bot_messages;
  prior public.bot_messages;
  resolution_id uuid;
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
  if card.payload->>'card' is distinct from 'session_action'
    or coalesce(card.payload->>'resolution_request_id', '')
      !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'This card cannot be resolved.' using errcode = '22023';
  end if;
  resolution_id := (card.payload->>'resolution_request_id')::uuid;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id and message.request_id = resolution_id;
  if found then
    if prior.kind <> 'notice' or prior.payload->>'card_message_id' is distinct from card.id::text
      or prior.payload->>'outcome' is distinct from p_outcome
      or prior.payload->>'result_code' is distinct from p_result_code then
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
      'result_code', p_result_code));
end;
$$;

revoke all on function public.resolve_bot_card(uuid, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_bot_card(uuid, uuid, text, text) to authenticated;
