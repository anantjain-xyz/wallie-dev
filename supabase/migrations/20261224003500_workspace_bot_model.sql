-- Migration: workspace_bot_model
--
-- A workspace chooses the default model of its bots (docs/architecture/bots.md,
-- "Model"). Until now a bot without its own choice (`bots.model`) ran on the
-- worker's `WALLIE_BOT_MODEL`. A bot now runs on, in order: its owner's
-- choice, the workspace default, then `WALLIE_BOT_MODEL`.
--
-- 1. `public.workspace_bot_default_models`: one row per workspace that ever
--    saved a default. `model` is an exact OpenRouter model id
--    (`<author>/<model>`, as `bots.model`) or null for no default. No row
--    means no default at revision 0. Clearing keeps the row, so the revision
--    only grows.
-- 2. `public.get_workspace_bot_model` (any active human member) and
--    `public.set_workspace_bot_model` (owners and admins, revision-guarded like
--    set_workspace_bot_spend_limits). A save is refused with the same checks
--    as set_bot_model (`internal.bot_model_problem`).
-- 3. `begin_bot_turn` returns `workspace_model`, read once per attempt with
--    the bot's own `model`, so a running attempt keeps its model.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

create table public.workspace_bot_default_models (
  workspace_id uuid not null primary key references public.workspaces(id) on delete cascade,
  -- OpenRouter model id, or null for no default (the worker's WALLIE_BOT_MODEL).
  model text check (
    model is null or (length(model) <= 160 and model ~ '^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$')
  ),
  -- Saves that changed the default; a workspace without a row is at revision 0.
  revision integer not null check (revision >= 1),
  updated_by_member_id uuid references public.workspace_members(id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.workspace_bot_default_models is
  'The model a workspace''s bots answer with when their owner chose none. No row means no default (the worker''s WALLIE_BOT_MODEL). Written only through set_workspace_bot_model by owners and admins.';

alter table public.workspace_bot_default_models enable row level security;

revoke all on table public.workspace_bot_default_models from public, anon, authenticated, service_role;
-- Members read the default through get_workspace_bot_model.
grant select on table public.workspace_bot_default_models to service_role;

-- ---------------------------------------------------------------------------
-- Internal helper
-- ---------------------------------------------------------------------------

-- The workspace's default bot model: its row, or no default at revision 0.
create function internal.workspace_bot_model_of(
  p_workspace_id uuid,
  out model text,
  out revision integer,
  out updated_at timestamptz
)
    language sql stable
    set search_path to ''
    as $$
  select stored.model, coalesce(stored.revision, 0), stored.updated_at
  from (select 1) anchor
  left join public.workspace_bot_default_models stored on stored.workspace_id = p_workspace_id
$$;

revoke all on function internal.workspace_bot_model_of(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Read and write
-- ---------------------------------------------------------------------------

-- The workspace's default bot model: {model (null: no default), revision (0
-- when never saved), updated_at, can_manage}. Any active human member (42501
-- otherwise), so everyone can see what their bots fall back to.
create function public.get_workspace_bot_model(p_workspace_id uuid)
returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  stored_default record;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active;
  if not found then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  select d.* into stored_default from internal.workspace_bot_model_of(p_workspace_id) d;
  return jsonb_build_object(
    'model', stored_default.model,
    'revision', stored_default.revision,
    'updated_at', stored_default.updated_at,
    'can_manage', member.role in ('owner', 'admin')
  );
end;
$$;

revoke all on function public.get_workspace_bot_model(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_workspace_bot_model(uuid) to authenticated;

-- Sets the workspace's default bot model and answers what
-- get_workspace_bot_model answers. p_model is an OpenRouter model id, or null
-- for no default. Workspace owners and admins only (42501), authorized before
-- any other lock. A deleting workspace is P0010. Storing the stored value
-- again is a no-op that succeeds, whatever revision it names and even if the
-- catalog has dropped the model since. Otherwise a model
-- `internal.bot_model_problem` refuses is 22023 with the problem as detail,
-- and p_expected_revision must be the revision the caller read (PT409).
-- 22023 for a null or negative revision.
--
-- Applies from the next attempt of every bot without its own model; a running
-- attempt keeps the model it began with.
create function public.set_workspace_bot_model(
  p_workspace_id uuid,
  p_model text,
  p_expected_revision integer
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  stored_default record;
  problem text;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Workspace owner or admin required.' using errcode = '42501';
  end if;
  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active
    and m.role in ('owner', 'admin')
  for share;
  if not found then
    raise exception 'Workspace owner or admin required.' using errcode = '42501';
  end if;
  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'The revision the model replaces is required.' using errcode = '22023';
  end if;
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  -- One save per workspace at a time, including the first insert.
  perform pg_advisory_xact_lock(hashtextextended('wallie.bot-model:' || p_workspace_id::text, 0));

  select d.* into stored_default from internal.workspace_bot_model_of(p_workspace_id) d;
  if stored_default.model is not distinct from p_model then
    return public.get_workspace_bot_model(p_workspace_id);
  end if;
  if p_model is not null then
    problem := internal.bot_model_problem(p_model);
    if problem is not null then
      raise exception 'This model cannot run a bot. Choose an OpenRouter model that supports tool calling.'
        using errcode = '22023', detail = problem;
    end if;
  end if;
  if stored_default.revision <> p_expected_revision then
    raise exception 'The model changed since it was read. Reload before saving.' using errcode = 'PT409';
  end if;

  insert into public.workspace_bot_default_models (workspace_id, model, revision, updated_by_member_id, updated_at)
  values (p_workspace_id, p_model, 1, member.id, now())
  on conflict (workspace_id) do update set
    model = excluded.model,
    revision = workspace_bot_default_models.revision + 1,
    updated_by_member_id = excluded.updated_by_member_id,
    updated_at = excluded.updated_at;
  return public.get_workspace_bot_model(p_workspace_id);
end;
$$;

revoke all on function public.set_workspace_bot_model(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_workspace_bot_model(uuid, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds workspace_model
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204800_bot_profile except for `workspace_model`, the
-- workspace's default model or null. The runner uses `model`, then
-- `workspace_model`, then WALLIE_BOT_MODEL, read once per attempt.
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
    'bot_job', bot.job,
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
    'model', bot.model,
    'workspace_model', (select d.model from internal.workspace_bot_model_of(bot.workspace_id) d)
  );
end;
$$;
