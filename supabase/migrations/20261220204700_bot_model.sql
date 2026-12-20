-- Migration: bot_model
--
-- A member chooses the model their bot answers with
-- (docs/architecture/bots.md, "Model"). Until now every bot ran on the
-- worker's `WALLIE_BOT_MODEL`; that stays the default for a bot with no choice.
--
-- 1. `bots.model`: an exact OpenRouter model id (`<author>/<model>`, without
--    the `openrouter/` prefix the agent model catalog uses), or null to follow
--    the worker's default. `bots.model_revision` counts the saves that changed
--    it.
-- 2. `public.set_bot_model` (authenticated, owner only, revision-guarded like
--    set_bot_instructions) stores a choice only when the live OpenRouter
--    catalog (`internal.provider_model_catalog`) lists the model and says it
--    accepts what every bot request sends: `tools`, `tool_choice` and
--    `max_tokens` (the runner sets `provider.require_parameters`). A model
--    that cannot call tools would fail every turn, so it is refused at save.
-- 3. `begin_bot_turn` returns `model`, so an attempt runs on the model the bot
--    had when the attempt began. The ledger (`bot_model_calls.model`) and the
--    answer's `payload.model` already record the model of every call.
-- 4. `list_provider_model_catalog` adds `tool_calling`, the same test, so the
--    picker offers only models the save accepts.
--
-- The workspace's OpenRouter key still pays, and the workspace's per-member
-- spend limits (`begin_bot_model_call`) apply whatever model is chosen.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.bots
  add column model text,
  add column model_revision integer not null default 0;

comment on column public.bots.model is
  'The OpenRouter model id (<author>/<model>) the owner chose for this bot, or null for the worker default (WALLIE_BOT_MODEL). Changed by set_bot_model.';
comment on column public.bots.model_revision is
  'Saves of model that changed it. set_bot_model requires the revision the owner last saw.';

-- The column was added just above and is null in every row, which satisfies the check.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_model_check check (
  model is null or (length(model) <= 160 and model ~ '^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$')
);
-- The column was added just above with a constant default, so every row passes.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_model_revision_check check (model_revision >= 0);

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- What every bot request sends with `provider.require_parameters`, so what a
-- model's endpoints must accept. Mirrored by the `toolCalling` flag of the
-- model catalog (src/lib/agent-config/provider-model-catalog.ts).
create function internal.bot_model_required_parameters()
returns text[]
    language sql immutable
    set search_path to ''
    as $$
  select array['tools', 'tool_choice', 'max_tokens']::text[]
$$;

revoke all on function internal.bot_model_required_parameters() from public, anon, authenticated, service_role;

-- Why a bot cannot run on this OpenRouter model id, or null when it can:
--   invalid_id       not an exact <author>/<model> id of at most 160 characters
--   not_listed       the catalog has no such model
--   delisted         OpenRouter no longer lists it
--   no_tool_calling  it does not accept tools, tool_choice and max_tokens
-- The catalog is a cache refreshed every 12 hours, so a model newer than the
-- last refresh is not_listed until the next one.
create function internal.bot_model_problem(p_model text)
returns text
    language sql stable
    set search_path to ''
    as $$
  select case
    when p_model is null or length(p_model) > 160 or p_model !~ '^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$' then 'invalid_id'
    when listed.model_id is null then 'not_listed'
    when listed.delisted_at is not null then 'delisted'
    when not (listed.supported_parameters @> internal.bot_model_required_parameters()) then 'no_tool_calling'
  end
  from (select 1) one
  left join internal.provider_model_catalog listed
    on (listed.provider, listed.model_id) = ('openrouter', 'openrouter/' || p_model)
$$;

revoke all on function internal.bot_model_problem(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds model
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204600_bot_briefs.sql except for `model`: the bot's
-- chosen OpenRouter model id, or null for the worker's default. The runner
-- reads it once, so an attempt keeps its model if the owner changes it
-- meanwhile (begin_bot_model_call refuses a second model for one step).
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
    'brief', brief,
    'model', bot.model
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- The choice
-- ---------------------------------------------------------------------------

-- Sets the model the caller's bot answers with and returns
-- {model, model_revision}. p_model is an OpenRouter model id, or null to
-- follow the worker's default again. Owner only (42501), authorized before
-- any lock. An archived bot is P0003; a deleting workspace P0010. Storing the
-- stored value again is a no-op that succeeds, whatever revision it names and
-- even if the catalog has dropped the model since (a replayed save is
-- harmless). Otherwise a model `internal.bot_model_problem` refuses is 22023
-- with the problem as detail, and p_expected_revision must be the revision
-- the owner last saw (PT409). 22023 for a null or negative revision.
--
-- The choice applies from the next attempt that begins; a running attempt
-- keeps the model it began with. Lock order: the owner's member row (share),
-- then the bot row, as the other bot writers.
create function public.set_bot_model(p_bot_id uuid, p_model text, p_expected_revision integer)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  problem text;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'The revision the model replaces is required.' using errcode = '22023';
  end if;
  bot := internal.lock_owned_bot(p_bot_id, false);
  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  if bot.model is not distinct from p_model then
    return jsonb_build_object('model', bot.model, 'model_revision', bot.model_revision);
  end if;
  if p_model is not null then
    problem := internal.bot_model_problem(p_model);
    if problem is not null then
      raise exception 'This model cannot run a bot. Choose an OpenRouter model that supports tool calling.'
        using errcode = '22023', detail = problem;
    end if;
  end if;
  if bot.model_revision <> p_expected_revision then
    raise exception 'The model changed since it was read. Reload before saving.' using errcode = 'PT409';
  end if;

  update public.bots b set model = p_model, model_revision = b.model_revision + 1
  where b.id = bot.id
  returning b.* into strict bot;
  return jsonb_build_object('model', bot.model, 'model_revision', bot.model_revision);
end;
$$;

revoke all on function public.set_bot_model(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_bot_model(uuid, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- The picker's list
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220203400_provider_model_catalog.sql except for
-- `tool_calling`: the model accepts what a bot request requires
-- (internal.bot_model_required_parameters), the test set_bot_model applies.
create or replace function public.list_provider_model_catalog() returns jsonb
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'provider', listed.provider,
      'model_id', listed.model_id,
      'canonical_slug', listed.canonical_slug,
      'name', listed.name,
      'context_length', listed.context_length,
      'max_completion_tokens', listed.max_completion_tokens,
      'pricing', listed.pricing,
      'foreman_capable', listed.foreman_capable,
      'tool_calling', listed.tool_calling,
      'delisted', listed.delisted,
      'last_seen_at', listed.last_seen_at
    ) order by listed.provider, listed.model_id), '[]'::jsonb)
  from (
    select catalog.provider, catalog.model_id, catalog.canonical_slug, catalog.name,
      catalog.context_length, catalog.max_completion_tokens, catalog.pricing,
      'max_tokens' = any(catalog.supported_parameters)
        and coalesce(catalog.pricing ? 'prompt' and catalog.pricing ? 'completion', false)
        and not exists (
          select 1 from internal.factory_workflow_foreman_model_denylist denied
          where denied.model = catalog.model_id
        ) as foreman_capable,
      catalog.supported_parameters @> internal.bot_model_required_parameters() as tool_calling,
      catalog.delisted_at is not null as delisted,
      catalog.last_seen_at
    from internal.provider_model_catalog catalog
    where auth.uid() is not null
    order by catalog.provider, catalog.model_id
    limit 5000
  ) listed;
$$;
