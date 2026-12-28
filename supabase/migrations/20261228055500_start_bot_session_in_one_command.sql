-- Migration: start_bot_session_in_one_command
--
-- A member who asks the bot to start a session gets one now, without a
-- Confirm. That start was still stored as a proposal: the worker appended a
-- `new_session` card, a second RPC created the session, and the worker then
-- wrote a `card_resolved` notice saying the card was confirmed, although
-- nobody confirmed anything. In between, the card could be confirmed or
-- dismissed, and a worker that stopped left a waiting card for work the bot
-- had been told to do.
--
-- `public.start_bot_session` is one command of one turn step: it checks,
-- creates the session and appends one `session_started` notice in one
-- transaction, or refuses and writes nothing. It never writes a card.
--
-- `start_bot_new_session` and the `create_session` proposal stay for workers
-- from before this change. Cards they left waiting keep Confirm and Dismiss
-- until they expire.

set lock_timeout = '5s';

-- Starts a session the member asked for, as the bot's owner, and appends the
-- notice that says so (author system, kind notice, this turn, request id
-- p_message_request_id = the step's message id): payload {code:
-- 'session_started', step, session: {id, number, title, path}, factory:
-- {slug, name}, input: {title, prompt}}. Returns {status: 'started',
-- replayed?, session: {number, title, path}, factory} or {status: 'refused',
-- code, reason?, limit?}.
--
-- Fenced like the other write RPCs: PT409 when the lease is lost, 42501 when
-- the owner lost access, 22023 for a request id that is not the step's. A
-- message already stored under the request id is a replay: the same factory,
-- title and prompt return the stored session; anything else is P0005.
-- Refusals write nothing:
--   not_allowed_on_this_turn  the turn answers no member message
--   invalid_arguments         reason <field>_<problem>, limit for too_long
--   not_found                 factory_not_found: no factory the owner can access
--   invalid_state             factory_archived, factory_definition_required, or
--                             new_session_card_exists: an earlier worker stored
--                             a card for this turn, so it is not started twice
--   limit_reached             per_turn or per_day (internal.bot_card_limits,
--                             counted for starts on their own)
--   rate_limited, unready, session_options_changed, forbidden, failed
--                             the session could not be created
-- Lock order: the step's advisory lock, the session's own locks, then the bot
-- row, then the turn row.
create function public.start_bot_session(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_message_request_id uuid,
  p_factory text,
  p_prompt text,
  p_title text default null,
  p_generated_title text default null,
  p_provider text default null,
  p_model text default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  prior public.bot_messages;
  factory public.factories;
  created record;
  limits record;
  stored_agent record;
  input_value jsonb;
  session_ref jsonb;
  factory_ref jsonb;
  field text;
  field_limit integer;
  problem text;
  digest text;
  title text;
  provider text;
  model text;
  request_id uuid;
  request_hash text;
  refusal text;
  per_turn integer;
  per_rolling_day integer;
  turn_starts integer;
  day_starts integer;
  recent integer;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_step is null or p_step < 0 or p_factory is null or p_prompt is null then
    raise exception 'A non-negative step, a factory and a prompt are required.' using errcode = '22023';
  end if;
  if p_message_request_id is distinct from internal.bot_step_uuid('wallie.bot-turn-message.v1', p_turn_id, p_step) then
    raise exception 'The message request id does not belong to this turn and step.' using errcode = '22023';
  end if;
  input_value := jsonb_build_object('title', p_title, 'prompt', p_prompt);

  -- A second send of this step waits for the first, then replays its result.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'bot-session-start:' || p_message_request_id::text, 0));
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;
  select message.* into prior from public.bot_messages message
  where message.bot_id = turn.bot_id and message.request_id = p_message_request_id;
  if found then
    if prior.kind <> 'notice' or prior.turn_id is distinct from p_turn_id
      or prior.payload->>'code' is distinct from 'session_started'
      or prior.payload->'factory'->>'slug' is distinct from p_factory
      or prior.payload->'input' is distinct from input_value then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'started', 'replayed', true,
      'session', (prior.payload->'session') - 'id', 'factory', prior.payload->'factory');
  end if;

  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;
  if exists (
    select 1 from public.bot_messages message
    where message.bot_id = turn.bot_id and message.turn_id = p_turn_id
      and message.kind = 'card' and message.payload->>'card' = 'new_session'
  ) then
    return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'new_session_card_exists');
  end if;

  -- Drafted text: refused, never cut.
  select l.* into limits from internal.bot_card_input_limits() l;
  if p_title is not null then
    field := 'title';
    field_limit := limits.title;
    problem := internal.bot_card_input_problem(p_title, field_limit, true);
  end if;
  if problem is null then
    field := 'prompt';
    field_limit := limits.prompt;
    problem := internal.bot_card_input_problem(p_prompt, field_limit, false);
  end if;
  if problem is not null then
    return jsonb_build_object('status', 'refused', 'code', 'invalid_arguments', 'reason', field || '_' || problem)
      || case when problem = 'too_long' then jsonb_build_object('limit', field_limit) else '{}'::jsonb end;
  end if;

  -- The factory as the New session dialog offers it to this member.
  select f.* into factory from public.factories f
  where f.workspace_id = owner.workspace_id and f.slug = p_factory;
  if factory.id is null or not internal.member_can_access_factory(factory.workspace_id, factory.id, owner.id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_found', 'reason', 'factory_not_found');
  end if;
  if factory.status <> 'active' then
    return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'factory_archived');
  end if;
  select revision.canonical_digest into digest
  from public.factory_definition_activations activation
  join public.factory_definition_revisions revision
    on (revision.workspace_id, revision.factory_id, revision.id) =
      (activation.workspace_id, activation.factory_id, activation.revision_id)
  where (activation.workspace_id, activation.factory_id) = (factory.workspace_id, factory.id)
  order by activation.activation_number desc
  limit 1;
  if digest is null and not factory.is_default then
    return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'factory_definition_required');
  end if;

  -- One turn of a bot runs at a time and its steps run in order, so no other
  -- start can land between these counts and the notice below.
  select limits_row.per_turn, limits_row.per_rolling_day into per_turn, per_rolling_day
  from internal.bot_card_limits() limits_row;
  select count(*) filter (where message.turn_id = p_turn_id),
    count(*) filter (where message.created_at > clock_timestamp() - interval '24 hours')
  into turn_starts, day_starts
  from public.bot_messages message
  where message.bot_id = turn.bot_id and message.kind = 'notice' and message.author = 'system'
    and message.payload->>'code' = 'session_started';
  if turn_starts >= per_turn then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_turn', 'limit', per_turn);
  end if;
  if day_starts >= per_rolling_day then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_day',
      'limit', per_rolling_day);
  end if;
  select count(*)::integer into recent from public.sessions session
  where session.workspace_id = owner.workspace_id
    and session.creator_member_id = owner.id
    and session.created_at > clock_timestamp() - interval '1 minute';
  if recent >= 10 then
    return jsonb_build_object('status', 'refused', 'code', 'rate_limited');
  end if;

  provider := nullif(btrim(coalesce(p_provider, '')), '');
  model := nullif(btrim(coalesce(p_model, '')), '');
  if provider is null or model is null then
    select config.provider, config.model into stored_agent
    from internal.bot_workspace_agent_config(owner.workspace_id) config;
    provider := coalesce(provider, stored_agent.provider);
    model := coalesce(model, stored_agent.model);
  end if;
  if provider is null or model is null then
    return jsonb_build_object('status', 'refused', 'code', 'unready');
  end if;

  title := p_title;
  if title is null and internal.bot_card_input_problem(p_generated_title, limits.title, true) is null then
    title := p_generated_title;
  end if;
  title := coalesce(title, internal.bot_session_title_from_prompt(p_prompt));

  request_id := internal.bot_step_uuid('wallie.bot-session-start.v1', p_turn_id, p_step);
  request_hash := encode(sha256(convert_to(jsonb_build_object(
    'v', 2,
    'workspace_id', owner.workspace_id,
    'member_id', owner.id,
    'request_id', request_id,
    'factory_id', factory.id,
    'input', input_value
  )::text, 'UTF8')), 'hex');

  begin
    -- Names the origin of the request receipt this call writes. A failed
    -- create rolls the setting back with its subtransaction.
    perform set_config('wallie.session_origin', 'bot', true);
    -- A factory with a published definition pins its own repository. The
    -- workspace's default factory without one takes the workspace's default.
    select * into strict created from public.create_session_command_once(
      owner.workspace_id,
      owner.id,
      request_id,
      request_hash,
      digest,
      title,
      p_prompt,
      provider,
      model,
      '{}'::uuid[],
      null,
      null,
      case when digest is null then internal.bot_default_github_repository_id(owner.workspace_id) end,
      null,
      null,
      null,
      case when digest is not null then factory.id end
    );
    perform set_config('wallie.session_origin', '', true);
  exception
    when sqlstate 'P0003' then
      refusal := 'session_options_changed';
    when sqlstate 'PT422' then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'factory_definition_required');
    when sqlstate '42501' then
      refusal := 'forbidden';
    when sqlstate 'P0002' or sqlstate 'PT409' then
      refusal := 'unready';
    when others then
      refusal := 'failed';
  end;
  if refusal is not null then
    return jsonb_build_object('status', 'refused', 'code', refusal);
  end if;

  -- The session first, then the bot row and the turn row. The lease is checked
  -- again under those locks: losing it here undoes the session too.
  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;

  select jsonb_build_object('id', session.id, 'number', session.number, 'title', left(session.title, 200),
    'path', '/w/' || created.workspace_slug || '/sessions/' || session.number)
  into strict session_ref
  from public.sessions session where session.id = created.session_id;
  factory_ref := jsonb_build_object('slug', factory.slug, 'name', internal.bot_card_text(factory.name, 120));
  perform internal.append_bot_message(bot, p_turn_id, p_message_request_id, 'system', 'notice',
    'Started session #' || (session_ref->>'number') || ' "' || internal.bot_card_text(session_ref->>'title', 120)
      || '" in ' || (factory_ref->>'name') || '.',
    jsonb_build_object('code', 'session_started', 'step', p_step, 'session', session_ref, 'factory', factory_ref,
      'input', input_value));
  return jsonb_build_object('status', 'started', 'session', session_ref - 'id', 'factory', factory_ref);
end;
$$;

revoke all on function public.start_bot_session(uuid, uuid, uuid, integer, uuid, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_bot_session(uuid, uuid, uuid, integer, uuid, text, text, text, text, text, text)
  to service_role;
