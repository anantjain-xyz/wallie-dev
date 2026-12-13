-- Migration: codex_device_auth_any_connected_sandbox
--
-- ChatGPT (Codex device) sign-in runs `codex login` in a short-lived sandbox.
-- It only needs some connected sandbox, not the one that runs Wallie sessions,
-- so `loadCodexAuthSandboxConnection()` in
-- `src/lib/codex/auth-sandbox-connection.ts` now picks the workspace's active
-- provider when it is connected and otherwise the first connected, enabled
-- provider.
--
-- `public.begin_codex_device_auth_flow` rejected every provider but the
-- workspace's active one with 'inactive'. This redefinition drops only that
-- check. It still serializes on the workspace advisory lock and still returns
-- 'locked' while that provider's connection is being changed, 'missing' when
-- the provider has no saved connection, 'invalid' when it is not connected, and
-- 'stale' when the caller's connection revision no longer matches. The rest of
-- the body is copied unchanged from the baseline. CREATE OR REPLACE keeps the
-- function's service_role-only grants.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.begin_codex_device_auth_flow(flow_id uuid, target_user_id uuid, target_workspace_id uuid, target_provider text, target_connection_revision uuid, target_expires_at timestamp with time zone) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  current_revision uuid;
  current_status text;
begin
  if target_provider not in ('vercel', 'e2b', 'daytona') then return 'unsupported'; end if;

  perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text, 0));
  delete from public.workspace_sandbox_connection_mutations where expires_at <= now();

  if exists (
    select 1 from public.workspace_sandbox_connection_mutations
    where workspace_id = target_workspace_id
      and provider = target_provider
      and expires_at > now()
  ) then return 'locked'; end if;

  if target_provider = 'vercel' then
    select connection_revision, status into current_revision, current_status
    from public.workspace_vercel_sandbox_connections
    where workspace_id = target_workspace_id;
  elsif target_provider = 'e2b' then
    select connection_revision, status into current_revision, current_status
    from public.workspace_e2b_sandbox_connections
    where workspace_id = target_workspace_id;
  else
    select connection_revision, status into current_revision, current_status
    from public.workspace_daytona_sandbox_connections
    where workspace_id = target_workspace_id;
  end if;

  if current_revision is null then return 'missing'; end if;
  if current_status <> 'connected' then return 'invalid'; end if;
  if current_revision <> target_connection_revision then return 'stale'; end if;

  insert into public.codex_device_auth_flows (
    id,
    user_id,
    workspace_id,
    sandbox_provider,
    sandbox_connection_revision,
    sandbox_id,
    command_id,
    status,
    expires_at
  ) values (
    flow_id,
    target_user_id,
    target_workspace_id,
    target_provider,
    target_connection_revision,
    'provisioning:' || flow_id::text,
    'provisioning',
    'starting',
    target_expires_at
  );

  return 'started';
end;
$$;
