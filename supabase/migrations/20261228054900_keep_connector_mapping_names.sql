-- Migration: keep_connector_mapping_names
--
-- A mapped Linear team or project, or Slack channel, was stored by its provider
-- ID only. Its name came from a provider lookup that only workspace owners and
-- admins may run, so a factory manager saw "Unnamed Slack channel mapping".
--
-- * `internal.connector_resource_names`: the last name the provider returned for
--   a mapped resource. It is apart from `public.factory_connector_resources`
--   because every factory member can read that table, and a private Slack
--   channel's name is for the factory's managers.
-- * `public.record_connector_resource_name`: saves the name when an owner or
--   admin maps the resource or looks it up.
-- * `public.list_factory_connector_resources`: returns the saved name as the
--   label. A GitHub repository keeps the name from its synced row. The body is
--   otherwise unchanged.
--
-- The database cannot ask a provider, so a mapping saved before this gets its
-- name the next time an owner or admin opens it.

set lock_timeout = '5s';

create table internal.connector_resource_names (
  resource_id uuid primary key references public.factory_connector_resources (id) on delete cascade,
  name text not null check (length(name) between 1 and 256)
);
comment on table internal.connector_resource_names is
  'Last name a provider returned for a mapped connector resource. For display only: the mapping is identified by its external ID.';
alter table internal.connector_resource_names enable row level security;
revoke all on table internal.connector_resource_names from public, anon, authenticated, service_role;

create function public.record_connector_resource_name(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_resource_id uuid, p_name text
) returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);
  if not exists (
    select 1 from public.factory_connector_resources resource
    where (resource.workspace_id, resource.factory_id, resource.id) = (p_workspace_id, p_factory_id, p_resource_id)
      and resource.released_at is null
  ) then
    raise exception 'Connector resource is unavailable.' using errcode = 'P0002';
  end if;
  insert into internal.connector_resource_names as saved (resource_id, name)
  values (p_resource_id, p_name)
  on conflict (resource_id) do update set name = excluded.name
  where saved.name is distinct from excluded.name;
end;
$$;
revoke all on function public.record_connector_resource_name(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.record_connector_resource_name(uuid, uuid, uuid, uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.list_factory_connector_resources(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_member_id uuid;
  workspace_admin boolean;
  can_configure boolean;
begin
  actor_member_id := internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  select member.role in ('owner', 'admin'), member.role in ('owner', 'admin') and factory.status = 'active'
  into strict workspace_admin, can_configure
  from public.workspace_members member join public.factories factory on factory.workspace_id = member.workspace_id
  where (member.workspace_id, member.id, factory.id) = (p_workspace_id, actor_member_id, p_factory_id);

  return (
    with installations as (
      select installation as authority, installation.id, installation.provider, installation.generation,
        installation.external_tenant_id, installation.external_installation_id,
        case when installation.disconnected_at is not null then 'disconnected'
          when internal.connector_installation_is_available(installation) then 'connected'
          else 'credential_unavailable' end as connection_status
      from internal.connector_installations installation
      where installation.workspace_id = p_workspace_id
        and (workspace_admin or exists (
          select 1 from public.factory_connector_resources resource
          where (resource.workspace_id, resource.factory_id, resource.installation_id) =
            (p_workspace_id, p_factory_id, installation.id)
        ))
    ), active_definition as (
      select revision.canonical_digest
      from public.factory_definition_activations activation
      join public.factory_definition_revisions revision
        on (revision.workspace_id, revision.factory_id, revision.id) =
          (activation.workspace_id, activation.factory_id, activation.revision_id)
      where (activation.workspace_id, activation.factory_id) = (p_workspace_id, p_factory_id)
      order by activation.activation_number desc limit 1
    )
    select jsonb_build_object(
      'canConfigure', can_configure,
      'installations', coalesce((
        select jsonb_agg(jsonb_build_object('id', installation.id, 'provider', installation.provider,
          'generation', installation.generation, 'status', installation.connection_status,
          'externalTenantId', installation.external_tenant_id,
          'externalInstallationId', installation.external_installation_id)
          order by installation.provider, installation.id)
        from installations installation
      ), '[]'::jsonb),
      'resources', coalesce((
        select jsonb_agg(jsonb_build_object('id', resource.id, 'installationId', resource.installation_id,
          'provider', resource.provider, 'kind', resource.resource_kind, 'externalId', resource.external_resource_id,
          'label', coalesce(repository.full_name, saved.name),
          'mappingRevision', mapping.revision, 'enabled', mapping.enabled, 'connectionStatus',
          case when installation.connection_status = 'connected'
            and not internal.connector_repository_is_available(installation.authority,
              resource.factory_id, resource.external_resource_id) then 'credential_unavailable'
            else installation.connection_status end,
          'githubRequests', coalesce((
            select jsonb_agg(jsonb_build_object('sourceKind', rule.source_kind, 'revision', rule.revision,
              'enabled', rule.enabled and rule.mapping_revision = resource.current_revision
                and rule.definition_digest = active_definition.canonical_digest
                and exists (
                  select 1 from public.factory_execution_grants execution_grant
                  join public.workspace_members payer
                    on (payer.workspace_id, payer.id) = (execution_grant.workspace_id, execution_grant.budget_payer_member_id)
                  where (execution_grant.workspace_id, execution_grant.factory_id, execution_grant.id, execution_grant.version) =
                    (rule.workspace_id, rule.factory_id, rule.execution_grant_id, rule.execution_grant_version)
                    and execution_grant.revoked_at is null and execution_grant.expires_at > clock_timestamp()
                    and 'sessions:create' = any(execution_grant.command_scopes)
                    and payer.kind = 'human' and payer.is_active
                ), 'labelId', rule.label_id)
              order by rule.source_kind)
            from internal.github_connector_request_rules rule
            left join active_definition on true
            where resource.provider = 'github'
              and (rule.workspace_id, rule.factory_id, rule.resource_id) =
                (resource.workspace_id, resource.factory_id, resource.id)
          ), '[]'::jsonb))
          order by resource.provider, resource.resource_kind, resource.external_resource_id, resource.id)
        from public.factory_connector_resources resource
        join public.factory_connector_mapping_revisions mapping
          on (mapping.workspace_id, mapping.factory_id, mapping.resource_id, mapping.revision) =
            (resource.workspace_id, resource.factory_id, resource.id, resource.current_revision)
        join installations installation on installation.id = resource.installation_id
        left join public.github_repositories repository on resource.provider = 'github'
          and (repository.workspace_id, repository.factory_id, repository.repo_id::text) =
            (resource.workspace_id, resource.factory_id, resource.external_resource_id)
          and repository.github_installation_id = (installation.authority).legacy_credential_id
        left join internal.connector_resource_names saved on saved.resource_id = resource.id
        where (resource.workspace_id, resource.factory_id) = (p_workspace_id, p_factory_id)
          and resource.released_at is null
      ), '[]'::jsonb)
    )
  );
end;
$function$;
