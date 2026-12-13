-- Migration: seed_workspace_agent_config
--
-- New workspaces start on the OpenCode agent; existing workspaces keep the
-- agent and model they run today.
--
-- Before: a workspace with no `agent_provider` row in workspace_agent_config
-- runs Codex (UNSET_AGENT_PROVIDER_FALLBACK in src/lib/agent-config/contracts.ts),
-- and one with no `agent_model` row runs the provider's recommended model.
-- Every row in the table was saved by a person.
--
-- After:
-- * workspace_agent_config.seeded marks a row Wallie wrote (the new-workspace
--   seed or a backfill below) rather than one a person saved. Only an insert can
--   set it and every update clears it, so an explicit save of the same value
--   counts as a save. Onboarding's
--   "Agent settings configured" check ignores seeded rows.
-- * internal.seed_workspace_agent_config(), an AFTER INSERT trigger on
--   public.workspaces, writes a seeded `agent_provider = "opencode"`
--   (NEW_WORKSPACE_AGENT_PROVIDER) for each new workspace. It writes no
--   `agent_model`, so the workspace follows the recommended OpenRouter model
--   in src/lib/agent-config/model-catalog.ts. Workspace creation via
--   public.create_workspace and direct inserts both go through the trigger.
-- * Every existing workspace without an `agent_provider` row gets a seeded
--   `agent_provider = "codex"`, the provider it already runs.
-- * Every existing OpenCode or Pi workspace without an `agent_model` row gets
--   a seeded `agent_model = "opencode/gpt-5.6-sol"`, the model those providers
--   recommended until now. It runs on the OpenCode Zen key those workspaces
--   already have; the new OpenRouter recommendation would need a new key.
--   Workspaces created after this migration are never pinned this way.
--
-- The seed trigger is created before the backfills: CREATE TRIGGER takes a
-- SHARE ROW EXCLUSIVE lock on public.workspaces, so a workspace inserted
-- concurrently either committed before the lock (and is backfilled) or waits
-- and then fires the trigger.

set lock_timeout = '5s';

alter table public.workspace_agent_config
  add column seeded boolean not null default false;

comment on column public.workspace_agent_config.seeded is
  'True while the row holds a value Wallie wrote (the new-workspace seed or a backfill), not one a person saved. Any update clears it.';

create function internal.clear_workspace_agent_config_seeded() returns trigger
language plpgsql
set search_path to ''
as $$
begin
  new.seeded := false;
  return new;
end;
$$;

revoke all on function internal.clear_workspace_agent_config_seeded() from public, anon,
  authenticated, service_role;

-- Only an insert can set seeded: every update is a save.
create trigger workspace_agent_config_clear_seeded
before update on public.workspace_agent_config
for each row execute function internal.clear_workspace_agent_config_seeded();

create function internal.seed_workspace_agent_config() returns trigger
language plpgsql security definer
set search_path to ''
as $$
begin
  insert into public.workspace_agent_config (workspace_id, key, value_json, seeded)
  values (new.id, 'agent_provider', to_jsonb('opencode'::text), true)
  on conflict (workspace_id, key) do nothing;
  return new;
end;
$$;

revoke all on function internal.seed_workspace_agent_config() from public, anon, authenticated,
  service_role;

create trigger workspaces_seed_agent_config
after insert on public.workspaces
for each row execute function internal.seed_workspace_agent_config();

-- The backfills are functions so supabase/tests/workspace_agent_config_seed.sql
-- can replay them; both are idempotent.
create function internal.backfill_workspace_agent_provider() returns integer
language plpgsql
set search_path to ''
as $$
declare
  inserted integer;
begin
  insert into public.workspace_agent_config (workspace_id, key, value_json, seeded)
  select workspace.id, 'agent_provider', to_jsonb('codex'::text), true
  from public.workspaces workspace
  where not exists (
    select 1
    from public.workspace_agent_config config
    where config.workspace_id = workspace.id
      and config.key = 'agent_provider'
  )
  on conflict (workspace_id, key) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function internal.backfill_workspace_agent_provider() from public, anon,
  authenticated, service_role;

-- Only a person-saved OpenCode or Pi provider qualifies. A seeded "opencode"
-- row belongs to a workspace created after this migration, which follows the
-- catalog instead.
create function internal.backfill_workspace_opencode_model() returns integer
language plpgsql
set search_path to ''
as $$
declare
  inserted integer;
begin
  insert into public.workspace_agent_config (workspace_id, key, value_json, seeded)
  select provider.workspace_id, 'agent_model', to_jsonb('opencode/gpt-5.6-sol'::text), true
  from public.workspace_agent_config provider
  where provider.key = 'agent_provider'
    and not provider.seeded
    and jsonb_typeof(provider.value_json) = 'string'
    and provider.value_json #>> '{}' in ('opencode', 'pi')
    and not exists (
      select 1
      from public.workspace_agent_config model
      where model.workspace_id = provider.workspace_id
        and model.key = 'agent_model'
    )
  on conflict (workspace_id, key) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function internal.backfill_workspace_opencode_model() from public, anon,
  authenticated, service_role;

select internal.backfill_workspace_agent_provider();
select internal.backfill_workspace_opencode_model();
