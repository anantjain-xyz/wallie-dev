-- Migration: connector_request_status_and_writer_refusal
--
-- `public.list_factory_connector_resources`: a GitHub request rule pins the
-- mapping, active factory definition and execution grant it was saved with, and
-- `public.ingest_github_connector_work` denies every request once one of them
-- changes. The inventory compared only the mapping, so after a release it still
-- reported the rule as enabled while no labelled item could start a session. It
-- now reports a rule as enabled only while its whole pin is current. The pin
-- itself is unchanged: a manager still confirms a new definition by saving.
--
-- `internal.create_machine_session`: naming a repository other than the grant's
-- writable one raised 42501, which the factory API answers with 401
-- "invalid_token", so a client discarded a working credential. It now raises
-- PT422, like a wrong agent. The check compares two IDs and reads no repository,
-- so the answer is the same whether or not the repository exists.
--
-- The bodies are otherwise unchanged.

set lock_timeout = '5s';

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
          'label', repository.full_name,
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
        where (resource.workspace_id, resource.factory_id) = (p_workspace_id, p_factory_id)
          and resource.released_at is null
      ), '[]'::jsonb)
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION internal.create_machine_session(p_actor internal.session_mutation_actor, p_intent jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  accepted record;
  admitted public.sessions;
  agent_id uuid;
  repository_id uuid;
begin
  if jsonb_typeof(p_intent) is distinct from 'object'
    or p_intent - 'title' - 'prompt' - 'agentId' - 'repositoryId' - 'draftSpecification' - 'workflowSelection' <> '{}'::jsonb
    or jsonb_typeof(p_intent->'title') is distinct from 'string'
    or jsonb_typeof(p_intent->'prompt') is distinct from 'string'
    or jsonb_typeof(p_intent->'agentId') is distinct from 'string'
    or jsonb_typeof(p_intent->'repositoryId') is distinct from 'string'
    or jsonb_typeof(p_intent->'draftSpecification') is distinct from 'boolean'
    or length(btrim(p_intent->>'title', E' \t\r\n')) not between 1 and 200
    or length(btrim(p_intent->>'prompt', E' \t\r\n')) not between 1 and 20000 then
    raise exception 'A title, prompt, named agent and writable repository are required.' using errcode = '22023';
  end if;
  agent_id := (p_intent->>'agentId')::uuid;
  repository_id := (p_intent->>'repositoryId')::uuid;
  if p_actor.service_principal_id is null then
    raise exception 'The requested factory execution grant is unavailable.' using errcode = '42501';
  end if;
  if repository_id is distinct from p_actor.writer_repository_id then
    raise exception 'The requested repository is not the writable repository of the execution grant.' using errcode = 'PT422';
  end if;
  select * into strict accepted from internal.create_attributed_session(
    p_actor.workspace_id, null, p_intent->>'title', p_intent->>'prompt', null, null,
    session_github_repository_id=>repository_id, p_actor=>p_actor, p_expected_agent_id=>agent_id);
  if p_intent ? 'workflowSelection' then
    if (p_intent->>'draftSpecification')::boolean then
      raise exception 'Select a published workflow or draft a specification.' using errcode = '22023';
    end if;
    perform internal.bind_factory_workflow_intake_selection(p_actor.workspace_id, p_actor.factory_id,
      accepted.session_id, p_intent->'workflowSelection');
  elsif (p_intent->>'draftSpecification')::boolean then
    select session.* into strict admitted from public.sessions session where session.id = accepted.session_id;
    perform internal.pin_session_specification_stage(admitted);
  end if;
  return jsonb_build_object('sessionId', accepted.session_id, 'jobId', accepted.job_id, 'runId', accepted.run_id);
end;
$function$;
