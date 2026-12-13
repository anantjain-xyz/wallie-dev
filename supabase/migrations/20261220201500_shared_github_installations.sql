-- Migration: shared_github_installations
--
-- One GitHub App installation may be linked to many workspaces. Each linked
-- workspace sees every repository selected on the installation. Linking still
-- needs the same proof every time (state cookie, PKCE, workspace manager role,
-- and GitHub account owner or organization owner), which the callback checks
-- before it writes a row.
--
-- Before: github_installations_installation_id_key made installation_id unique,
-- so connecting an installation that another workspace already used failed
-- with "Couldn't finish connecting GitHub". Two webhook RPCs resolved one
-- installed repository with a bare SELECT INTO, so they would also have picked
-- an arbitrary workspace once several rows shared an installation.
--
-- After:
--   * public.github_installations: installation_id is indexed, not unique.
--     github_installations_workspace_id_unique still allows one installation
--     per workspace, which also keeps (workspace_id, installation_id) unique.
--     Every row, and each row's github_repositories copies, stay scoped to their
--     own workspace_id, so RLS is unchanged: members see only their workspace's
--     row even when another workspace links the same installation.
--   * enqueue_github_pr_refresh_event fans out to every live workspace that
--     installed the repository through the installation, in workspace order.
--     The delivery is still deduplicated once per (installation, repository,
--     delivery). Each workspace keeps its own bound of 100 queued sessions and
--     its own repository watermark; the return value is the total queued.
--   * ingest_factory_github_automation_pr records one receipt per linked
--     workspace repository and always returns {"receipts": [...]} in workspace
--     order, each entry tagged with its workspaceId ([] when nothing matched).
--     Each workspace runs in its own subtransaction: if its rows are locked
--     (lock_not_available from the NOWAIT fence, or a deadlock), only that
--     workspace is skipped and reported with status "busy"; the others still
--     commit. The webhook then fails the delivery so a redelivery retries the
--     busy workspace and replays the rest. Receipts are unique per
--     (workspace, installation, repository, delivery) instead of per
--     (installation, repository, delivery).
--   * Both bodies are otherwise copied from 20260422000000_init.sql.
--
-- Not changed: internal.connector_installations stays one workspace per
-- external installation (configure_connector_installation reports the second
-- workspace's claim as unavailable). Every other function that reads
-- github_installations already scopes by workspace_id or by the row id.

set lock_timeout = '5s';

create index github_installations_installation_id_idx
  on public.github_installations (installation_id);

-- Dropping this guarantee is the point of the change: every reader of the
-- table scopes by workspace_id or row id, and the two webhook RPCs below fan out.
-- squawk-ignore ban-drop-constraint
alter table public.github_installations drop constraint github_installations_installation_id_key;

create unique index github_automation_pr_deliveries_workspace_delivery_key
  on internal.github_automation_pr_deliveries (workspace_id, installation_id, github_repository_id, delivery_id);

alter table internal.github_automation_pr_deliveries
  -- The unique index above replaces this key with one receipt per workspace.
  -- squawk-ignore ban-drop-constraint
  drop constraint github_automation_pr_deliveri_installation_id_github_reposi_key;

create or replace function public.enqueue_github_pr_refresh_event(p_installation_id bigint, p_github_repository_id bigint, p_delivery_id text, p_pr_numbers integer[] default null::integer[], p_head_sha text default null::text, p_base_branch text default null::text) returns integer
    language plpgsql security definer
    set search_path to ''
    as $_$
declare target_session_id uuid; targets uuid[]; repository public.github_repositories; queued integer:=0;
  repository_queued integer;
begin
  if p_installation_id is null or p_installation_id<=0 or p_github_repository_id is null or p_github_repository_id<=0
    or p_delivery_id is null or length(p_delivery_id) not between 1 and 200
    or coalesce(cardinality(p_pr_numbers),0)>100
    or (p_pr_numbers is not null and exists(select 1 from unnest(p_pr_numbers) n where n is null or n<=0))
    or (p_head_sha is not null and p_head_sha !~ '^[a-f0-9]{40}$')
    or (p_base_branch is not null and not internal.is_git_branch_ref('refs/heads/'||p_base_branch))
    or (coalesce(cardinality(p_pr_numbers),0)=0 and p_head_sha is null and p_base_branch is null)
    then raise exception 'Invalid GitHub refresh event.' using errcode='22023'; end if;
  -- One installation can be linked to several workspaces, each with its own
  -- installed copy of the repository. Lock every live one, in a stable order,
  -- before deduplication or tenant work.
  perform 1 from public.github_installations i join public.github_repositories r
    on r.github_installation_id=i.id and r.workspace_id=i.workspace_id
    join public.workspaces w on w.id=r.workspace_id and w.deletion_requested_at is null
    where i.installation_id=p_installation_id and r.repo_id=p_github_repository_id
    order by w.id for share of w;
  if not found then return 0; end if;
  insert into internal.github_pr_refresh_deliveries(installation_id,github_repository_id,delivery_id)
    values(p_installation_id,p_github_repository_id,p_delivery_id) on conflict do nothing;
  if not found then return 0; end if;
  for repository in
    select r.* from public.github_installations i join public.github_repositories r
      on r.github_installation_id=i.id and r.workspace_id=i.workspace_id
    join public.workspaces w on w.id=r.workspace_id and w.deletion_requested_at is null
    where i.installation_id=p_installation_id and r.repo_id=p_github_repository_id
    order by r.workspace_id, r.id
  loop
    repository_queued:=0;
    -- Filter archives and code-policy/canonical prerequisites BEFORE the bounded
    -- discovery. One extra eligible ID proves continuation is needed.
    select array_agg(m.session_id order by m.session_id) into targets from (
      select e.session_id from public.session_pr_epochs e
      join public.session_pr_sync sync on sync.session_id=e.session_id and sync.current_epoch_id=e.id
        and sync.workspace_id=repository.workspace_id
      join public.sessions s on s.id=e.session_id and s.workspace_id=repository.workspace_id and s.archived_at is null
      left join public.delivery_policies policy on policy.pipeline_id=s.pipeline_id and policy.workspace_id=s.workspace_id
        and not s.execute_pinned_definition
      join public.delivery_policy_revisions revision on revision.id=case when s.execute_pinned_definition then s.pinned_delivery_policy_revision_id else policy.current_revision_id end
        and revision.workspace_id=s.workspace_id and revision.pipeline_id=s.pipeline_id
        and revision.requirements->>'deliveryMode'='code'
      left join public.session_pr_refresh_queue refresh on refresh.session_id=e.session_id
      left join public.session_pr_verification_observations observation on observation.id=refresh.last_observation_id
      where e.repository_id=repository.id and e.workspace_id=repository.workspace_id
        and e.github_repository_id=p_github_repository_id and e.pr_number is not null
        and (e.pr_number=any(p_pr_numbers) or e.pr_head_sha=p_head_sha or e.base_branch=p_base_branch or e.branch_name=p_base_branch
          or observation.payload->'checkEvidence'->>'selectedSha'=p_head_sha
          or observation.payload->'checkEvidence'->'merge'->>'sha'=p_head_sha)
        and internal.github_pr_refresh_context(e.session_id) is not null
      order by e.session_id limit 101
    ) m;
    if coalesce(cardinality(targets),0)>100 then
      -- Atomic with delivery dedupe and the initial batch. An unqueued current
      -- row fails currentness immediately and remains a periodic mismatch until
      -- enqueued. An in-flight receipt is fenced by its pinned context revision.
      insert into public.github_pr_refresh_watermarks as watermark(repository_id,workspace_id,revision)
        values(repository.id,repository.workspace_id,1)
        on conflict(repository_id) do update set revision=watermark.revision+1,updated_at=clock_timestamp();
    end if;
    foreach target_session_id in array coalesce(targets,'{}'::uuid[]) loop
      exit when repository_queued>=100;
      if public.enqueue_session_pr_refresh(repository.workspace_id,target_session_id) then
        repository_queued:=repository_queued+1;
      end if;
    end loop;
    queued:=queued+repository_queued;
  end loop;
  return queued;
end;
$_$;

create or replace function public.ingest_factory_github_automation_pr(p_installation_id bigint, p_github_repository_id bigint, p_delivery_id uuid, p_pull_request_id bigint, p_pull_request_number integer, p_action text, p_state text, p_draft boolean, p_provider_updated_at timestamp with time zone, p_base_branch text, p_head_branch text, p_head_sha text, p_head_repository_id bigint default null::bigint, p_merge_commit_sha text default null::text) returns jsonb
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
          or (p_head_repository_id = p_github_repository_id and starts_with(p_head_branch, 'wallie/')) then
          -- A reserved same-repo head can arrive before the canonical PR receipt.
          -- Setup and improvement PRs also use this namespace without a session.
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
