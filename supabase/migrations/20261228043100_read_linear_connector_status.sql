-- Migration: read_linear_connector_status
--
-- A Linear connector installation is pinned to one revision of the workspace's
-- LINEAR_API_KEY, so replacing the key stops the connector until a workspace
-- owner or admin verifies the new key in Factory -> Connectors. Onboarding and
-- Workspace -> Integrations read only whether a key is saved, so they kept
-- showing Linear as connected. This gives them the connector's side.
--
-- null: no Linear connector, or every one was disconnected on purpose.
-- 'connected': a connector uses the current key.
-- 'needs_reconnect': a connector is set up, but its key was replaced or removed.
--
-- Rows are per Linear organization and one key belongs to one organization, so
-- a connector on the current key settles it, whatever an older organization's
-- row says. Only the status leaves the function: no key material or ids.

set lock_timeout = '5s';

create function public.read_workspace_linear_connector_status(p_workspace_id uuid) returns text
    language sql stable security definer
    set search_path to ''
    as $$
  select case
    when bool_or(internal.connector_installation_is_available(installation)) then 'connected'
    when count(*) > 0 then 'needs_reconnect'
  end
  from internal.connector_installations installation
  where installation.workspace_id = p_workspace_id and installation.provider = 'linear'
    and installation.disconnected_at is null
$$;

revoke all on function public.read_workspace_linear_connector_status(uuid) from public, anon, authenticated;
grant execute on function public.read_workspace_linear_connector_status(uuid) to service_role;
