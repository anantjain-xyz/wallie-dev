-- Migration: shared_slack_connector_installations
--
-- Several Wallie workspaces can now install the Slack app into one Slack team.
-- Each workspace keeps its own internal.connector_installations row and its own
-- encrypted bot token (slack_connector_credentials) from its own OAuth
-- exchange. Design: docs/proposals/shared-connector-installations.md (Option A);
-- GitHub and Linear shipped in 20261220203000 and 20261220203200.
--
-- Before: connector_installations_exclusive_slack_key kept one row per
-- (team_id, app_id) across workspaces, and configure_slack_connector_installation
-- refused a second workspace with "Slack connector installation is unavailable".
-- Nothing handled Slack's app_uninstalled or tokens_revoked events.
--
-- After:
--   * The index is dropped; (workspace_id, provider, external_tenant_id) stays
--     unique, so a workspace still has one Slack row per team.
--   * configure_slack_connector_installation gains p_slack_admin_verified
--     (default false). When another workspace already holds (team_id, app_id),
--     the call is refused with PT403 unless the OAuth callback verified, with
--     users.info, that the installing Slack user is a Slack admin or owner. The
--     first workspace's install is unchanged. Claims of one team and app are
--     serialized with a transaction advisory lock. The old signature is
--     dropped; the replacement keeps the same named arguments plus the
--     defaulted flag and the same service_role-only grants.
--   * public.revoke_slack_connector_installations (service_role only)
--     disconnects every live installation row for (team_id, app_id) when Slack
--     reports app_uninstalled, or only the rows whose bot user is listed when it
--     reports tokens_revoked. Each row is disconnected the way
--     disconnect_connector_installation does it: the token is cleared, the
--     credential pointer removed, disconnected_at set and generation advanced,
--     so in-flight work is fenced. Mappings and history are kept. Slack
--     retries events, so a revocation carries its event_time and skips any
--     installation whose credential was configured at or after that time
--     (slack_connector_credentials.configured_at): a retried or late uninstall
--     cannot clear a token from a later reconnect.
--
-- Unchanged: enqueue_slack_connector_event still resolves the one active
-- resource for (team, channel) (released_at is null) and then that resource's
-- own installation and token, so an event reaches one workspace. Slack rate
-- limit cooldowns stay keyed by (team_id, app_id, method), which matches how
-- Slack applies them. RLS is unchanged.

set lock_timeout = '5s';

drop index internal.connector_installations_exclusive_slack_key;

-- When this workspace's current token was stored; null for tokens stored
-- before this migration, which any revocation may clear.
alter table internal.slack_connector_credentials add column configured_at timestamptz;

-- The replacement below takes the same named arguments plus a defaulted flag,
-- so callers that omit p_slack_admin_verified (the previous app build) still
-- resolve to it.
-- squawk-ignore ban-drop-function
drop function public.configure_slack_connector_installation(uuid, uuid, uuid, text, text, text, text, bigint, text,
  text[]);

create function public.configure_slack_connector_installation(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_team_id text, p_team_name text, p_app_id text, p_bot_user_id text, p_expected_generation bigint, p_encrypted_token text, p_granted_scopes text[], p_slack_admin_verified boolean DEFAULT false) RETURNS TABLE(installation_id uuid, generation bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  installation internal.connector_installations;
  next_credential_id uuid := gen_random_uuid();
  granted_scopes text[];
begin
  perform internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);
  if p_team_id is null or p_team_id !~ '^T[A-Z0-9]{2,63}$'
    or p_app_id is null or p_app_id !~ '^A[A-Z0-9]{2,63}$'
    or p_encrypted_token is null or p_granted_scopes is null or cardinality(p_granted_scopes) > 128
    or coalesce(array_ndims(p_granted_scopes), 1) <> 1
    or exists (select 1 from unnest(p_granted_scopes) scope
      where scope is null or scope !~ '^[a-z][a-z0-9_.:-]{0,127}$') then
    raise exception 'Slack connector credential is invalid.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct scope order by scope), array[]::text[]) into granted_scopes
  from unnest(p_granted_scopes) scope;

  select target.* into installation from internal.connector_installations target
  where (target.workspace_id, target.provider, target.external_tenant_id) = (p_workspace_id, 'slack', p_team_id)
  for update;
  -- Several workspaces can install the app into one Slack team; each keeps its
  -- own row and its own encrypted token from its own OAuth exchange. When
  -- another workspace already holds (team, app), the callback must have shown
  -- that the installing Slack user is a Slack admin or owner (users.info) and
  -- passes p_slack_admin_verified. The first workspace needs no proof. The lock
  -- serializes claims of one team and app so two first claims cannot both
  -- skip the proof.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'connector-installation-claim:slack:' || p_team_id || ':' || p_app_id, 0));
  if not coalesce(p_slack_admin_verified, false) and exists (
    select 1 from internal.connector_installations claimed
    where (claimed.provider, claimed.external_tenant_id, claimed.external_installation_id) = ('slack', p_team_id, p_app_id)
      and claimed.workspace_id <> p_workspace_id
  ) then
    raise exception 'Another workspace uses this Slack workspace. A Slack admin or owner must install it here.'
      using errcode = 'PT403';
  end if;
  if p_expected_generation is distinct from coalesce(installation.generation, 0) then
    raise exception 'Slack connector installation changed.' using errcode = 'PT409';
  end if;
  if installation.external_installation_id <> p_app_id
    and internal.connector_installation_is_available(installation) then
    raise exception 'Disconnect the current Slack connector installation before replacement.' using errcode = 'PT409';
  end if;

  if installation.id is null then
    insert into internal.connector_installations as target (
      workspace_id, provider, external_tenant_id, external_installation_id, generation, legacy_credential_id
    ) values (p_workspace_id, 'slack', p_team_id, p_app_id, 1, next_credential_id)
    returning target.id, target.generation into installation_id, generation;
  else
    update internal.connector_installations target
    set external_installation_id = p_app_id, generation = target.generation + 1,
      legacy_credential_id = next_credential_id, disconnected_at = null, updated_at = clock_timestamp()
    where target.id = installation.id returning target.id, target.generation into installation_id, generation;
  end if;
  insert into internal.slack_connector_credentials (
    installation_id, credential_id, team_name, bot_user_id, encrypted_token, granted_scopes, configured_at
  ) values (
    installation_id, next_credential_id, btrim(p_team_name), p_bot_user_id, p_encrypted_token, granted_scopes,
    clock_timestamp()
  )
  on conflict on constraint slack_connector_credentials_pkey do update set
    credential_id = excluded.credential_id, team_name = excluded.team_name, bot_user_id = excluded.bot_user_id,
    encrypted_token = excluded.encrypted_token, granted_scopes = excluded.granted_scopes,
    configured_at = excluded.configured_at;
  return next;
exception when unique_violation then
  raise exception 'Slack connector installation is already claimed.' using errcode = 'PT409';
when check_violation or not_null_violation then
  raise exception 'Slack connector credential is invalid.' using errcode = '22023';
end;
$_$;

revoke all on function public.configure_slack_connector_installation(uuid, uuid, uuid, text, text, text, text, bigint,
  text, text[], boolean) from public, anon, authenticated;
grant execute on function public.configure_slack_connector_installation(uuid, uuid, uuid, text, text, text, text,
  bigint, text, text[], boolean) to service_role;

create function public.revoke_slack_connector_installations(p_team_id text, p_app_id text,
  p_bot_user_ids text[] default null, p_event_time timestamptz default null)
returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  installation internal.connector_installations;
  revoked integer := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_team_id is null or p_team_id !~ '^T[A-Z0-9]{2,63}$' or p_app_id is null or p_app_id !~ '^A[A-Z0-9]{2,63}$'
    or (p_bot_user_ids is not null and (cardinality(p_bot_user_ids) > 64
      or exists (select 1 from unnest(p_bot_user_ids) bot where bot is null or bot !~ '^[UW][A-Z0-9]{2,63}$'))) then
    raise exception 'Invalid Slack revocation.' using errcode = '22023';
  end if;

  -- Every workspace's row for the team and app, in a stable order.
  for installation in
    select target.* from internal.connector_installations target
    where (target.provider, target.external_tenant_id, target.external_installation_id) = ('slack', p_team_id, p_app_id)
      and target.disconnected_at is null
      and (p_bot_user_ids is null or exists (
        select 1 from internal.slack_connector_credentials credential
        where credential.installation_id = target.id and credential.bot_user_id = any(p_bot_user_ids)
      ))
      -- A retried or late event must not revoke a token stored after it was sent.
      and (p_event_time is null or not exists (
        select 1 from internal.slack_connector_credentials credential
        where credential.installation_id = target.id and credential.configured_at >= p_event_time
      ))
    order by target.id
    for update of target
  loop
    update internal.slack_connector_credentials credential
    set credential_id = null, encrypted_token = null
    where credential.installation_id = installation.id;
    update internal.connector_installations target
    set generation = target.generation + 1, legacy_credential_id = null, linear_material_revision = null,
      disconnected_at = clock_timestamp(), updated_at = clock_timestamp()
    where target.id = installation.id;
    revoked := revoked + 1;
  end loop;
  return revoked;
end;
$$;

revoke all on function public.revoke_slack_connector_installations(text, text, text[], timestamptz) from public, anon, authenticated;
grant execute on function public.revoke_slack_connector_installations(text, text, text[], timestamptz) to service_role;
