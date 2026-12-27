-- Migration: keep_connector_rules_when_resource_is_switched
--
-- Switching a mapped repository, Linear team or project off or on publishes a
-- new mapping revision. GitHub label rules and Linear write settings apply only
-- under the mapping revision they were saved with, so switching a resource off
-- and on again left them off until someone saved them again, while Linear
-- discovery resumed and started sessions without comments.
--
-- * `public.publish_connector_resource_mapping`: enabling a resource also moves
--   its saved rules and settings to the new revision. A revision carries only
--   the enabled flag, a released resource never comes back, and the same owner
--   or admin check guards the switch and the saves. While the resource is off
--   its rules stay on the older revision, so they remain suspended. Notices and
--   attempts keep the revision they were created with, so work in flight is
--   still fenced. A rule or setting that a manager turned off stays off.
-- * `public.read_linear_connector_outbound_config`: returns the saved settings
--   while the resource is off, as Linear discovery already does. Whether the
--   resource is on is reported separately.
-- * Rules and settings of resources that are on now but were switched since the
--   last save are moved too. Those of a resource that is off follow when it is
--   enabled. Label rules still require the factory definition and execution
--   grant they were saved with.
--
-- The bodies are otherwise unchanged.

set lock_timeout = '5s';

create or replace function public.publish_connector_resource_mapping(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_installation_id uuid, p_expected_installation_generation bigint, p_resource_kind public.connector_resource_kind, p_external_resource_id text, p_expected_revision bigint, p_enabled boolean) RETURNS TABLE(resource_id uuid, revision bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  actor_member_id uuid;
  installation internal.connector_installations;
  resource public.factory_connector_resources;
begin
  actor_member_id := internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);
  if p_enabled then
    perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);
  end if;
  select target.* into installation from internal.connector_installations target
  where (target.workspace_id, target.id) = (p_workspace_id, p_installation_id)
  for update;
  if not found then
    raise exception 'Connector installation is unavailable.' using errcode = 'P0002';
  end if;
  if installation.generation is distinct from p_expected_installation_generation then
    raise exception 'Connector installation changed.' using errcode = 'PT409';
  end if;

  select target.* into resource from public.factory_connector_resources target
  where (target.provider, target.external_tenant_id, target.resource_kind, target.external_resource_id) =
    (installation.provider, installation.external_tenant_id, p_resource_kind, p_external_resource_id)
    and target.released_at is null;
  if resource.id is not null and (resource.workspace_id, resource.factory_id, resource.installation_id) <>
    (p_workspace_id, p_factory_id, p_installation_id) then
    raise exception 'Connector resource is unavailable.' using errcode = 'P0002';
  end if;
  if p_expected_revision is distinct from coalesce(resource.current_revision, 0) then
    raise exception 'Connector mapping changed.' using errcode = 'PT409';
  end if;
  if p_enabled or resource.id is null then
    perform internal.lock_connector_authority(installation, p_factory_id, p_external_resource_id);
    if not internal.connector_installation_is_available(installation)
      or not internal.connector_repository_is_available(installation, p_factory_id, p_external_resource_id) then
      raise exception 'Connector resource is unavailable.' using errcode = 'P0002';
    end if;
  end if;

  resource_id := coalesce(resource.id, gen_random_uuid());
  revision := coalesce(resource.current_revision, 0) + 1;
  if resource.id is null then
    insert into public.factory_connector_resources (
      id, workspace_id, factory_id, installation_id, provider, external_tenant_id,
      resource_kind, external_resource_id, current_revision
    ) values (
      resource_id, p_workspace_id, p_factory_id, p_installation_id, installation.provider, installation.external_tenant_id,
      p_resource_kind, p_external_resource_id, revision
    );
  else
    update public.factory_connector_resources target set current_revision = revision where target.id = resource_id;
  end if;
  insert into public.factory_connector_mapping_revisions (
    workspace_id, factory_id, resource_id, revision, enabled, created_by_member_id
  ) values (p_workspace_id, p_factory_id, resource_id, revision, p_enabled, actor_member_id);

  -- A revision carries only the enabled flag, so the settings saved for this resource still apply
  -- when it is on. While it is off they keep the older revision, which suspends them.
  if p_enabled then
    update internal.linear_connector_outbound_policies policy
    set mapping_revision = publish_connector_resource_mapping.revision
    where policy.resource_id = publish_connector_resource_mapping.resource_id;
    -- As after a save, items labelled before this moment do not start work.
    update internal.github_connector_request_rules rule
    set mapping_revision = publish_connector_resource_mapping.revision, configured_at = clock_timestamp()
    where rule.resource_id = publish_connector_resource_mapping.resource_id;
  end if;
  return next;
exception when unique_violation then
  raise exception 'Connector resource is already claimed.' using errcode = 'PT409';
when check_violation then
  raise exception 'Connector resource is invalid.' using errcode = '22023';
end;
$$;

create or replace function public.read_linear_connector_outbound_config(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_resource_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  configuration jsonb;
begin
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  select jsonb_build_object('revision', coalesce(policy.revision, 0), 'mappingRevision', resource.current_revision,
    'commentsEnabled', coalesce(policy.comments_enabled, false),
    'statusMapping', case when policy.status_team_id is not null
      then jsonb_build_object('teamId', policy.status_team_id, 'fromStateId', policy.status_from_state_id,
        'toStateId', policy.status_to_state_id) end)
  into configuration
  from public.factory_connector_resources resource
  left join internal.linear_connector_outbound_policies policy on policy.resource_id = resource.id
  where (resource.workspace_id, resource.factory_id, resource.id, resource.provider) =
    (p_workspace_id, p_factory_id, p_resource_id, 'linear');
  if not found then raise exception 'Linear connector resource is unavailable.' using errcode = 'P0002'; end if;
  return configuration;
end;
$$;

-- Both tables hold at most two small rows per mapped resource.
update internal.linear_connector_outbound_policies policy set mapping_revision = resource.current_revision
from public.factory_connector_resources resource
join public.factory_connector_mapping_revisions mapping
  on (mapping.workspace_id, mapping.factory_id, mapping.resource_id, mapping.revision) =
    (resource.workspace_id, resource.factory_id, resource.id, resource.current_revision)
where resource.id = policy.resource_id and resource.released_at is null and mapping.enabled
  and policy.mapping_revision <> resource.current_revision;

update internal.github_connector_request_rules rule
set mapping_revision = resource.current_revision, configured_at = clock_timestamp()
from public.factory_connector_resources resource
join public.factory_connector_mapping_revisions mapping
  on (mapping.workspace_id, mapping.factory_id, mapping.resource_id, mapping.revision) =
    (resource.workspace_id, resource.factory_id, resource.id, resource.current_revision)
where resource.id = rule.resource_id and resource.released_at is null and mapping.enabled
  and rule.mapping_revision <> resource.current_revision;
