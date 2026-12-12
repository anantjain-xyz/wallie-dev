-- Migration: seed_workspace_agent_config
--
-- New workspaces start on the OpenCode agent; existing workspaces keep the
-- agent they run today.
--
-- Before: a workspace with no `agent_provider` row in workspace_agent_config
-- runs Codex (UNSET_AGENT_PROVIDER_FALLBACK in src/lib/agent-config/contracts.ts).
-- Every workspace, new or old, started that way.
--
-- After:
-- * internal.seed_workspace_agent_config(), an AFTER INSERT trigger on
--   public.workspaces, writes `agent_provider = "opencode"`
--   (NEW_WORKSPACE_AGENT_PROVIDER) for each new workspace. It writes no
--   `agent_model`, so the workspace follows the recommended OpenRouter model
--   in src/lib/agent-config/model-catalog.ts. Workspace creation via
--   public.create_workspace and direct inserts both go through the trigger.
-- * Every existing workspace without an `agent_provider` row gets an explicit
--   `agent_provider = "codex"`, the provider it already runs, so the new
--   default never changes an existing workspace. Their models are untouched.
--
-- The trigger is created before the backfill: CREATE TRIGGER takes a SHARE ROW
-- EXCLUSIVE lock on public.workspaces, so a workspace inserted concurrently
-- either committed before the lock (and is backfilled as Codex) or waits and
-- then fires the trigger.

set lock_timeout = '5s';

create function internal.seed_workspace_agent_config() returns trigger
language plpgsql security definer
set search_path to ''
as $$
begin
  insert into public.workspace_agent_config (workspace_id, key, value_json)
  values (new.id, 'agent_provider', to_jsonb('opencode'::text))
  on conflict (workspace_id, key) do nothing;
  return new;
end;
$$;

revoke all on function internal.seed_workspace_agent_config() from public, anon, authenticated,
  service_role;

create trigger workspaces_seed_agent_config
after insert on public.workspaces
for each row execute function internal.seed_workspace_agent_config();

-- Kept as a function so supabase/tests/workspace_agent_config_seed.sql can
-- replay it; it is idempotent.
create function internal.backfill_workspace_agent_provider() returns integer
language plpgsql
set search_path to ''
as $$
declare
  inserted integer;
begin
  insert into public.workspace_agent_config (workspace_id, key, value_json)
  select workspace.id, 'agent_provider', to_jsonb('codex'::text)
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

select internal.backfill_workspace_agent_provider();
