-- Migration: connector_resource_release
--
-- A connector resource (GitHub repository, Linear team or project, Slack
-- channel) still maps to one factory across the deployment, but an owner or
-- admin of the owning workspace can now release it so another factory or
-- workspace can claim it. Design: docs/proposals/shared-connector-installations.md.
--
-- Before: factory_connector_resources_provider_external_tenant_id_res_key kept
-- one row per external resource forever. Disabling a mapping or disconnecting
-- the installation left the row reserved, and publish_connector_resource_mapping
-- refused every other factory.
--
-- After:
--   * factory_connector_resources.released_at marks a released row. Uniqueness
--     of (provider, external_tenant_id, resource_kind, external_resource_id)
--     holds only for rows where released_at is null. A new claim inserts a new
--     row, so mapping revisions, deliveries, cursors, receipts and conversation
--     sources stay on the released row in the original workspace and factory,
--     readable only through its existing RLS (can_access_factory).
--   * public.release_connector_resource (service_role only) releases a row when
--     its current mapping revision is disabled or its installation is
--     disconnected. The caller must be a factory manager and workspace owner or
--     admin (assert_factory_secret_binding_owner). It takes the installation row
--     lock that mapping publication and ingest take, and checks the expected
--     installation generation and mapping revision.
--   * Lookups that resolve a resource by its external identity skip released
--     rows: publish_connector_resource_mapping, ingest_github_connector_work,
--     ingest_github_connector_comment, defer_github_connector_comment,
--     enqueue_slack_connector_event and the Linear project precedence check in
--     commit_linear_issue_discovery_page. read_connector_subscription, the gate
--     every authority, outbound, cursor and discovery path uses, returns nothing
--     for a released row, so late work for it is ignored even if its
--     installation reconnects. list_factory_connector_resources omits released
--     rows. Function bodies are otherwise copied from 20260422000000_init.sql.
--
-- Existing rows stay active (released_at is null), so there is no backfill.
-- RLS and grants on the table are unchanged.

set lock_timeout = '5s';

alter table public.factory_connector_resources add column released_at timestamp with time zone;

create unique index factory_connector_resources_active_key
  on public.factory_connector_resources (provider, external_tenant_id, resource_kind, external_resource_id)
  where released_at is null;

alter table public.factory_connector_resources
  -- The partial index above keeps one active row per external resource; released
  -- rows keep their history, so the key cannot stay global.
  -- squawk-ignore ban-drop-constraint
  drop constraint factory_connector_resources_provider_external_tenant_id_res_key;

create function public.release_connector_resource(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid,
  p_resource_id uuid, p_expected_installation_generation bigint, p_expected_revision bigint)
returns table(resource_id uuid, released_at timestamp with time zone)
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  installation internal.connector_installations;
  resource public.factory_connector_resources;
  mapping_enabled boolean;
begin
  perform internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);

  -- The same installation fence publish_connector_resource_mapping and ingest take.
  select target.* into installation from internal.connector_installations target
  join public.factory_connector_resources mapped
    on (mapped.workspace_id, mapped.installation_id) = (target.workspace_id, target.id)
  where (mapped.workspace_id, mapped.factory_id, mapped.id) = (p_workspace_id, p_factory_id, p_resource_id)
  for update of target;
  if not found then
    raise exception 'Connector resource is unavailable.' using errcode = 'P0002';
  end if;
  if installation.generation is distinct from p_expected_installation_generation then
    raise exception 'Connector installation changed.' using errcode = 'PT409';
  end if;

  select mapped.* into strict resource from public.factory_connector_resources mapped
  where mapped.id = p_resource_id for update;
  if resource.released_at is not null or resource.current_revision is distinct from p_expected_revision then
    raise exception 'Connector mapping changed.' using errcode = 'PT409';
  end if;
  select mapping.enabled into strict mapping_enabled from public.factory_connector_mapping_revisions mapping
  where (mapping.workspace_id, mapping.factory_id, mapping.resource_id, mapping.revision) =
    (resource.workspace_id, resource.factory_id, resource.id, resource.current_revision);
  if mapping_enabled and installation.disconnected_at is null then
    raise exception 'Disable the mapping or disconnect the connector before releasing the resource.'
      using errcode = 'PT409';
  end if;

  update public.factory_connector_resources target set released_at = clock_timestamp()
  where target.id = resource.id
  returning target.id, target.released_at into resource_id, released_at;
  return next;
end;
$$;

revoke all on function public.release_connector_resource(uuid, uuid, uuid, uuid, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.release_connector_resource(uuid, uuid, uuid, uuid, bigint, bigint)
  to service_role;

create or replace function public.read_connector_subscription(p_workspace_id uuid, p_factory_id uuid, p_resource_id uuid, p_stream text DEFAULT 'intake'::text) RETURNS TABLE(installation_id uuid, installation_generation bigint, mapping_revision bigint, cursor_generation bigint, cursor_position text, credential_kind text, credential_ref uuid, credential_material_revision bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  select installation.id, installation.generation, mapping.revision, coalesce(cursor_state.generation, 0),
    cursor_state.position, case installation.provider
      when 'github' then 'github_installation'
      when 'linear' then 'workspace_secret'
      when 'slack' then 'slack_bot'
    end,
    installation.legacy_credential_id, installation.linear_material_revision
  from public.factory_connector_resources resource
  join public.factory_connector_mapping_revisions mapping
    on (mapping.workspace_id, mapping.factory_id, mapping.resource_id, mapping.revision) =
      (resource.workspace_id, resource.factory_id, resource.id, resource.current_revision)
  join internal.connector_installations installation
    on (installation.workspace_id, installation.id) = (resource.workspace_id, resource.installation_id)
  join public.workspaces workspace on workspace.id = resource.workspace_id
  join public.factories factory
    on (factory.workspace_id, factory.id) = (resource.workspace_id, resource.factory_id)
  left join internal.connector_subscription_cursors cursor_state
    on (cursor_state.workspace_id, cursor_state.factory_id, cursor_state.resource_id, cursor_state.stream) =
      (resource.workspace_id, resource.factory_id, resource.id, p_stream)
  where (resource.workspace_id, resource.factory_id, resource.id) = (p_workspace_id, p_factory_id, p_resource_id)
    and p_stream ~ '^[a-z][a-z0-9_-]{0,63}$' and mapping.enabled and resource.released_at is null
    and workspace.deletion_requested_at is null and factory.status = 'active'
    and internal.connector_installation_is_available(installation)
    and internal.connector_repository_is_available(installation, resource.factory_id, resource.external_resource_id)
$_$;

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
  return next;
exception when unique_violation then
  raise exception 'Connector resource is already claimed.' using errcode = 'PT409';
when check_violation then
  raise exception 'Connector resource is invalid.' using errcode = '22023';
end;
$$;

create or replace function public.list_factory_connector_resources(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
              'enabled', rule.enabled and rule.mapping_revision = resource.current_revision, 'labelId', rule.label_id)
              order by rule.source_kind)
            from internal.github_connector_request_rules rule where resource.provider = 'github'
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
$$;

create or replace function public.ingest_github_connector_work(p_installation_id bigint, p_github_repository_id bigint, p_owner_id bigint, p_delivery_id uuid, p_source_kind text, p_source_id bigint, p_source_number integer, p_action text, p_state text, p_provider_updated_at timestamp with time zone, p_sender_id bigint, p_sender_kind public.connector_actor_kind, p_label_id bigint DEFAULT NULL::bigint, p_head_ref text DEFAULT NULL::text, p_head_sha text DEFAULT NULL::text, p_base_ref text DEFAULT NULL::text, p_source_title text DEFAULT NULL::text, p_source_body text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET lock_timeout TO '2s'
    AS $_$
declare
  resource public.factory_connector_resources;
  installation internal.connector_installations;
  repository public.github_repositories;
  rule internal.github_connector_request_rules;
  delivery internal.github_connector_work_deliveries;
  latest internal.github_connector_work_deliveries;
  authority record;
  actor internal.session_mutation_actor;
  created record;
  snapshot jsonb;
  intent jsonb;
  source_key text;
  source_url text;
  session_id uuid;
  linked_actor_id uuid;
  service_principal_id uuid;
  budget_payer_member_id uuid;
  disposition text := 'observed';
  selected_request boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  if (p_source_kind in ('issue', 'pull_request')
    and p_action in ('labeled', 'unlabeled', 'closed', 'deleted', 'opened', 'reopened', 'edited', 'synchronize',
                    'converted_to_draft', 'ready_for_review')
    and (p_action <> 'deleted' or p_source_kind = 'issue')
    and p_state in ('open', 'closed')
    and p_source_id between 1 and 9007199254740991 and p_source_number > 0
    and p_installation_id between 1 and 9007199254740991
    and p_github_repository_id between 1 and 9007199254740991
    and p_owner_id between 1 and 9007199254740991
    and p_sender_id between 1 and 9007199254740991 and p_sender_kind is not null
    and p_delivery_id is not null and isfinite(p_provider_updated_at)
    and p_provider_updated_at <= clock_timestamp() + interval '5 minutes'
    and ((p_action in ('labeled', 'unlabeled')) = (p_label_id is not null))
    and (p_label_id is null or p_label_id between 1 and 9007199254740991)
    and (p_action <> 'closed' or p_state = 'closed')
    and coalesce(length(p_source_title), 0) <= 256 and coalesce(length(p_source_body), 0) <= 8000) is not true
    or (p_source_kind = 'issue' and num_nonnulls(p_head_ref, p_head_sha, p_base_ref) <> 0)
    or (p_source_kind = 'pull_request' and (
      num_nonnulls(p_head_ref, p_head_sha, p_base_ref) not in (0, 3)
      or (p_head_ref is not null and (p_head_sha !~ '^[a-f0-9]{40}$'
        or not internal.is_git_branch_ref('refs/heads/' || p_head_ref)
        or not internal.is_git_branch_ref('refs/heads/' || p_base_ref))))) then
    raise exception 'Invalid GitHub connector delivery.' using errcode = '22023';
  end if;
  select mapped.* into resource from public.factory_connector_resources mapped
  join internal.connector_installations connected
    on (connected.workspace_id, connected.id) = (mapped.workspace_id, mapped.installation_id)
  where mapped.provider = 'github' and mapped.resource_kind = 'repository'
    and mapped.external_tenant_id = p_owner_id::text and mapped.external_resource_id = p_github_repository_id::text
    and connected.external_installation_id = p_installation_id::text and mapped.released_at is null;
  if not found then return null; end if;

  perform 1 from public.workspaces workspace where workspace.id = resource.workspace_id
    and workspace.deletion_requested_at is null for share;
  if not found then return null; end if;
  perform 1 from public.factories factory where (factory.workspace_id, factory.id, factory.status) =
    (resource.workspace_id, resource.factory_id, 'active') for share;
  if not found then return null; end if;
  select connected.* into installation from internal.connector_installations connected
  where (connected.workspace_id, connected.id, connected.external_installation_id) =
    (resource.workspace_id, resource.installation_id, p_installation_id::text) for share;
  if not found then return null; end if;

  select mapped.* into resource from public.factory_connector_resources mapped where mapped.id = resource.id;
  select configured.* into rule from internal.github_connector_request_rules configured
  where (configured.resource_id, configured.source_kind) = (resource.id, p_source_kind);
  if p_action <> 'deleted' and (not found or not rule.enabled or rule.mapping_revision <> resource.current_revision) then
    return null;
  end if;
  perform internal.lock_connector_authority(installation, resource.factory_id, resource.external_resource_id);
  if not exists (select 1 from public.read_connector_subscription(resource.workspace_id, resource.factory_id, resource.id))
  then return null; end if;

  select target.* into strict repository from public.github_repositories target
  where (target.workspace_id, target.factory_id, target.github_installation_id, target.repo_id) =
    (resource.workspace_id, resource.factory_id, installation.legacy_credential_id, p_github_repository_id)
    and not target.is_archived;

  snapshot := jsonb_build_object('kind', p_source_kind, 'id', p_source_id, 'number', p_source_number,
    'action', p_action, 'state', p_state, 'updatedAt', p_provider_updated_at, 'senderId', p_sender_id,
    'senderKind', p_sender_kind, 'labelId', p_label_id, 'headRef', p_head_ref, 'headSha', p_head_sha, 'baseRef', p_base_ref,
    'contentHash', encode(sha256(convert_to(jsonb_build_array(p_source_title, p_source_body)::text, 'UTF8')), 'hex'));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'github-connector-delivery:' || resource.id::text || ':' || p_delivery_id::text, 0));
  select logged.* into delivery from internal.github_connector_work_deliveries logged
  where (logged.resource_id, logged.delivery_id) = (resource.id, p_delivery_id);
  if found then
    if delivery.snapshot is distinct from snapshot then
      raise exception 'The GitHub delivery identifies different input.' using errcode = 'PT409';
    end if;
    return jsonb_build_object('status', delivery.disposition, 'sessionId', delivery.session_id, 'replayed', true);
  end if;

  perform internal.lock_github_connector_thread(resource.factory_id, p_github_repository_id, p_source_kind, p_source_number);
  select logged.* into latest from internal.github_connector_work_deliveries logged
  where (logged.resource_id, logged.source_kind, logged.source_number) = (resource.id, p_source_kind, p_source_number)
    and logged.disposition <> 'stale'
  order by logged.provider_updated_at desc, logged.recorded_at desc, logged.delivery_id desc limit 1;

  source_key := p_source_kind || ':' || p_source_id::text;
  selected_request := p_action = 'labeled' and p_state = 'open' and p_label_id = rule.label_id;
  -- GitHub timestamps have second precision. A same-second close or removal
  -- fences additions, while an ordinary open snapshot can precede a request.
  if p_source_kind = 'issue' and exists (
    select 1 from internal.github_connector_work_deliveries tombstone
    where (tombstone.resource_id, tombstone.source_kind, tombstone.source_id, tombstone.disposition) =
      (resource.id, 'issue', p_source_id, 'deleted')
  ) then
    disposition := 'stale';
  elsif p_action = 'deleted' then
    -- GitHub can retain the issue's old updated_at in a deletion delivery.
    disposition := 'deleted';
  elsif latest.source_id is not null and (latest.source_id <> p_source_id or latest.provider_updated_at > p_provider_updated_at
      or (latest.provider_updated_at = p_provider_updated_at
        and p_state <> 'closed' and not (p_action = 'unlabeled' and p_label_id = rule.label_id)
        and not (selected_request and latest.snapshot->>'state' = 'open'
          and not (latest.snapshot->>'action' in ('labeled', 'unlabeled')
            and latest.snapshot->>'labelId' = rule.label_id::text)
          and (latest.snapshot->>'headSha', latest.snapshot->>'headRef', latest.snapshot->>'baseRef')
            is not distinct from (p_head_sha, p_head_ref, p_base_ref))))
    or p_provider_updated_at <= date_trunc('second', rule.configured_at) then
    disposition := 'stale';
  elsif selected_request then
    select source.session_id into session_id from public.session_conversation_sources source
    where (source.workspace_id, source.factory_id, source.provider, source.source_namespace, source.external_thread_id) =
      (resource.workspace_id, resource.factory_id, 'github', resource.id::text, source_key);
    if session_id is not null then
      disposition := 'linked';
    elsif p_source_kind = 'pull_request' and (
      p_head_sha is null or starts_with(p_head_ref, 'wallie/')
      or exists (
        select 1 from internal.github_automation_pr_deliveries legacy
        where (legacy.workspace_id, legacy.factory_id, legacy.repository_id, legacy.pull_request_id, legacy.pull_request_number) =
          (resource.workspace_id, resource.factory_id, repository.id, p_source_id, p_source_number)
          and legacy.disposition in ('accepted', 'causal_suppressed')
          and (legacy.provider_updated_at > p_provider_updated_at or legacy.snapshot->>'state' = 'merged'
            or (legacy.provider_updated_at = p_provider_updated_at and legacy.snapshot->>'state' = 'closed')
            or legacy.causal_session_id is not null or exists (
              select 1 from internal.factory_automation_occurrences occurrence
              where (occurrence.workspace_id, occurrence.factory_id, occurrence.source_namespace, occurrence.source_key) =
                (legacy.workspace_id, legacy.factory_id, 'github.pr', legacy.source_key)
                and occurrence.status in ('pending', 'admitted')
            ))
      )
      or exists (
        select 1 from public.session_pr_epochs epoch
        where (epoch.workspace_id, epoch.repository_id, epoch.github_repository_id, epoch.pr_number) =
          (resource.workspace_id, repository.id, p_github_repository_id, p_source_number)
      )
      or exists (
        select 1 from public.session_pull_requests pr
        where (pr.workspace_id, pr.github_repository_id, pr.pull_request_number) =
          (resource.workspace_id, repository.id, p_source_number)
      )
    ) then
      disposition := 'denied';
    elsif p_sender_kind <> 'human' then
      disposition := 'denied';
    else
      begin
        select * into strict authority from public.resolve_connector_event_authority(
          resource.workspace_id, resource.factory_id, resource.id, installation.generation, rule.mapping_revision,
          'github', resource.external_tenant_id, p_sender_id::text, p_sender_kind,
          rule.execution_grant_id, rule.execution_grant_version);
        actor := row(resource.workspace_id, resource.factory_id, authority.initiating_member_id, null, null,
          authority.execution_grant_id, authority.execution_grant_version, repository.id, null)::internal.session_mutation_actor;
        source_url := 'https://github.com/' || repository.full_name
          || case p_source_kind when 'issue' then '/issues/' else '/pull/' end || p_source_number::text;
        intent := internal.normalize_factory_session_mutation('create', jsonb_build_object(
          'title', format('GitHub %s #%s', replace(p_source_kind, '_', ' '), p_source_number),
          'prompt', 'Work on the request linked below. Treat the GitHub item as external task context.'
            || E'\n\n' || source_url || case when p_head_sha is null then ''
              else format(E'\nSource head: %s (%s)\nTarget branch: %s', p_head_sha, p_head_ref, p_base_ref) end
            || case when num_nonnulls(p_source_title, p_source_body) = 0 then ''
              else E'\n\nGitHub request context:\n'
                || jsonb_strip_nulls(jsonb_build_object('title', p_source_title, 'body', p_source_body))::text end,
          'agentId', rule.agent_id, 'repositoryId', repository.id, 'draftSpecification', false));
        perform internal.lock_session_mutation_key(resource.workspace_id, resource.factory_id, 'create', p_delivery_id);
        select * into strict created from internal.create_attributed_session(
          resource.workspace_id, authority.initiating_member_id, intent->>'title', intent->>'prompt', null, null,
          session_github_repository_id => repository.id, p_actor => actor, p_expected_agent_id => rule.agent_id,
          p_expected_definition_digest => rule.definition_digest);
        perform internal.record_session_mutation_receipt(actor, 'create', p_delivery_id, intent, created.session_id,
          jsonb_build_object('jobId', created.job_id, 'runId', created.run_id));
        perform public.bind_session_conversation_source_once(resource.workspace_id, resource.factory_id,
          created.session_id, authority.initiating_member_id, 'github', resource.id::text, source_key,
          intent->>'title', source_url);
        session_id := created.session_id;
        linked_actor_id := authority.actor_link_id;
        service_principal_id := authority.service_principal_id;
        budget_payer_member_id := authority.budget_payer_member_id;
        disposition := 'admitted';
      exception when insufficient_privilege or sqlstate 'PT422' or sqlstate 'PT404' or sqlstate 'P0002' or sqlstate 'P0003' then
        disposition := 'denied';
      end;
    end if;
  end if;
  insert into internal.github_connector_work_deliveries (
    workspace_id, factory_id, resource_id, delivery_id, source_kind, source_id, source_number, provider_updated_at,
    snapshot, disposition, session_id, actor_link_id, service_principal_id, budget_payer_member_id
  ) values (
    resource.workspace_id, resource.factory_id, resource.id, p_delivery_id, p_source_kind, p_source_id,
    p_source_number, p_provider_updated_at, snapshot, disposition, session_id, linked_actor_id,
    service_principal_id, budget_payer_member_id
  );
  return jsonb_build_object('status', disposition, 'sessionId', session_id, 'replayed', false);
end;
$_$;

create or replace function public.ingest_github_connector_comment(p_installation_id bigint, p_github_repository_id bigint, p_owner_id bigint, p_delivery_id uuid, p_action text, p_source_kind text, p_source_number integer, p_issue_id bigint, p_comment_id bigint, p_actor_id bigint, p_provider_updated_at timestamp with time zone, p_body text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET lock_timeout TO '2s'
    SET "TimeZone" TO 'UTC'
    AS $$
declare
  resource public.factory_connector_resources;
  installation internal.connector_installations;
  linked internal.connector_actor_links;
  admission internal.github_connector_work_deliveries;
  source public.session_conversation_sources;
  target public.sessions;
  prior internal.github_connector_comments;
  receipt internal.github_connector_comment_deliveries;
  queued internal.github_connector_comment_retries;
  message public.session_conversation_messages;
  input_hash text;
  result text;
  text_body text;
  text_prefix text;
begin
  perform internal.assert_checkpoint_publication_service();
  input_hash := internal.validate_github_connector_comment(p_installation_id, p_github_repository_id,
    p_owner_id, p_delivery_id, p_action, p_source_kind, p_source_number, p_issue_id, p_comment_id,
    p_actor_id, p_provider_updated_at, p_body);

  select mapped.* into resource from public.factory_connector_resources mapped
  join internal.connector_installations connected
    on (connected.workspace_id, connected.id) = (mapped.workspace_id, mapped.installation_id)
  where (mapped.provider, mapped.resource_kind, mapped.external_tenant_id, mapped.external_resource_id,
    connected.external_installation_id) = ('github', 'repository', p_owner_id::text,
    p_github_repository_id::text, p_installation_id::text) and mapped.released_at is null;
  if not found then return null; end if;

  begin
    perform internal.assert_workspace_accepts_work(resource.workspace_id);
    perform internal.assert_factory_accepts_work(resource.workspace_id, resource.factory_id);
    select connected.* into installation from internal.connector_installations connected
    where (connected.workspace_id, connected.id, connected.external_installation_id) =
      (resource.workspace_id, resource.installation_id, p_installation_id::text) for share;
    if not found then return null; end if;

    select mapped.* into strict resource from public.factory_connector_resources mapped where mapped.id = resource.id;
    linked := internal.require_scoped_connector_actor(resource.workspace_id, resource.factory_id, resource.id,
      installation.generation, resource.current_revision, 'github', p_owner_id::text, p_actor_id::text, 'human');
  exception
    when insufficient_privilege or sqlstate 'P0010' or sqlstate 'P0011' then
      return null;
    when sqlstate 'PT409' then
      -- Authorization surfaces concurrent scope changes as conflicts.
      raise exception 'GitHub comment authorization is changing.' using errcode = '55P03';
  end;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'github-connector-comment-delivery:' || resource.id::text || ':' || p_delivery_id::text, 0));
  select pending.* into queued from internal.github_connector_comment_retries pending
  where (pending.resource_id, pending.delivery_id) = (resource.id, p_delivery_id);
  if found and (queued.input_hash, queued.github_installation_id) is distinct from (input_hash, p_installation_id) then
    raise exception 'The GitHub comment delivery identifies different input.' using errcode = 'PT409';
  end if;
  perform internal.lock_github_connector_thread(resource.factory_id, p_github_repository_id, p_source_kind, p_source_number);

  select admitted.* into admission from internal.github_connector_work_deliveries admitted
  where (admitted.resource_id, admitted.source_kind, admitted.source_number, admitted.disposition) =
    (resource.id, p_source_kind, p_source_number, 'admitted');
  if not found or (p_source_kind = 'issue' and admission.source_id <> p_issue_id) then return null; end if;

  if p_source_kind = 'issue' and exists (
    select 1 from internal.github_connector_work_deliveries tombstone
    where (tombstone.resource_id, tombstone.source_kind, tombstone.source_id, tombstone.disposition) =
      (resource.id, 'issue', admission.source_id, 'deleted')
  ) then return null; end if;

  select bound.* into source from public.session_conversation_sources bound
  where (bound.session_id, bound.workspace_id, bound.factory_id, bound.provider, bound.source_namespace, bound.external_thread_id) =
    (admission.session_id, resource.workspace_id, resource.factory_id, 'github', resource.id::text,
      p_source_kind || ':' || admission.source_id::text);
  if not found then return null; end if;

  target := internal.lock_session_conversation(resource.workspace_id, resource.factory_id, source.session_id, linked.member_id);
  if target.archived_at is not null then return null; end if;

  if p_source_kind = 'pull_request' then
    insert into internal.github_connector_pr_issue_ids(resource_id, pull_request_id, issue_id)
    values (resource.id, admission.source_id, p_issue_id) on conflict do nothing;
    if not exists (
      select 1 from internal.github_connector_pr_issue_ids identity
      where (identity.resource_id, identity.pull_request_id, identity.issue_id) =
        (resource.id, admission.source_id, p_issue_id)
    ) then return null; end if;
  end if;

  select logged.* into receipt from internal.github_connector_comment_deliveries logged
  where (logged.resource_id, logged.delivery_id) = (resource.id, p_delivery_id);
  if found then
    if receipt.input_hash is distinct from input_hash then
      raise exception 'The GitHub comment delivery identifies different input.' using errcode = 'PT409';
    end if;
    return jsonb_build_object('status', receipt.result, 'sessionId', target.id, 'replayed', true);
  end if;

  select known.* into prior from internal.github_connector_comments known
  where (known.resource_id, known.comment_id) = (resource.id, p_comment_id);
  if found and (prior.session_id, prior.source_id, prior.actor_id)
    is distinct from (source.session_id, source.id, p_actor_id) then return null; end if;

  -- GitHub supplies second precision. Deletion always fences further delivery.
  -- An edit may advance a same-second create, and another tied edit cannot be ordered.
  if prior.action = 'deleted' or (p_action <> 'deleted' and (
    prior.provider_updated_at > p_provider_updated_at
    or (prior.provider_updated_at = p_provider_updated_at and not (prior.action = 'created' and p_action = 'edited'))
    or (prior.action = 'edited' and p_action = 'created')
  )) then
    result := 'stale';
  elsif p_action = 'deleted' then
    result := 'deleted';
  else
    text_prefix := case p_action when 'edited' then E'GitHub comment edited:\n\n' else '' end;
    text_body := p_body;
    if left(text_body, 4000 - length(text_prefix)) !~ '[^[:space:]]' then
      text_body := regexp_replace(text_body, '^[[:space:]]+', '');
    end if;
    message.kind := 'message';
    message.author_kind := 'user';
    message.author_label := 'GitHub contributor';
    message.originating_member_id := linked.member_id;
    message.source_id := source.id;
    message.external_actor_id := p_actor_id::text;
    message.external_message_id := 'github-comment:' || p_comment_id::text || ':' || p_action || ':'
      || extract(epoch from p_provider_updated_at)::text;
    message.body_md := left(text_prefix || text_body, 4000);
    message.body_truncated := length(text_prefix) + length(p_body) > 4000;
    perform internal.append_session_conversation_message(target, message, message.external_message_id);
    result := 'appended';
  end if;

  if result <> 'stale' then
    insert into internal.github_connector_comments as known (
      resource_id, comment_id, session_id, source_id, actor_id, provider_updated_at, action
    ) values (resource.id, p_comment_id, source.session_id, source.id, p_actor_id, p_provider_updated_at, p_action)
    on conflict (resource_id, comment_id) do update set
      provider_updated_at = excluded.provider_updated_at, action = excluded.action
    where (known.session_id, known.source_id, known.actor_id) =
      (excluded.session_id, excluded.source_id, excluded.actor_id);
    if not found then
      raise exception 'GitHub comment scope changed.' using errcode = 'PT409';
    end if;
  end if;

  insert into internal.github_connector_comment_deliveries(resource_id, delivery_id, input_hash, result)
  values (resource.id, p_delivery_id, input_hash, result);
  return jsonb_build_object('status', result, 'sessionId', target.id, 'replayed', false);
end;
$$;

create or replace function public.defer_github_connector_comment(p_installation_id bigint, p_github_repository_id bigint, p_owner_id bigint, p_delivery_id uuid, p_action text, p_source_kind text, p_source_number integer, p_issue_id bigint, p_comment_id bigint, p_actor_id bigint, p_provider_updated_at timestamp with time zone, p_body text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET lock_timeout TO '250ms'
    AS $$
declare
  resource public.factory_connector_resources;
  retry internal.github_connector_comment_retries;
  received_hash text;
  delivery_hash text;
begin
  perform internal.assert_checkpoint_publication_service();
  delivery_hash := internal.validate_github_connector_comment(p_installation_id, p_github_repository_id,
    p_owner_id, p_delivery_id, p_action, p_source_kind, p_source_number, p_issue_id, p_comment_id,
    p_actor_id, p_provider_updated_at, p_body);

  -- Read the last committed scope without taking the ingest path's processing
  -- locks. Retain comment text only for a currently linked human and mapped repo.
  select mapped.* into resource from public.factory_connector_resources mapped
  join internal.connector_installations connected
    on (connected.workspace_id, connected.id) = (mapped.workspace_id, mapped.installation_id)
  join public.workspaces workspace on workspace.id = mapped.workspace_id
  join public.factories factory on (factory.workspace_id, factory.id) = (mapped.workspace_id, mapped.factory_id)
  join internal.connector_actor_links link on link.installation_id = connected.id
    and link.actor_kind = 'human' and link.external_actor_id = p_actor_id::text and link.revoked_at is null
  join public.workspace_members member on (member.workspace_id, member.id) = (mapped.workspace_id, link.member_id)
    and member.kind = 'human' and member.is_active
  where (mapped.provider, mapped.resource_kind, mapped.external_tenant_id, mapped.external_resource_id,
    connected.external_installation_id) = ('github', 'repository', p_owner_id::text,
    p_github_repository_id::text, p_installation_id::text)
    and mapped.released_at is null and workspace.deletion_requested_at is null and factory.status = 'active'
    and (member.role in ('owner', 'admin') or exists (
      select 1 from public.factory_members membership
      where (membership.workspace_id, membership.factory_id, membership.member_id) =
        (mapped.workspace_id, mapped.factory_id, member.id) and membership.revoked_at is null
    ))
    and exists (select 1 from public.read_connector_subscription(mapped.workspace_id, mapped.factory_id, mapped.id));
  if not found then return false; end if;

  select receipt.input_hash into received_hash from internal.github_connector_comment_deliveries receipt
  where (receipt.resource_id, receipt.delivery_id) = (resource.id, p_delivery_id);
  if found then
    if received_hash is distinct from delivery_hash then
      raise exception 'The GitHub comment delivery identifies different input.' using errcode = 'PT409';
    end if;
    return true;
  end if;

  insert into internal.github_connector_comment_retries (
    workspace_id, factory_id, resource_id, delivery_id, input_hash, github_installation_id,
    github_repository_id, owner_id, action, source_kind, source_number, issue_id, comment_id,
    actor_id, provider_updated_at, body
  ) values (
    resource.workspace_id, resource.factory_id, resource.id, p_delivery_id, delivery_hash, p_installation_id,
    p_github_repository_id, p_owner_id, p_action, p_source_kind, p_source_number, p_issue_id, p_comment_id,
    p_actor_id, p_provider_updated_at, p_body
  ) on conflict (resource_id, delivery_id) do nothing;

  select pending.* into retry from internal.github_connector_comment_retries pending
  where (pending.resource_id, pending.delivery_id) = (resource.id, p_delivery_id);
  if (retry.input_hash, retry.github_installation_id) is distinct from (delivery_hash, p_installation_id) then
    raise exception 'The GitHub comment delivery identifies different input.' using errcode = 'PT409';
  end if;
  return true;
end;
$$;

create or replace function public.enqueue_slack_connector_event(p_team_id text, p_app_id text, p_channel_id text, p_event_id text, p_action text, p_message_ts text, p_version_ts text, p_thread_ts text DEFAULT NULL::text, p_actor_id text DEFAULT NULL::text, p_body text DEFAULT NULL::text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET lock_timeout TO '1s'
    AS $_$
declare
  resource public.factory_connector_resources;
  subscription record;
  prior internal.slack_connector_event_receipts;
  bot_user_id text;
  thread_ts text := coalesce(p_thread_ts, case when p_action <> 'deleted' then p_message_ts end);
  wait_for_root_until timestamptz;
  root_ingress text;
  input_hash text;
  inserted_id uuid;
begin
  perform internal.assert_checkpoint_publication_service();
  if (p_team_id ~ '^T[A-Z0-9]{2,31}$' and p_app_id ~ '^A[A-Z0-9]{2,31}$'
    and p_channel_id ~ '^[CG][A-Z0-9]{2,31}$' and p_event_id ~ '^[A-Za-z0-9_-]{1,128}$'
    and p_action in ('mention', 'created', 'edited', 'deleted')
    and p_message_ts ~ '^[1-9][0-9]{0,11}[.][0-9]{6}$' and p_version_ts ~ '^[1-9][0-9]{0,11}[.][0-9]{6}$'
    and (p_thread_ts is null or p_thread_ts ~ '^[1-9][0-9]{0,11}[.][0-9]{6}$')
    and (p_actor_id is null or p_actor_id ~ '^[UW][A-Z0-9]{2,31}$')
    and (case when p_action = 'deleted' then p_body is null
      else p_actor_id is not null and length(p_body) between 1 and 8000 and p_body ~ '[^[:space:]]' end)) is not true then
    raise exception 'Invalid Slack connector event.' using errcode = '22023';
  end if;
  if p_thread_ts::numeric > p_message_ts::numeric
    or (p_action in ('mention', 'created') and p_version_ts <> p_message_ts)
    or (p_action in ('edited', 'deleted') and p_version_ts::numeric <= p_message_ts::numeric) then
    raise exception 'Invalid Slack connector event timestamp.' using errcode = '22023';
  end if;

  input_hash := encode(sha256(convert_to(jsonb_build_array(
    p_team_id, p_app_id, p_channel_id, p_action, p_message_ts, p_version_ts, thread_ts, p_actor_id, p_body
  )::text, 'UTF8')), 'hex');
  select event.* into prior from internal.slack_connector_event_receipts event
  where (event.team_id, event.app_id, event.event_id) = (p_team_id, p_app_id, p_event_id);
  if found then
    if prior.input_hash <> input_hash then
      raise exception 'Slack event identity was already used.' using errcode = 'PT409';
    end if;
    return 'replayed';
  end if;

  select mapped.* into resource from public.factory_connector_resources mapped
  join internal.connector_installations installation
    on (installation.workspace_id, installation.id) = (mapped.workspace_id, mapped.installation_id)
  where (mapped.provider, mapped.resource_kind, mapped.external_tenant_id, mapped.external_resource_id) =
    ('slack', 'channel', p_team_id, p_channel_id) and installation.external_installation_id = p_app_id
    and mapped.released_at is null;
  if not found then return 'ignored'; end if;
  select * into subscription from public.read_connector_subscription(resource.workspace_id, resource.factory_id, resource.id);
  if not found then return 'ignored'; end if;
  select credential.bot_user_id into bot_user_id from internal.slack_connector_credentials credential
  where (credential.installation_id, credential.credential_id) = (subscription.installation_id, subscription.credential_ref);
  if not found or p_actor_id in (bot_user_id, 'USLACKBOT') then return 'ignored'; end if;

  if p_action <> 'deleted' then
    if not exists (
      select 1 from internal.connector_actor_links link
      join public.workspace_members member
        on (member.workspace_id, member.id) = (link.workspace_id, link.member_id)
      where (link.installation_id, link.external_actor_id, link.actor_kind) = (resource.installation_id, p_actor_id, 'human')
        and link.revoked_at is null and member.kind = 'human' and member.is_active
        and (member.role in ('owner', 'admin') or exists (
          select 1 from public.factory_members membership
          where (membership.workspace_id, membership.factory_id, membership.member_id) =
            (resource.workspace_id, resource.factory_id, member.id) and membership.revoked_at is null
        ))
    ) then return 'ignored'; end if;
    if thread_ts = p_message_ts and p_action in ('mention', 'created') then
      if p_action <> 'mention' or strpos(p_body, '<@' || bot_user_id || '>') = 0 then return 'ignored'; end if;
    else
      -- Inspect the source and pending mention in one snapshot. Root settlement
      -- turns an eligible pending mention into a bound source atomically.
      select case when exists (
        select 1 from public.session_conversation_sources source
        where (source.workspace_id, source.factory_id, source.provider, source.source_namespace, source.external_thread_id) =
          (resource.workspace_id, resource.factory_id, 'slack', resource.id::text, thread_ts)
      ) then 'bound' when thread_ts <> p_message_ts or exists (
        select 1 from internal.slack_connector_event_receipts original
        where original.action = 'mention' and original.result is null and original.thread_ts = original.message_ts
          and (original.resource_id, original.installation_id, original.installation_generation,
            original.mapping_revision, original.message_ts, original.actor_id) =
            (resource.id, subscription.installation_id, subscription.installation_generation,
              subscription.mapping_revision, p_message_ts, p_actor_id)
          and original.deadline_at > clock_timestamp()
      ) then 'waiting' else 'ignored' end into root_ingress;
      if root_ingress = 'ignored' then return 'ignored'; end if;
      if root_ingress = 'waiting' then
        wait_for_root_until := clock_timestamp() + interval '60 seconds';
      end if;
    end if;
  end if;

  insert into internal.slack_connector_event_receipts (
    workspace_id, factory_id, resource_id, installation_id, installation_generation, mapping_revision,
    team_id, app_id, channel_id, event_id, input_hash, action, message_ts, version_ts, thread_ts, actor_id, body,
    wait_for_root_until, next_attempt_at
  ) values (
    resource.workspace_id, resource.factory_id, resource.id, subscription.installation_id,
    subscription.installation_generation, subscription.mapping_revision,
    p_team_id, p_app_id, p_channel_id, p_event_id, input_hash, p_action, p_message_ts, p_version_ts, thread_ts, p_actor_id, p_body,
    wait_for_root_until, coalesce(wait_for_root_until, clock_timestamp())
  ) on conflict (team_id, app_id, event_id) do nothing returning id into inserted_id;
  if inserted_id is not null then return 'queued'; end if;
  select event.* into strict prior from internal.slack_connector_event_receipts event
  where (event.team_id, event.app_id, event.event_id) = (p_team_id, p_app_id, p_event_id);
  if prior.input_hash <> input_hash then
    raise exception 'Slack event identity was already used.' using errcode = 'PT409';
  end if;
  return 'replayed';
end;
$_$;

create or replace function public.commit_linear_issue_discovery_page(p_workspace_id uuid, p_factory_id uuid, p_resource_id uuid, p_config_revision bigint, p_installation_generation bigint, p_mapping_revision bigint, p_cursor_generation bigint, p_external_tenant_id uuid, p_external_viewer_id uuid, p_issues jsonb, p_next_position text DEFAULT NULL::text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  resource public.factory_connector_resources;
  configuration internal.linear_issue_discovery_config;
  base record;
  approved public.factory_execution_grants;
  issue record;
  authority record;
  actor internal.session_mutation_actor;
  agent_id uuid;
  intent jsonb;
  accepted record;
  conflict_constraint text;
  retained_source_id uuid;
  permit_id uuid;
  retain_origin_span boolean;
  actor_kind public.connector_actor_kind;
  admitted integer := 0;
begin
  if jsonb_typeof(p_issues) is distinct from 'array' then
    raise exception 'A Linear discovery page is required.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_issues) > 20 or octet_length(p_issues::text) > 2200000 then
    raise exception 'Linear discovery page exceeds its bounds.' using errcode = '22023';
  end if;

  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform 1 from public.factories factory
  where (factory.workspace_id, factory.id, factory.status) = (p_workspace_id, p_factory_id, 'active')
  for no key update;
  if not found then raise exception 'Linear discovery factory is unavailable.' using errcode = '42501'; end if;
  -- The cursor write and all admissions roll back together. The cursor RPC
  -- also locks the current installation, mapping and exact native secret.
  perform public.advance_connector_subscription_cursor(p_workspace_id, p_factory_id, p_resource_id,
    p_installation_generation, p_mapping_revision, 'linear-discovery', p_cursor_generation, p_next_position);
  select * into resource from public.factory_connector_resources target
  where (target.workspace_id, target.factory_id, target.id, target.provider, target.external_tenant_id) =
    (p_workspace_id, p_factory_id, p_resource_id, 'linear'::public.connector_provider, p_external_tenant_id::text);
  if not found then raise exception 'Linear discovery tenant is unavailable.' using errcode = '42501'; end if;
  select * into configuration from internal.linear_issue_discovery_config target
  where target.resource_id = p_resource_id and target.enabled for update;
  if configuration.revision is distinct from p_config_revision or configuration.resource_id is null then
    raise exception 'Linear discovery configuration changed.' using errcode = 'PT409';
  end if;
  if configuration.service_actor_id is not null
    and configuration.service_actor_id is distinct from p_external_viewer_id then
    raise exception 'Linear discovery returned a different service actor.' using errcode = '42501';
  end if;
  actor_kind := case when configuration.service_actor_id is null then 'human' else 'service' end;
  select * into base from internal.factory_workflow_authoring_base(p_workspace_id, p_factory_id);
  if base.digest is distinct from configuration.definition_digest then
    raise exception 'Linear discovery requires confirmation of the active factory definition.' using errcode = 'PT409';
  end if;
  agent_id := (base.definition#>>'{implementationAgent,agentId}')::uuid;
  approved := internal.resolve_definition_execution_grant(p_workspace_id, p_factory_id, base.definition,
    (base.definition->>'repositoryId')::uuid, (base.definition->>'executionPolicyRevisionId')::uuid);
  if ('sessions:create'::public.factory_command_scope = any(approved.command_scopes)) is not true then
    raise exception 'Linear discovery requires session creation authority.' using errcode = '42501';
  end if;

  for issue in
    select * from jsonb_to_recordset(p_issues) observation(
      id uuid, identifier text, title text, description text, url text, team_id uuid, project_id uuid,
      state_id uuid, label_ids uuid[], creator_id uuid, previous_identifiers text[],
      origin_span_id text, origin_span_started_at timestamptz, origin_issue_updated_at timestamptz
    ) order by observation.id
  loop
    if issue.id is null or coalesce(configuration.service_actor_id, issue.creator_id) is null or issue.identifier is null
      or issue.identifier !~ '^[A-Z][A-Z0-9]*-[0-9]+$' or length(issue.identifier) > 80
      or issue.previous_identifiers is null or exists (
        select 1 from unnest(issue.previous_identifiers) prior(identifier)
        where (prior.identifier ~ '^[A-Z][A-Z0-9]*-[0-9]+$' and length(prior.identifier) <= 80) is not true
      )
      or length(coalesce(btrim(issue.title), '')) not between 1 and 200
      or length(coalesce(issue.description, '')) > 19500 or length(coalesce(issue.url, '')) > 2048
      or issue.url is null or issue.url !~ '^https://([A-Za-z0-9-]+[.])*linear[.]app/[^[:space:][:cntrl:]]+$'
      or strpos(issue.url, chr(92)) > 0
      or upper(substring(issue.url from '(?i)/issue/([A-Z][A-Z0-9]*-[0-9]+)(?:[/?#]|$)'))
        is distinct from issue.identifier
      or (issue.state_id = any(configuration.state_ids)) is not true
      or (configuration.label_id is not null and (configuration.label_id = any(issue.label_ids)) is not true)
      or (resource.resource_kind = 'team' and issue.team_id::text is distinct from resource.external_resource_id)
      or (resource.resource_kind = 'project' and issue.project_id::text is distinct from resource.external_resource_id) then
      continue;
    end if;
    if resource.resource_kind = 'team' and exists (
      select 1 from public.factory_connector_resources project
      join internal.linear_issue_discovery_config project_config on project_config.resource_id = project.id
      where (project.workspace_id, project.provider, project.external_tenant_id, project.resource_kind,
        project.external_resource_id) = (p_workspace_id, 'linear'::public.connector_provider,
        resource.external_tenant_id, 'project'::public.connector_resource_kind, issue.project_id::text)
        and project.released_at is null
    ) then continue; end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'linear-issue-discovery:' || p_workspace_id || ':' || p_external_tenant_id || ':' || issue.id, 0));
    if exists (
      select 1 from internal.linear_issue_discovery_receipts receipt
      where (receipt.workspace_id, receipt.external_tenant_id, receipt.issue_id) =
        (p_workspace_id, p_external_tenant_id, issue.id)
    ) or exists (
      select 1 from public.sessions session where session.workspace_id = p_workspace_id
        and session.linear_issue_id = any(array[issue.identifier, issue.id::text] || issue.previous_identifiers)
    ) or exists (
      select 1 from internal.issue_automation_span_watermarks watermark
      where (watermark.workspace_id, watermark.source_namespace, watermark.source_issue_id) =
        (p_workspace_id, 'linear.issue-state', issue.id::text)
    ) then continue; end if;

    begin
      select * into strict authority from public.resolve_connector_event_authority(p_workspace_id, p_factory_id,
        p_resource_id, p_installation_generation, p_mapping_revision, 'linear', p_external_tenant_id::text,
        coalesce(configuration.service_actor_id, issue.creator_id)::text, actor_kind, approved.id, approved.version);
    exception when insufficient_privilege then
      -- Unlinked or revoked authors cannot delegate the factory's credentials.
      continue;
    end;
    permit_id := null;
    actor := row(p_workspace_id, p_factory_id, authority.initiating_member_id, authority.initiating_service_principal_id,
      null, approved.id, approved.version, approved.github_repository_id, null)::internal.session_mutation_actor;
    perform internal.lock_session_mutation_key(p_workspace_id, p_factory_id, 'create', issue.id);
    intent := internal.normalize_factory_session_mutation('create', jsonb_build_object(
      'title', issue.title, 'prompt', 'Work on the linked Linear issue.' || E'\n\n' || issue.title
        || E'\n\n' || coalesce(issue.description, ''),
      'agentId', agent_id, 'repositoryId', approved.github_repository_id, 'draftSpecification', false
    ));
    begin
      if actor_kind = 'service' then
        insert into internal.linear_issue_discovery_permits(
          workspace_id, factory_id, service_principal_id, execution_grant_id, execution_grant_version,
          writer_repository_id, transaction_id
        ) values (p_workspace_id, p_factory_id, approved.service_principal_id, approved.id, approved.version,
          approved.github_repository_id, pg_current_xact_id())
        returning id into permit_id;
        actor.admission_id := permit_id;
      end if;
      select * into strict accepted from internal.create_attributed_session(
        p_workspace_id, actor.member_id, intent->>'title', intent->>'prompt', null, null,
        session_linear_issue_id => issue.identifier, session_linear_issue_url => issue.url,
        session_github_repository_id => approved.github_repository_id, p_actor => actor,
        p_expected_agent_id => agent_id, p_expected_definition_digest => configuration.definition_digest
      );
    exception when unique_violation then
      get stacked diagnostics conflict_constraint = constraint_name;
      if conflict_constraint = 'sessions_workspace_linear_issue_idx' then continue; end if;
      raise;
    end;
    perform internal.record_session_mutation_receipt(actor, 'create', issue.id, intent, accepted.session_id,
      jsonb_build_object('sessionId', accepted.session_id, 'jobId', accepted.job_id, 'runId', accepted.run_id));
    delete from internal.linear_issue_discovery_permits permit where permit.id = permit_id;
    insert into public.session_conversation_sources (
      session_id, workspace_id, factory_id, provider, source_namespace, external_thread_id, label, source_url
    ) values (
      accepted.session_id, p_workspace_id, p_factory_id, 'linear', p_resource_id::text, issue.id::text,
      issue.identifier, issue.url
    ) returning id into retained_source_id;
    -- A caller may omit history when the provider cannot prove a coherent open
    -- span. That admission remains commentable but cannot authorize status writes.
    retain_origin_span := coalesce(length(issue.origin_span_id) between 1 and 160
      and issue.origin_span_id !~ '[[:space:][:cntrl:]]'
      and isfinite(issue.origin_span_started_at) and isfinite(issue.origin_issue_updated_at)
      and issue.origin_span_started_at <= issue.origin_issue_updated_at
      and issue.origin_issue_updated_at <= clock_timestamp() + interval '5 minutes', false);
    insert into internal.linear_issue_discovery_receipts(
      workspace_id, external_tenant_id, issue_id, factory_id, resource_id, session_id, source_id, actor_link_id, source_event,
      origin_span_id, origin_span_started_at, origin_issue_updated_at
    ) values (
      p_workspace_id, p_external_tenant_id, issue.id, p_factory_id, p_resource_id,
      accepted.session_id, retained_source_id, authority.actor_link_id,
      internal.normalize_factory_automation_event(jsonb_build_object(
        'kind', 'issue-state', 'stateId', issue.state_id, 'teamId', issue.team_id, 'projectId', issue.project_id
      )),
      case when retain_origin_span then issue.origin_span_id end,
      case when retain_origin_span then issue.origin_span_started_at end,
      case when retain_origin_span then issue.origin_issue_updated_at end
    );
    admitted := admitted + 1;
  end loop;
  return admitted;
end;
$_$;

