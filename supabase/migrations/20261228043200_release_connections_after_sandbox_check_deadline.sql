-- Migration: release_connections_after_sandbox_check_deadline
--
-- A sandbox check whose process died stays 'running'. Both functions below
-- treated it as live work for an hour after it started, so a manager could not
-- replace the connection or change the default provider although nothing ran.
--
-- A check now stops itself after 14 minutes
-- (`src/lib/sandbox-capabilities/constants.ts`), so one that started more than
-- 15 minutes ago is not running. Only that interval changed in either body.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.begin_sandbox_connection_mutation(target_workspace_id uuid, target_provider text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  acquired_lock_id uuid := gen_random_uuid();
  selected_provider text;
begin
  if target_provider not in ('vercel', 'e2b', 'daytona') then
    raise exception 'Unsupported sandbox provider.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text, 0));

  delete from public.workspace_sandbox_connection_mutations where expires_at <= now();

  if exists (
    select 1 from public.workspace_sandbox_connection_mutations
    where workspace_id = target_workspace_id
      and provider = target_provider
      and expires_at > now()
  ) then
    return 'locked';
  end if;

  select active_provider into selected_provider
  from public.workspace_sandbox_settings
  where workspace_id = target_workspace_id;
  selected_provider := coalesce(selected_provider, 'vercel');

  if exists (
    select 1 from public.agent_runs
    where workspace_id = target_workspace_id
      and sandbox_provider = target_provider
      and status in ('queued', 'started', 'running')
  ) or exists (
    select 1 from public.sandbox_capability_checks
    where workspace_id = target_workspace_id
      and sandbox_provider = target_provider
      and status = 'running'
      and checked_at > now() - interval '15 minutes'
  ) or (
    selected_provider = target_provider and exists (
      select 1 from public.agent_jobs
      where workspace_id = target_workspace_id
        and status in ('queued', 'started', 'running')
    )
  ) or exists (
    select 1 from public.codex_device_auth_flows
    where workspace_id = target_workspace_id
      and sandbox_provider = target_provider
      and status in ('starting', 'prompted')
      and expires_at > now()
  ) then
    return 'active';
  end if;

  insert into public.workspace_sandbox_connection_mutations (
    workspace_id, provider, lock_id, expires_at
  ) values (
    target_workspace_id, target_provider, acquired_lock_id, now() + interval '15 minutes'
  );

  return acquired_lock_id::text;
end;
$$;

CREATE OR REPLACE FUNCTION public.set_active_sandbox_provider(target_workspace_id uuid, expected_revision bigint, target_provider text, actor_member_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  connection_status text;
begin
  if target_provider not in ('vercel', 'e2b', 'daytona') then return 'unsupported'; end if;

  perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text, 0));
  delete from public.workspace_sandbox_connection_mutations where expires_at <= now();

  if exists (
    select 1 from public.workspace_sandbox_connection_mutations
    where workspace_id = target_workspace_id and expires_at > now()
  ) then return 'locked'; end if;

  if exists (
    select 1 from public.agent_runs
    where workspace_id = target_workspace_id and status in ('queued', 'started', 'running')
  ) or exists (
    select 1 from public.agent_jobs
    where workspace_id = target_workspace_id and status in ('queued', 'started', 'running')
  ) or exists (
    select 1 from public.sandbox_capability_checks
    where workspace_id = target_workspace_id
      and status = 'running'
      and checked_at > now() - interval '15 minutes'
  ) or exists (
    select 1 from public.codex_device_auth_flows
    where workspace_id = target_workspace_id
      and status in ('starting', 'prompted')
      and expires_at > now()
  ) then return 'active'; end if;

  if target_provider = 'vercel' then
    select status into connection_status from public.workspace_vercel_sandbox_connections
    where workspace_id = target_workspace_id;
  elsif target_provider = 'e2b' then
    select status into connection_status from public.workspace_e2b_sandbox_connections
    where workspace_id = target_workspace_id;
  else
    select status into connection_status from public.workspace_daytona_sandbox_connections
    where workspace_id = target_workspace_id;
  end if;

  if connection_status is null then return 'missing'; end if;
  if connection_status <> 'connected' then return 'invalid'; end if;

  update public.workspace_sandbox_settings
  set active_provider = target_provider,
      revision = revision + 1,
      updated_by_member_id = actor_member_id
  where workspace_id = target_workspace_id and revision = expected_revision;

  if not found then return 'stale'; end if;
  return 'updated';
end;
$$;
