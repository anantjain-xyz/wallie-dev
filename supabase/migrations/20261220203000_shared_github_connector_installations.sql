-- Migration: shared_github_connector_installations
--
-- The factory connector can now use a GitHub App installation that several
-- workspaces linked (20261220201500_shared_github_installations.sql). Each
-- workspace configures its own internal.connector_installations row with its
-- own generation, credential pointer and disconnect state. Design: docs/proposals/
-- shared-connector-installations.md (Option A).
--
-- Before: connector_installations_provider_external_tenant_id_externa_key made
-- (provider, external_tenant_id, external_installation_id) unique across all
-- workspaces, and configure_connector_installation refused a second workspace
-- with "Connector installation is unavailable".
--
-- After:
--   * The global key is replaced by a partial unique index that still covers
--     Linear and Slack, so those providers keep exactly one workspace per tenant
--     (their configure functions still refuse a second workspace). GitHub rows
--     are unique only per (workspace_id, provider, external_tenant_id), the key
--     that already exists.
--   * configure_connector_installation no longer refuses provider github when
--     another workspace has a row for the same installation. It still requires
--     the caller's own, unsuspended github_installations row for that
--     installation, which /api/github/link and its callback create only after
--     proving account ownership or organization admin. Otherwise the body is
--     copied from 20260422000000_init.sql.
--
-- Not changed: factory_connector_resources stays globally exclusive, so one
-- repository maps to one factory. Ingest resolves the mapped resource first and
-- then that resource's own installation_id, so a webhook still reaches one row.
-- No foreign key or ON CONFLICT clause uses the dropped key. RLS and grants are
-- unchanged: connector_installations stays service-only.

set lock_timeout = '5s';

create unique index connector_installations_exclusive_tenant_key
  on internal.connector_installations (provider, external_tenant_id, external_installation_id)
  where provider <> 'github';

alter table internal.connector_installations
  -- The partial index above keeps this guarantee for Linear and Slack; dropping
  -- it for GitHub is the point of the change.
  -- squawk-ignore ban-drop-constraint
  drop constraint connector_installations_provider_external_tenant_id_externa_key;

create or replace function public.configure_connector_installation(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_provider public.connector_provider, p_external_tenant_id text, p_external_installation_id text, p_expected_generation bigint, p_linear_secret_id uuid DEFAULT NULL::uuid, p_linear_material_revision bigint DEFAULT NULL::bigint) RETURNS TABLE(installation_id uuid, generation bigint)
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
  -- A GitHub App installation can be configured by every workspace that linked
  -- it; the github_installations row checked below exists only after that
  -- workspace proved account ownership or organization admin. Linear still
  -- allows one workspace per organization.
  if p_provider is distinct from 'github' and exists (
    select 1 from internal.connector_installations claimed
    where (claimed.provider, claimed.external_tenant_id, claimed.external_installation_id) =
      (p_provider, p_external_tenant_id, p_external_installation_id) and claimed.workspace_id <> p_workspace_id
  ) then
    raise exception 'Connector installation is unavailable.' using errcode = 'P0002';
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

