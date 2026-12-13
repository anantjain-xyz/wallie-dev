-- Migration: shared_linear_connector_installations
--
-- Several workspaces can now configure the factory connector for one Linear
-- organization, each with its own internal.connector_installations row pinned
-- to its own LINEAR_API_KEY. Design: docs/proposals/shared-connector-installations.md
-- (Option A); GitHub shipped in 20261220203000_shared_github_connector_installations.sql.
--
-- Before: a partial unique index kept one Linear (and Slack) row per tenant
-- across workspaces, and configure_connector_installation refused a second
-- workspace with "Connector installation is unavailable".
--
-- After:
--   * The index covers Slack only (connector_installations_exclusive_slack_key).
--   * configure_connector_installation gains p_linear_admin_verified (default
--     false). The database cannot reach Linear, so the setup route queries
--     viewer { admin } with the workspace's own key and passes the result. When
--     another workspace already has a row for the organization, the call is
--     refused with PT403 unless the flag is true. The first workspace's setup is
--     unchanged. Claims of one organization are serialized with a transaction
--     advisory lock so two concurrent first claims cannot both skip the proof.
--     The flag must be false for GitHub. The old signature is dropped and the
--     function is recreated with the same service_role-only grants.
--
-- Unchanged: each row keeps its own generation, credential reference and
-- disconnect state, so revoking or rotating one workspace's key affects only
-- that workspace. Linear discovery, outbound and authority resolve the
-- credential through the resource's own installation row
-- (read_connector_subscription), so each workspace uses its own key.
-- Resources stay exclusive (released_at) as before. RLS is unchanged.

set lock_timeout = '5s';

create unique index connector_installations_exclusive_slack_key
  on internal.connector_installations (provider, external_tenant_id, external_installation_id)
  where provider = 'slack';

drop index internal.connector_installations_exclusive_tenant_key;

-- The replacement below takes the same named arguments plus a defaulted flag,
-- so callers that omit p_linear_admin_verified (the previous app build) still
-- resolve to it.
-- squawk-ignore ban-drop-function
drop function public.configure_connector_installation(uuid, uuid, uuid, public.connector_provider, text, text,
  bigint, uuid, bigint);

create function public.configure_connector_installation(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_provider public.connector_provider, p_external_tenant_id text, p_external_installation_id text, p_expected_generation bigint, p_linear_secret_id uuid DEFAULT NULL::uuid, p_linear_material_revision bigint DEFAULT NULL::bigint, p_linear_admin_verified boolean DEFAULT false) RETURNS TABLE(installation_id uuid, generation bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  installation internal.connector_installations;
  credential_id uuid;
  material_revision bigint;
begin
  perform internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);

  select target.* into installation
  from internal.connector_installations target
  where (target.workspace_id, target.provider, target.external_tenant_id) =
    (p_workspace_id, p_provider, p_external_tenant_id)
  for update;
  -- Several workspaces can configure one GitHub App installation or Linear
  -- organization, each with its own row. GitHub linking already proved account
  -- ownership or organization admin before the github_installations row checked
  -- below existed. Linear has no OAuth, so the server verifies that this
  -- workspace's own LINEAR_API_KEY belongs to a Linear admin and passes
  -- p_linear_admin_verified; it is required whenever another workspace already
  -- holds the organization. The first workspace needs no admin key. The lock
  -- serializes concurrent claims of one organization so two first claims
  -- cannot both skip the proof.
  if p_provider = 'linear' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'connector-installation-claim:linear:' || p_external_tenant_id, 0));
    if not coalesce(p_linear_admin_verified, false) and exists (
      select 1 from internal.connector_installations claimed
      where (claimed.provider, claimed.external_tenant_id) = ('linear', p_external_tenant_id)
        and claimed.workspace_id <> p_workspace_id
    ) then
      raise exception 'Another workspace uses this Linear organization. Save a Linear admin''s API key to connect it here.'
        using errcode = 'PT403';
    end if;
  elsif p_linear_admin_verified then
    raise exception 'Connector credential does not match its provider.' using errcode = '22023';
  end if;
  if p_expected_generation is distinct from coalesce(installation.generation, 0) then
    raise exception 'Connector installation changed.' using errcode = 'PT409';
  end if;
  if installation.external_installation_id <> p_external_installation_id
    and internal.connector_installation_is_available(installation) then
    raise exception 'Disconnect the current connector installation before replacement.' using errcode = 'PT409';
  end if;

  if p_provider is null
    or num_nonnulls(p_linear_secret_id, p_linear_material_revision) <>
      (case when p_provider = 'linear' then 2 else 0 end) then
    raise exception 'Connector credential does not match its provider.' using errcode = '22023';
  end if;
  if p_provider = 'github' then
    select github.id into credential_id
    from public.github_installations github
    where github.workspace_id = p_workspace_id and github.installation_id::text = p_external_installation_id
      and not github.suspended
    for share;
    if not found then
      raise exception 'GitHub installation is unavailable.' using errcode = 'P0002';
    end if;
  elsif p_provider = 'linear' then
    select secret.id, secret.material_revision into credential_id, material_revision
    from public.workspace_secrets secret
    where secret.workspace_id = p_workspace_id and secret.key = 'LINEAR_API_KEY'
    for share;
    if (credential_id, material_revision) is distinct from (p_linear_secret_id, p_linear_material_revision) then
      raise exception 'Verified Linear credential changed.' using errcode = 'PT409';
    end if;
  end if;

  if installation.id is null then
    insert into internal.connector_installations as target (
      workspace_id, provider, external_tenant_id, external_installation_id, generation,
      legacy_credential_id, linear_material_revision
    ) values (
      p_workspace_id, p_provider, p_external_tenant_id, p_external_installation_id, 1,
      credential_id, material_revision
    ) returning target.id, target.generation into installation_id, generation;
  else
    update internal.connector_installations target set generation = target.generation + 1,
      external_installation_id = p_external_installation_id,
      legacy_credential_id = credential_id, linear_material_revision = material_revision,
      disconnected_at = null, updated_at = clock_timestamp()
    where target.id = installation.id returning target.id, target.generation into installation_id, generation;
  end if;
  return next;
exception when unique_violation then
  raise exception 'Connector installation or credential is already claimed.' using errcode = 'PT409';
when check_violation then
  raise exception 'Connector installation or credential is invalid.' using errcode = '22023';
end;
$$;

revoke all on function public.configure_connector_installation(uuid, uuid, uuid, public.connector_provider, text, text,
  bigint, uuid, bigint, boolean) from public, anon, authenticated;
grant execute on function public.configure_connector_installation(uuid, uuid, uuid, public.connector_provider, text,
  text, bigint, uuid, bigint, boolean) to service_role;
