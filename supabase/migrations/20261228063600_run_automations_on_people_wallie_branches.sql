-- Migration: run_automations_on_people_wallie_branches
--
-- PR automations and PR label requests treated every same-repository branch
-- that starts with wallie/ as Wallie's own, so that Wallie's PRs cannot start
-- more Wallie work before their session link is stored. A person's PR from
-- wallie/my-fix was refused for the same reason, for good.
--
-- Wallie opens its PRs as its GitHub App, and every branch it names for a
-- session, run, join or improvement contains that record's id. Both functions
-- now also take the kind of account that opened the PR, from the signed webhook.
-- They let a wallie/ branch through only when a person opened the PR and the
-- name contains no record id. A caller that does not send the author (web code
-- from before this change) gets the previous answer. The rest of both functions
-- is unchanged, and the author is not part of the delivery snapshot, so earlier
-- deliveries still replay.

set lock_timeout = '5s';

create function internal.is_possible_wallie_pull_request(
  p_head_branch text, p_author_kind public.connector_actor_kind
) returns boolean language sql immutable
set search_path = ''
as $$
  select starts_with(p_head_branch, 'wallie/')
    and (p_author_kind is distinct from 'human'
      or p_head_branch ~* '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}')
$$;
comment on function internal.is_possible_wallie_pull_request(text, public.connector_actor_kind) is
  'Whether a same-repository PR without a stored Wallie link may still be one Wallie opened.';
revoke all on function internal.is_possible_wallie_pull_request(text, public.connector_actor_kind) from public;

-- Recreated below with one more optional argument. Keeping both signatures would
-- make calls that leave it out ambiguous.
-- squawk-ignore ban-drop-function
drop function public.ingest_factory_github_automation_pr(bigint, bigint, uuid, bigint, integer, text, text, boolean, timestamptz, text, text, text, bigint, text) restrict;

create function public.ingest_factory_github_automation_pr(p_installation_id bigint, p_github_repository_id bigint, p_delivery_id uuid, p_pull_request_id bigint, p_pull_request_number integer, p_action text, p_state text, p_draft boolean, p_provider_updated_at timestamp with time zone, p_base_branch text, p_head_branch text, p_head_sha text, p_head_repository_id bigint default null::bigint, p_merge_commit_sha text default null::text, p_author_kind public.connector_actor_kind default null::public.connector_actor_kind) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $_$
declare
  candidate public.github_repositories;
  repository public.github_repositories;
  receipt internal.github_automation_pr_deliveries;
  current_pr internal.github_automation_pr_deliveries;
  snapshot jsonb;
  normalized_event jsonb;
  event_key text;
  causal_sessions uuid[];
  causal_session uuid;
  disposition text;
  rule record;
  occurrence_count integer;
  receipts jsonb := '[]'::jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_installation_id is null or p_installation_id not between 1 and 9007199254740991
    or p_github_repository_id is null or p_github_repository_id not between 1 and 9007199254740991
    or p_delivery_id is null or p_pull_request_id is null or p_pull_request_id not between 1 and 9007199254740991
    or p_pull_request_number is null or p_pull_request_number < 1 or p_draft is null
    or p_provider_updated_at is null or not isfinite(p_provider_updated_at)
    or p_base_branch is null or char_length(p_base_branch) > 120
    or not internal.is_git_branch_ref('refs/heads/' || p_base_branch)
    or p_head_branch is null or not internal.is_git_branch_ref('refs/heads/' || p_head_branch)
    or p_head_sha is null or p_head_sha !~ '^[a-f0-9]{40}$'
    or (p_head_repository_id is not null and p_head_repository_id not between 1 and 9007199254740991)
    or ((p_action, p_state) in (('opened','open'), ('reopened','open'), ('synchronize','open'),
        ('ready_for_review','open'), ('closed','closed'), ('merged','merged'))) is not true
    or (p_action = 'merged' and (p_merge_commit_sha is null or p_merge_commit_sha !~ '^[a-f0-9]{40}$'))
    or (p_action <> 'merged' and p_merge_commit_sha is not null) then
    raise exception 'Invalid GitHub pull request automation event.' using errcode = '22023';
  end if;
  snapshot := jsonb_build_object('githubRepositoryId', p_github_repository_id,
    'pullRequestId', p_pull_request_id, 'pullRequestNumber', p_pull_request_number,
    'action', p_action, 'state', p_state, 'draft', p_draft, 'updatedAtEpoch', extract(epoch from p_provider_updated_at),
    'baseBranch', p_base_branch, 'headBranch', p_head_branch, 'headSha', p_head_sha,
    'headRepositoryId', p_head_repository_id, 'mergeCommitSha', p_merge_commit_sha);
  event_key := encode(sha256(convert_to(snapshot::text, 'UTF8')), 'hex');

  -- One installation can be linked to several workspaces. Each linked
  -- repository gets its own receipt, in a stable order.
  for candidate in
    select source.* from public.github_repositories source
    join public.github_installations installation
      on (installation.workspace_id, installation.id) = (source.workspace_id, source.github_installation_id)
    where (installation.installation_id, source.repo_id) = (p_installation_id, p_github_repository_id)
    order by source.workspace_id, source.id
  loop
    repository := null;
    receipt := null;
    current_pr := null;
    causal_sessions := null;
    causal_session := null;
    disposition := 'accepted';
    occurrence_count := 0;

    -- Each workspace commits or skips on its own: a lock held on one linked
    -- workspace's rows (for example while its repositories sync) must not roll
    -- back or block the receipts of the others. Only this subtransaction is
    -- undone, and the skipped workspace is reported as busy.
    begin
      perform 1 from public.workspaces workspace
      where workspace.id = candidate.workspace_id and workspace.deletion_requested_at is null for share;
      if not found then continue; end if;
      perform 1 from public.factories factory
      where (factory.workspace_id, factory.id, factory.status) = (candidate.workspace_id, candidate.factory_id, 'active') for share;
      if not found then continue; end if;
      select source.* into repository from public.github_repositories source
      join public.github_installations installation
        on (installation.workspace_id, installation.id) = (source.workspace_id, source.github_installation_id)
      where (source.workspace_id, source.factory_id, source.id, source.repo_id, installation.installation_id) =
        (candidate.workspace_id, candidate.factory_id, candidate.id, p_github_repository_id, p_installation_id)
        and not source.is_archived and not installation.suspended
      for share of source, installation nowait;
      if not found then continue; end if;

      -- One provider delivery and one PR cursor each get a transaction fence.
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        'github-automation-delivery:' || p_installation_id::text || ':' || p_github_repository_id::text || ':' || p_delivery_id::text, 0));
      select * into receipt from internal.github_automation_pr_deliveries delivery
      where (delivery.workspace_id, delivery.installation_id, delivery.github_repository_id, delivery.delivery_id) =
        (repository.workspace_id, p_installation_id, p_github_repository_id, p_delivery_id);
      if found then
        if (receipt.workspace_id, receipt.factory_id, receipt.repository_id, receipt.snapshot) is distinct from
          (repository.workspace_id, repository.factory_id, repository.id, snapshot) then
          raise exception 'The GitHub delivery already identifies different input.' using errcode = 'PT409';
        end if;
        receipts := receipts || jsonb_build_array(internal.github_automation_pr_receipt(receipt, true)
          || jsonb_build_object('workspaceId', repository.workspace_id));
        continue;
      end if;
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        'github-automation-pr:' || repository.factory_id::text || ':' || repository.id::text || ':' || p_pull_request_number::text, 0));

      select * into current_pr from internal.github_automation_pr_deliveries delivery
      where (delivery.workspace_id, delivery.factory_id, delivery.repository_id, delivery.pull_request_number) =
        (repository.workspace_id, repository.factory_id, repository.id, p_pull_request_number)
        and delivery.disposition in ('accepted', 'causal_suppressed')
      order by delivery.provider_updated_at desc, ((delivery.snapshot->>'state') = 'merged') desc,
        delivery.recorded_at desc, delivery.id desc limit 1;
      if exists (
        select 1 from internal.github_automation_pr_deliveries delivery
        where (delivery.workspace_id, delivery.factory_id, delivery.repository_id, delivery.source_key) =
          (repository.workspace_id, repository.factory_id, repository.id, event_key)
          and delivery.disposition in ('accepted', 'causal_suppressed')
      ) then
        disposition := 'duplicate';
      elsif current_pr.id is not null then
        if current_pr.pull_request_id <> p_pull_request_id then
          disposition := 'ambiguous';
        elsif current_pr.snapshot->>'state' = 'merged' or current_pr.provider_updated_at > p_provider_updated_at then
          disposition := 'stale';
        elsif current_pr.provider_updated_at = p_provider_updated_at and p_state <> 'merged'
          and (current_pr.snapshot - array['action','mergeCommitSha']) is distinct from (snapshot - array['action','mergeCommitSha']) then
          -- Seconds-resolution timestamps cannot order conflicting snapshots.
          disposition := 'ambiguous';
        end if;
      end if;

      if disposition = 'accepted' and (p_head_repository_id is null or p_head_repository_id = p_github_repository_id) then
        select array_agg(distinct candidate_session.session_id) into causal_sessions from (
          select epoch.session_id from public.session_pr_epochs epoch
          where (epoch.workspace_id, epoch.repository_id, epoch.github_repository_id, epoch.pr_number,
            epoch.branch_name, epoch.base_branch) =
            (repository.workspace_id, repository.id, p_github_repository_id, p_pull_request_number, p_head_branch, p_base_branch)
          union
          select link.session_id from public.session_pull_requests link
          where (link.workspace_id, link.github_repository_id, link.pull_request_number, link.branch_name) =
            (repository.workspace_id, repository.id, p_pull_request_number, p_head_branch)
        ) candidate_session join public.sessions source
          on (source.id, source.workspace_id, source.factory_id, source.github_repository_id) =
            (candidate_session.session_id, repository.workspace_id, repository.factory_id, repository.id);
        if cardinality(causal_sessions) = 1 then
          causal_session := causal_sessions[1];
          if exists (
            select 1 from internal.factory_automation_occurrences origin
            where (origin.workspace_id, origin.factory_id) = (repository.workspace_id, repository.factory_id)
              and origin.session_id in (causal_session, (
                select child.root_session_id from internal.factory_workflow_delegations child
                where (child.workspace_id, child.factory_id, child.child_session_id) =
                  (repository.workspace_id, repository.factory_id, causal_session)
              ))
          ) then
            disposition := 'causal_suppressed';
          end if;
        elsif cardinality(causal_sessions) > 1
          or (p_head_repository_id = p_github_repository_id
            and internal.is_possible_wallie_pull_request(p_head_branch, p_author_kind)) then
          -- Wallie's own PR can arrive here before its canonical receipt.
          -- Setup and improvement PRs never get a session.
          disposition := 'causal_suppressed';
        end if;
      end if;

      if disposition = 'accepted' then
        normalized_event := jsonb_build_object('kind', 'pull-request', 'repositoryId', repository.id,
          'action', p_action, 'baseBranch', p_base_branch);
        for rule in
          select automation.id, revision.id as revision_id, revision.definition
          from internal.factory_automations automation
          join internal.factory_automation_revisions revision
            on (revision.automation_id, revision.id) = (automation.id, automation.published_revision_id)
          where (automation.workspace_id, automation.factory_id) = (repository.workspace_id, repository.factory_id)
            and automation.archived_at is null
            and revision.definition#>>'{trigger,kind}' = 'pull-request'
            and revision.definition#>>'{trigger,repositoryId}' = repository.id::text
          order by automation.id
        loop
          if internal.evaluate_factory_automation_event(rule.definition, normalized_event)->'matched' = 'true'::jsonb then
            perform public.record_factory_automation_occurrence(repository.workspace_id, repository.factory_id,
              rule.id, rule.revision_id, 'github.pr', event_key, normalized_event, causal_session);
            occurrence_count := occurrence_count + 1;
          end if;
        end loop;
      end if;

      insert into internal.github_automation_pr_deliveries(
        workspace_id, factory_id, repository_id, github_repository_id, installation_id, delivery_id,
        pull_request_id, pull_request_number, repository_full_name, provider_updated_at, source_key, snapshot,
        disposition, causal_session_id, occurrence_count
      ) values (
        repository.workspace_id, repository.factory_id, repository.id, p_github_repository_id, p_installation_id, p_delivery_id,
        p_pull_request_id, p_pull_request_number, repository.full_name, p_provider_updated_at, event_key, snapshot,
        disposition, causal_session, occurrence_count
      ) returning * into receipt;
      receipts := receipts || jsonb_build_array(internal.github_automation_pr_receipt(receipt, false)
        || jsonb_build_object('workspaceId', repository.workspace_id));
    exception when lock_not_available or deadlock_detected then
      receipts := receipts || jsonb_build_array(jsonb_build_object('workspaceId', candidate.workspace_id,
        'receiptId', null, 'status', 'busy', 'occurrenceCount', 0, 'replayed', false));
    end;
  end loop;

  return jsonb_build_object('receipts', receipts);
end;
$_$;

revoke all on function public.ingest_factory_github_automation_pr(bigint, bigint, uuid, bigint, integer, text, text, boolean, timestamptz, text, text, text, bigint, text, public.connector_actor_kind)
  from public, anon, authenticated;
grant execute on function public.ingest_factory_github_automation_pr(bigint, bigint, uuid, bigint, integer, text, text, boolean, timestamptz, text, text, text, bigint, text, public.connector_actor_kind)
  to service_role;

-- Recreated below with one more optional argument. Keeping both signatures would
-- make calls that leave it out ambiguous.
-- squawk-ignore ban-drop-function
drop function public.ingest_github_connector_work(bigint, bigint, bigint, uuid, text, bigint, integer, text, text, timestamptz, bigint, public.connector_actor_kind, bigint, text, text, text, text, text) restrict;

create function public.ingest_github_connector_work(p_installation_id bigint, p_github_repository_id bigint, p_owner_id bigint, p_delivery_id uuid, p_source_kind text, p_source_id bigint, p_source_number integer, p_action text, p_state text, p_provider_updated_at timestamp with time zone, p_sender_id bigint, p_sender_kind public.connector_actor_kind, p_label_id bigint DEFAULT NULL::bigint, p_head_ref text DEFAULT NULL::text, p_head_sha text DEFAULT NULL::text, p_base_ref text DEFAULT NULL::text, p_source_title text DEFAULT NULL::text, p_source_body text DEFAULT NULL::text, p_author_kind public.connector_actor_kind DEFAULT NULL::public.connector_actor_kind) RETURNS jsonb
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
      p_head_sha is null or internal.is_possible_wallie_pull_request(p_head_ref, p_author_kind)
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

revoke all on function public.ingest_github_connector_work(bigint, bigint, bigint, uuid, text, bigint, integer, text, text, timestamptz, bigint, public.connector_actor_kind, bigint, text, text, text, text, text, public.connector_actor_kind)
  from public, anon, authenticated;
grant execute on function public.ingest_github_connector_work(bigint, bigint, bigint, uuid, text, bigint, integer, text, text, timestamptz, bigint, public.connector_actor_kind, bigint, text, text, text, text, text, public.connector_actor_kind)
  to service_role;
