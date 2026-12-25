-- Migration: bot_auto_start_session
--
-- A writing-turn member message that clearly asks to start a session still
-- goes through `propose_bot_session_action` (member-message turn, factory
-- access, text rules, digest, card caps). After that card is stored, the
-- worker starts the session in the same turn with
-- `public.start_bot_new_session` and settles the card. Approve, request
-- changes, clarification answers, retry, stop, archive and unarchive stay
-- confirm-gated. The worker still never changes an existing session.
--
-- The start RPC is service_role only. It fences the turn lease the same way
-- propose does, accepts only a `new_session` card from this turn, re-checks
-- owner membership, factory access, archive state and definition digest,
-- creates the session as the bot owner through `create_session_command_once`
-- (already granted to service_role), uses the card `request_id` so a replay
-- returns the same session, and resolves the card with the new session
-- number and path so a reload still opens `#<number>`.

set lock_timeout = '5s';

-- Title fallback matching deriveSessionTitleFromPrompt: first non-empty line,
-- leading markdown hashes stripped, at most 80 characters.
create function internal.bot_session_title_from_prompt(p_prompt text)
returns text
    language plpgsql immutable
    set search_path to ''
    as $$
declare
  line text;
  cleaned text;
begin
  foreach line in array regexp_split_to_array(coalesce(p_prompt, ''), E'\r?\n') loop
    line := btrim(line);
    if line <> '' then
      cleaned := btrim(regexp_replace(line, '^#+[[:space:]]*', ''));
      if cleaned = '' then
        return 'Untitled session';
      end if;
      if char_length(cleaned) <= 80 then
        return cleaned;
      end if;
      return rtrim(left(cleaned, 77)) || '…';
    end if;
  end loop;
  return 'Untitled session';
end;
$$;

revoke all on function internal.bot_session_title_from_prompt(text)
  from public, anon, authenticated, service_role;

-- Stored workspace agent provider and model. Recommended catalog models stay
-- in TypeScript (`loadWorkspaceAgentConfig`); this helper only reads saved
-- rows and maps a missing provider to Codex, the unset-provider fallback.
create function internal.bot_workspace_agent_config(p_workspace_id uuid, out provider text, out model text)
    language plpgsql stable
    set search_path to ''
    as $$
declare
  raw_provider text;
  raw_model text;
begin
  select nullif(btrim(config.value_json #>> '{}'), '') into raw_provider
  from public.workspace_agent_config config
  where config.workspace_id = p_workspace_id and config.key = 'agent_provider';
  select nullif(btrim(config.value_json #>> '{}'), '') into raw_model
  from public.workspace_agent_config config
  where config.workspace_id = p_workspace_id and config.key = 'agent_model';

  provider := case raw_provider
    when 'claude_code' then 'claude-code'
    when 'claude-code' then 'claude-code'
    when 'codex' then 'codex'
    when 'cursor' then 'cursor'
    when 'opencode' then 'opencode'
    when 'pi' then 'pi'
    else case when raw_provider is null then 'codex' else null end
  end;
  model := raw_model;
end;
$$;

revoke all on function internal.bot_workspace_agent_config(uuid)
  from public, anon, authenticated, service_role;

-- Default factory repository: primary profile, then onboarding, then first
-- available; skip archived repositories and suspended installations.
create function internal.bot_default_github_repository_id(p_workspace_id uuid)
returns uuid
    language sql stable
    set search_path to ''
    as $$
  select repository.id
  from public.github_repositories repository
  join public.github_installations installation
    on (installation.workspace_id, installation.id) = (repository.workspace_id, repository.github_installation_id)
  join public.factories factory on (factory.workspace_id, factory.id) = (repository.workspace_id, repository.factory_id)
  left join public.workspace_repository_profiles profile
    on (profile.workspace_id, profile.github_repository_id) = (repository.workspace_id, repository.id)
  left join public.workspace_onboarding onboarding on onboarding.workspace_id = repository.workspace_id
  where repository.workspace_id = p_workspace_id and factory.is_default
    and not repository.is_archived and not installation.suspended
  order by case when profile.is_primary then 0
    when onboarding.selected_github_repository_id = repository.id then 1 else 2 end,
    repository.full_name, repository.id
  limit 1
$$;

revoke all on function internal.bot_default_github_repository_id(uuid)
  from public, anon, authenticated, service_role;

-- Records the owner's card outcome from the worker. Same notice shape as
-- `resolve_bot_card`, plus session_number and session_path on a started
-- new-session card. A repeat of the same outcome returns the stored notice.
create function internal.resolve_bot_card_from_worker(
  p_bot public.bots,
  p_card public.bot_messages,
  p_outcome text,
  p_result_code text,
  p_session_number integer default null,
  p_session_path text default null
) returns public.bot_messages
    language plpgsql
    set search_path to ''
    as $$
declare
  prior public.bot_messages;
  resolution_id uuid;
  payload jsonb;
begin
  if coalesce(p_card.payload->>'resolution_request_id', '')
      !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'This card cannot be resolved.' using errcode = '22023';
  end if;
  resolution_id := (p_card.payload->>'resolution_request_id')::uuid;
  payload := jsonb_build_object(
    'code', 'card_resolved',
    'card_message_id', p_card.id,
    'outcome', p_outcome,
    'result_code', p_result_code
  );
  if p_session_number is not null then
    payload := payload || jsonb_build_object('session_number', p_session_number);
  end if;
  if p_session_path is not null then
    payload := payload || jsonb_build_object('session_path', p_session_path);
  end if;

  select message.* into prior from public.bot_messages message
  where message.bot_id = p_bot.id and message.request_id = resolution_id;
  if found then
    return prior;
  end if;

  if p_bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(p_bot.workspace_id);

  return internal.append_bot_message(
    p_bot, null, resolution_id, 'system', 'notice',
    case p_outcome when 'confirmed' then 'Confirmed.' when 'dismissed' then 'Dismissed.' else 'Failed.' end,
    payload
  );
end;
$$;

revoke all on function internal.resolve_bot_card_from_worker(public.bots, public.bot_messages, text, text, integer, text)
  from public, anon, authenticated, service_role;

-- Starts the session a new_session card of this turn proposed. Returns
-- `{status: "started", session: {number, title, path}, factory}` or
-- `{status: "refused", code, reason?}`. A stored resolution is replayed.
create function public.start_bot_new_session(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_card_message_id uuid,
  p_title text default null,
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
  card public.bot_messages;
  prior public.bot_messages;
  factory public.factories;
  created record;
  found_session record;
  existing_session_id uuid;
  digest text;
  scope text;
  stored_digest text;
  title text;
  prompt text;
  provider text;
  model text;
  repository_id uuid;
  request_id uuid;
  request_hash text;
  session_path text;
  result_code text;
  recent integer;
  limits record;
  problem text;
  factory_id uuid;
  command_factory_id uuid;
  command_digest text;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_card_message_id is null then
    raise exception 'A card is required.' using errcode = '22023';
  end if;
  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;

  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;
  select b.* into strict bot from public.bots b where b.id = turn.bot_id;
  select message.* into card from public.bot_messages message
  where message.bot_id = bot.id and message.id = p_card_message_id
    and message.kind = 'card' and message.author = 'bot';
  if not found then
    return jsonb_build_object('status', 'refused', 'code', 'not_found');
  end if;
  if card.turn_id is distinct from p_turn_id
    or coalesce(card.payload->>'card', '') <> 'new_session'
    or coalesce(card.payload->>'action', '') <> 'create_session' then
    raise exception 'This card cannot start a session from this turn.' using errcode = '22023';
  end if;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id
    and message.request_id = (card.payload->>'resolution_request_id')::uuid;
  if found then
    if prior.payload->>'outcome' = 'confirmed' then
      return jsonb_strip_nulls(jsonb_build_object(
        'status', 'started',
        'replayed', true,
        'session', jsonb_build_object(
          'number', coalesce((prior.payload->>'session_number')::integer, 0),
          'title', card.payload->'input'->>'title',
          'path', prior.payload->>'session_path'
        ),
        'factory', (card.payload->'factory') - 'id'
      ));
    end if;
    if prior.payload->>'outcome' = 'dismissed' then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'dismissed');
    end if;
    if prior.payload->>'result_code' is distinct from 'unconfirmed' then
      return jsonb_build_object(
        'status', 'refused',
        'code', coalesce(prior.payload->>'result_code', 'failed'),
        'reason', prior.payload->>'result_code'
      );
    end if;
  end if;

  factory_id := (card.payload->'factory'->>'id')::uuid;
  select f.* into factory from public.factories f
  where f.workspace_id = owner.workspace_id and f.id = factory_id;
  if factory.id is null or not internal.member_can_access_factory(factory.workspace_id, factory.id, owner.id) then
    result_code := 'not_found';
  elsif factory.status <> 'active' then
    result_code := 'factory_archived';
  else
    select revision.canonical_digest into digest
    from public.factory_definition_activations activation
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) =
        (activation.workspace_id, activation.factory_id, activation.revision_id)
    where (activation.workspace_id, activation.factory_id) = (factory.workspace_id, factory.id)
    order by activation.activation_number desc
    limit 1;
    scope := card.payload->'expected'->>'scope';
    stored_digest := card.payload->'expected'->>'definition_digest';
    if digest is null and not factory.is_default then
      result_code := 'factory_definition_required';
    elsif scope = 'factory' and digest is distinct from stored_digest then
      result_code := 'session_options_changed';
    elsif scope = 'workspace_default' and digest is not null then
      result_code := 'session_options_changed';
    elsif scope is distinct from 'factory' and scope is distinct from 'workspace_default' then
      result_code := 'session_options_changed';
    end if;
  end if;

  prompt := card.payload->'input'->>'prompt';
  request_id := (card.payload->>'request_id')::uuid;
  title := nullif(card.payload->'input'->>'title', '');
  if title is null and p_title is not null then
    select l.* into limits from internal.bot_card_input_limits() l;
    problem := internal.bot_card_input_problem(p_title, limits.title, true);
    if problem is null then
      title := p_title;
    end if;
  end if;
  if title is null then
    title := internal.bot_session_title_from_prompt(prompt);
  end if;

  if scope = 'factory' then
    command_factory_id := factory.id;
    command_digest := stored_digest;
    repository_id := null;
  else
    command_factory_id := null;
    command_digest := null;
    repository_id := internal.bot_default_github_repository_id(owner.workspace_id);
  end if;
  request_hash := encode(sha256(convert_to(jsonb_build_object(
    'v', 1,
    'workspace_id', owner.workspace_id,
    'member_id', owner.id,
    'request_id', request_id,
    'factory_id', factory.id,
    'scope', scope,
    'digest', stored_digest,
    'prompt', prompt,
    'title', coalesce(card.payload->'input'->>'title', '')
  )::text, 'UTF8')), 'hex');

  -- Replay a session already created under this card's request id before
  -- counting the create-rate bound, so a retry is not refused as rate limited.
  if result_code is null then
    begin
      select found.session_id into existing_session_id
      from public.find_session_creation_command(
        owner.workspace_id, owner.id, request_id, request_hash, command_factory_id, null) found;
      if existing_session_id is not null then
        select found.* into found_session
        from public.find_session_creation_command(
          owner.workspace_id, owner.id, request_id, request_hash, command_factory_id, null) found;
      end if;
    exception
      when sqlstate 'P0005' then
        result_code := 'session_request_conflict';
      when others then
        existing_session_id := null;
    end;
  end if;

  if result_code is null and existing_session_id is null then
    select count(*)::integer into recent from public.sessions session
    where session.workspace_id = owner.workspace_id
      and session.creator_member_id = owner.id
      and session.created_at > clock_timestamp() - interval '1 minute';
    if recent >= 10 then
      result_code := 'rate_limited';
    end if;
  end if;

  if result_code is null and existing_session_id is null then
    provider := nullif(btrim(coalesce(p_provider, '')), '');
    model := nullif(btrim(coalesce(p_model, '')), '');
    if provider is null or model is null then
      select config.provider, config.model into provider, model
      from internal.bot_workspace_agent_config(owner.workspace_id) config;
      provider := coalesce(nullif(btrim(coalesce(p_provider, '')), ''), provider);
      model := coalesce(nullif(btrim(coalesce(p_model, '')), ''), model);
    end if;
    if provider is null or model is null then
      result_code := 'unready';
    end if;
  end if;

  if result_code is null and existing_session_id is null then
    begin
      select * into strict created from public.create_session_command_once(
        owner.workspace_id,
        owner.id,
        request_id,
        request_hash,
        command_digest,
        title,
        prompt,
        provider,
        model,
        '{}'::uuid[],
        null,
        null,
        repository_id,
        null,
        null,
        null,
        command_factory_id
      );
      found_session := created;
      existing_session_id := created.session_id;
    exception
      when sqlstate 'P0003' then
        result_code := 'session_options_changed';
      when sqlstate 'PT422' then
        result_code := 'factory_definition_required';
      when sqlstate '42501' then
        result_code := 'forbidden';
      when sqlstate 'P0005' then
        result_code := 'session_request_conflict';
      when sqlstate 'P0002' then
        result_code := 'unready';
      when sqlstate 'PT409' then
        result_code := 'unready';
      when others then
        result_code := 'failed';
    end;
  end if;

  -- Create first (idempotent), then lock the bot and resolve, so this path
  -- does not invert create vs bot lock order.
  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;

  if existing_session_id is not null then
    session_path := '/w/' || found_session.workspace_slug || '/sessions/' || found_session.session_number;
    perform internal.resolve_bot_card_from_worker(
      bot, card, 'confirmed', null, found_session.session_number, session_path);
    return jsonb_build_object(
      'status', 'started',
      'session', jsonb_build_object(
        'number', found_session.session_number,
        'title', title,
        'path', session_path
      ),
      'factory', jsonb_build_object(
        'slug', card.payload->'factory'->>'slug',
        'name', card.payload->'factory'->>'name'
      )
    );
  end if;

  perform internal.resolve_bot_card_from_worker(
    bot, card, 'failed', coalesce(result_code, 'failed'), null, null);
  return jsonb_build_object(
    'status', 'refused',
    'code', coalesce(result_code, 'failed'),
    'reason', result_code
  );
end;
$$;

revoke all on function public.start_bot_new_session(uuid, uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_bot_new_session(uuid, uuid, uuid, uuid, text, text, text)
  to service_role;
