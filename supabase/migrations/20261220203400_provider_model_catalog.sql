-- Migration: provider_model_catalog
--
-- Live model discovery (docs/architecture/model-catalog.md).
--
-- 1. `internal.provider_model_catalog` caches OpenRouter's public model list
--    (`GET https://openrouter.ai/api/v1/models`) for the model pickers. It is
--    global provider data with no workspace column. Ids are stored as the
--    OpenCode / Pi agent model string, `openrouter/<author>/<model>`. Cached
--    prices are for display only: the OpenRouter foreman still reads live
--    endpoint prices on every attempt.
-- 2. `internal.provider_model_catalog_refreshes` holds one lease row per
--    provider, so concurrent maintenance runners (the Node worker and
--    Cloudflare maintenance) fetch at most once every 12 hours.
-- 3. `public.claim_provider_model_catalog_refresh` and
--    `public.refresh_provider_model_catalog` are the service-role-only refresh
--    path. `public.list_provider_model_catalog` is the authenticated read path.
--    Nothing else can read or write the tables.
-- 4. `internal.factory_workflow_foreman_model_denylist` lists OpenRouter models
--    that must not run the workflow foreman. It starts empty and, like
--    `internal.factory_workflow_foreman_models`, is written only by migrations.
-- 5. `internal.is_factory_workflow_foreman_profile` keeps the exact allowlist
--    for Codex, and accepts any OpenCode model of the exact
--    `openrouter/<author>/<model>` shape that is not denylisted. The pattern is
--    the one `openRouterForemanModelId` in
--    `src/lib/factory-workflows/foreman-provider-route.ts` uses, so the worker
--    can route every profile the database enrolls. Each attempt is still
--    capped by live endpoint prices, `max_tokens` with `require_parameters`,
--    and the per-attempt and per-session budgets.

set lock_timeout = '5s';

create table internal.provider_model_catalog (
  provider text not null check (provider = 'openrouter'),
  model_id text not null check (
    model_id ~ '^openrouter/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$'
  ),
  canonical_slug text check (canonical_slug is null or length(canonical_slug) between 1 and 200),
  name text check (name is null or length(name) between 1 and 200),
  context_length integer check (context_length is null or context_length > 0),
  max_completion_tokens integer check (max_completion_tokens is null or max_completion_tokens > 0),
  -- USD per token (or per request) as OpenRouter publishes it: decimal strings.
  pricing jsonb check (
    pricing is null or (
      jsonb_typeof(pricing) = 'object'
      and pricing - array['prompt', 'completion', 'request', 'internal_reasoning'] = '{}'::jsonb
      and coalesce(jsonb_typeof(pricing -> 'prompt'), 'string') = 'string'
      and coalesce(jsonb_typeof(pricing -> 'completion'), 'string') = 'string'
      and coalesce(jsonb_typeof(pricing -> 'request'), 'string') = 'string'
      and coalesce(jsonb_typeof(pricing -> 'internal_reasoning'), 'string') = 'string'
      and coalesce(pricing ->> 'prompt', '0') ~ '^\d{1,9}(\.\d{1,24})?$'
      and coalesce(pricing ->> 'completion', '0') ~ '^\d{1,9}(\.\d{1,24})?$'
      and coalesce(pricing ->> 'request', '0') ~ '^\d{1,9}(\.\d{1,24})?$'
      and coalesce(pricing ->> 'internal_reasoning', '0') ~ '^\d{1,9}(\.\d{1,24})?$'
    )
  ),
  supported_parameters text[] not null default '{}' check (
    cardinality(supported_parameters) <= 64
    and array_position(supported_parameters, null) is null
  ),
  -- When this row's metadata last changed.
  fetched_at timestamptz not null default now(),
  -- The last refresh that listed this model.
  last_seen_at timestamptz not null default now(),
  -- Set when a refresh no longer lists the model; cleared when it returns.
  delisted_at timestamptz,
  primary key (provider, model_id)
);

comment on table internal.provider_model_catalog is
  'Global, public provider model metadata for pickers. Written only by refresh_provider_model_catalog; read through list_provider_model_catalog. Prices are display-only.';

alter table internal.provider_model_catalog enable row level security;
revoke all on table internal.provider_model_catalog from public, anon, authenticated, service_role;

create table internal.provider_model_catalog_refreshes (
  provider text primary key check (provider = 'openrouter'),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  listed_count integer not null default 0 check (listed_count >= 0),
  check ((lease_token is null) = (lease_expires_at is null))
);

comment on table internal.provider_model_catalog_refreshes is
  'Refresh lease and cadence per provider model catalog. Written only by the catalog refresh functions.';

alter table internal.provider_model_catalog_refreshes enable row level security;
revoke all on table internal.provider_model_catalog_refreshes from public, anon, authenticated, service_role;

-- Returns a lease token when this runner should fetch now, or null. A refresh
-- is due 12 hours after the last success; after a failed attempt the next
-- claim waits 15 minutes, and a lease lasts 5 minutes.
create function public.claim_provider_model_catalog_refresh(p_provider text) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_token uuid;
begin
  if p_provider is distinct from 'openrouter' then
    raise exception 'Unknown model catalog provider.' using errcode = '22023';
  end if;

  insert into internal.provider_model_catalog_refreshes (provider)
  values (p_provider)
  on conflict (provider) do nothing;

  update internal.provider_model_catalog_refreshes refresh
  set lease_token = gen_random_uuid(),
      lease_expires_at = now() + interval '5 minutes',
      last_attempt_at = now()
  where refresh.provider = p_provider
    and (refresh.lease_expires_at is null or refresh.lease_expires_at <= now())
    and (refresh.last_success_at is null or refresh.last_success_at <= now() - interval '12 hours')
    and (refresh.last_attempt_at is null or refresh.last_attempt_at <= now() - interval '15 minutes')
  returning refresh.lease_token into v_token;

  return v_token;
end;
$$;

revoke all on function public.claim_provider_model_catalog_refresh(text) from public, anon, authenticated;
grant execute on function public.claim_provider_model_catalog_refresh(text) to service_role;

-- Upserts the fetched models under a live lease, marks models the list no
-- longer has as delisted, and prunes rows delisted for 30 days. A list less
-- than half the size of the current one upserts but delists nothing, so a
-- truncated upstream answer cannot empty the catalog.
create function public.refresh_provider_model_catalog(
  p_provider text,
  p_lease_token uuid,
  p_models jsonb
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_now timestamptz := now();
  v_listed integer;
  v_incoming integer;
  v_upserted integer;
  v_delisted integer := 0;
  v_pruned integer;
begin
  perform 1 from internal.provider_model_catalog_refreshes refresh
  where refresh.provider = p_provider
    and refresh.lease_token = p_lease_token
    and refresh.lease_expires_at > v_now
  for update;
  if not found then
    raise exception 'The model catalog refresh lease is not held.' using errcode = 'PT409';
  end if;

  if jsonb_typeof(p_models) is distinct from 'array'
    or jsonb_array_length(p_models) not between 1 and 5000 then
    raise exception 'The model catalog must list between 1 and 5000 models.' using errcode = '22023';
  end if;

  select count(*) into v_listed from internal.provider_model_catalog catalog
  where catalog.provider = p_provider and catalog.delisted_at is null;

  with incoming as (
    select distinct on (model.model_id) model.*
    from jsonb_to_recordset(p_models) as model(
      model_id text,
      canonical_slug text,
      name text,
      context_length integer,
      max_completion_tokens integer,
      pricing jsonb,
      supported_parameters text[]
    )
    order by model.model_id
  )
  insert into internal.provider_model_catalog as catalog (
    provider, model_id, canonical_slug, name, context_length, max_completion_tokens,
    pricing, supported_parameters, fetched_at, last_seen_at, delisted_at
  )
  select p_provider, incoming.model_id, incoming.canonical_slug, incoming.name,
    incoming.context_length, incoming.max_completion_tokens, incoming.pricing,
    coalesce(incoming.supported_parameters, '{}'), v_now, v_now, null
  from incoming
  on conflict (provider, model_id) do update
  set canonical_slug = excluded.canonical_slug,
      name = excluded.name,
      context_length = excluded.context_length,
      max_completion_tokens = excluded.max_completion_tokens,
      pricing = excluded.pricing,
      supported_parameters = excluded.supported_parameters,
      fetched_at = case
        when (catalog.canonical_slug, catalog.name, catalog.context_length,
              catalog.max_completion_tokens, catalog.pricing, catalog.supported_parameters)
          is distinct from
             (excluded.canonical_slug, excluded.name, excluded.context_length,
              excluded.max_completion_tokens, excluded.pricing, excluded.supported_parameters)
        then v_now
        else catalog.fetched_at
      end,
      last_seen_at = v_now,
      delisted_at = null;
  get diagnostics v_upserted = row_count;

  select count(*) into v_incoming from internal.provider_model_catalog catalog
  where catalog.provider = p_provider and catalog.last_seen_at = v_now;

  if v_incoming * 2 >= v_listed then
    update internal.provider_model_catalog catalog
    set delisted_at = v_now
    where catalog.provider = p_provider
      and catalog.delisted_at is null
      and catalog.last_seen_at < v_now;
    get diagnostics v_delisted = row_count;
  end if;

  delete from internal.provider_model_catalog catalog
  where catalog.provider = p_provider
    and catalog.delisted_at < v_now - interval '30 days';
  get diagnostics v_pruned = row_count;

  update internal.provider_model_catalog_refreshes refresh
  set lease_token = null,
      lease_expires_at = null,
      last_success_at = v_now,
      listed_count = v_incoming
  where refresh.provider = p_provider;

  return jsonb_build_object(
    'upserted', v_upserted,
    'listed', v_incoming,
    'delisted', v_delisted,
    'pruned', v_pruned
  );
end;
$$;

revoke all on function public.refresh_provider_model_catalog(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.refresh_provider_model_catalog(text, uuid, jsonb) to service_role;

create table internal.factory_workflow_foreman_model_denylist (
  model text primary key check (
    model ~ '^openrouter/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$'
  ),
  reason text not null check (length(btrim(reason)) between 1 and 500)
);

comment on table internal.factory_workflow_foreman_model_denylist is
  'OpenRouter models that may not run the workflow foreman. Written only by migrations; mirrors FOREMAN_OPENROUTER_DENYLIST in TypeScript.';

alter table internal.factory_workflow_foreman_model_denylist enable row level security;
revoke all on table internal.factory_workflow_foreman_model_denylist from public, anon, authenticated, service_role;

-- Display fields for the model pickers. Public provider data only, with no
-- workspace, factory or session argument, so a definer function can serve
-- every signed-in user; it still returns nothing without an auth.uid(). `foreman_capable` means
-- the cached endpoints accept `max_tokens`, prompt and completion prices are
-- present, and the model is not denylisted; the foreman still re-checks live
-- endpoint pricing on every attempt.
-- Returns one JSON array rather than a set of rows: PostgREST caps row sets at
-- `api.max_rows` (1000), and OpenRouter lists more models than that.
create function public.list_provider_model_catalog() returns jsonb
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
      catalog.delisted_at is not null as delisted,
      catalog.last_seen_at
    from internal.provider_model_catalog catalog
    where auth.uid() is not null
    order by catalog.provider, catalog.model_id
    limit 5000
  ) listed;
$$;

revoke all on function public.list_provider_model_catalog() from public, anon, authenticated;
grant execute on function public.list_provider_model_catalog() to authenticated;

-- OpenCode foreman models no longer need an exact row: the pattern and the
-- denylist decide. Codex keeps its exact allowlist, because every Codex model
-- needs a pinned snapshot and rate in foreman-openai.ts.
delete from internal.factory_workflow_foreman_models where agent_provider = 'opencode';

comment on table internal.factory_workflow_foreman_models is
  'Exact Codex models a workflow foreman profile may use. Written only by migrations; mirrors FOREMAN_MODELS in TypeScript. OpenCode models are gated by pattern and factory_workflow_foreman_model_denylist instead.';

create or replace function internal.is_factory_workflow_foreman_profile(p_definition jsonb) returns boolean
    language sql stable
    set search_path to ''
    as $$
  select case p_definition#>>'{agent,provider}'
    when 'codex' then exists (
      select 1 from internal.factory_workflow_foreman_models listed
      where listed.agent_provider = 'codex'
        and listed.model = p_definition#>>'{agent,model}'
    )
    when 'opencode' then coalesce(
      p_definition#>>'{agent,model}' ~
        '^openrouter/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$',
      false
    ) and not exists (
      select 1 from internal.factory_workflow_foreman_model_denylist denied
      where denied.model = p_definition#>>'{agent,model}'
    )
    else false
  end;
$$;

revoke all on function internal.is_factory_workflow_foreman_profile(jsonb) from public, anon, authenticated;
