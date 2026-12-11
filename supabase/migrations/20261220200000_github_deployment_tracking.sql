-- Migration: github_deployment_tracking
--
-- Records GitHub `deployment_status` webhooks as deployment observations so
-- that delivery timing works for repositories whose hosting provider (for
-- example Vercel's Git integration) already reports deployments to GitHub.
--
-- 1. A deployment source gains a `kind`. `reported` sources are the existing
--    machine-reporter sources approved by a manager against an execution
--    grant. `github` sources are built in: Wallie creates one per factory
--    repository and environment the first time a signature-verified
--    `deployment_status` arrives for the tracked environment (`production`).
--    GitHub's status time is trusted (provider_time_authoritative) because the
--    delivery is signed by the factory's own GitHub App installation. Such
--    sources and their observations carry no reporter grant or admission.
-- 2. A successful GitHub deployment can credit every merge it shipped:
--    `factory_deployment_included_commits` holds the commits GitHub's compare
--    API lists between the previous successful deployment and this one, and
--    the linked-delivery view matches a merge commit against the deployed
--    commit or any included commit.
-- 3. Deployment coverage is per factory: it starts at the earliest active
--    deployment source of the factory. Without a source, sessions that have
--    not deployed are `unknown`, not `censored`.
--
-- Constraints are added NOT VALID here and validated in
-- 20261220200100_validate_github_deployment_tracking.

set lock_timeout = '5s';

-- ---------------------------------------------------------------- sources

alter table internal.factory_deployment_sources
  add column kind text not null default 'reported';

-- Only built-in GitHub sources leave the reporter columns null, and the kind
-- check below keeps them required for every reported source. Readers that
-- require a reporter (reporter admission, delivery dispatch) match on these
-- columns and so never select a GitHub source.
alter table internal.factory_deployment_sources
  -- Null only for kind = 'github'; factory_deployment_sources_kind_check.
  -- squawk-ignore ban-drop-not-null
  alter column service_principal_id drop not null,
  -- Null only for kind = 'github'; factory_deployment_sources_kind_check.
  -- squawk-ignore ban-drop-not-null
  alter column execution_grant_id drop not null,
  -- Null only for kind = 'github'; factory_deployment_sources_kind_check.
  -- squawk-ignore ban-drop-not-null
  alter column execution_grant_version drop not null,
  -- Null only for kind = 'github'; factory_deployment_sources_kind_check.
  -- squawk-ignore ban-drop-not-null
  alter column approved_by_member_id drop not null;

alter table internal.factory_deployment_sources
  add constraint factory_deployment_sources_kind_check check (
    (kind = 'reported' and num_nulls(service_principal_id, execution_grant_id,
      execution_grant_version, approved_by_member_id) = 0)
    or (kind = 'github' and provider = 'github' and provider_time_authoritative
      and num_nulls(service_principal_id, execution_grant_id,
        execution_grant_version, approved_by_member_id) = 4)
  ) not valid;

comment on column internal.factory_deployment_sources.kind is
  'reported: a manager-approved machine reporter bound to an execution grant. github: the built-in source fed by signature-verified GitHub deployment_status webhooks for one repository and environment; it has no reporter grant.';

-- ----------------------------------------------------------- observations

alter table internal.factory_deployment_observation_revisions
  add column provider_revision_id bigint;

-- Only GitHub webhook observations leave the reporter columns null; the check
-- below keeps them required for every reporter observation.
alter table internal.factory_deployment_observation_revisions
  -- Null only for GitHub webhook rows; the reporter check below.
  -- squawk-ignore ban-drop-not-null
  alter column service_principal_id drop not null,
  -- Null only for GitHub webhook rows; the reporter check below.
  -- squawk-ignore ban-drop-not-null
  alter column execution_grant_id drop not null,
  -- Null only for GitHub webhook rows; the reporter check below.
  -- squawk-ignore ban-drop-not-null
  alter column execution_grant_version drop not null,
  -- Null only for GitHub webhook rows; the reporter check below.
  -- squawk-ignore ban-drop-not-null
  alter column admission_id drop not null;

alter table internal.factory_deployment_observation_revisions
  add constraint factory_deployment_observation_revisions_reporter_check check (
    (provider_revision_id is null and num_nulls(service_principal_id, execution_grant_id,
      execution_grant_version, admission_id) = 0)
    or (provider_revision_id > 0 and num_nulls(service_principal_id, execution_grant_id,
      execution_grant_version, admission_id) = 4)
  ) not valid;

comment on column internal.factory_deployment_observation_revisions.provider_revision_id is
  'The GitHub deployment status ID of a webhook observation. Null for reporter observations, which carry their admission instead.';

create unique index factory_deployment_revisions_provider_revision_idx
  on internal.factory_deployment_observation_revisions (deployment_id, provider_revision_id)
  where provider_revision_id is not null;

-- -------------------------------------------------------- included commits

create table internal.factory_deployment_included_commits (
  observation_id uuid not null
    references internal.factory_deployment_observation_revisions (id) on delete cascade,
  workspace_id uuid not null,
  factory_id uuid not null,
  sha text not null check (sha ~ '^[a-f0-9]{40}$'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (observation_id, sha),
  foreign key (workspace_id, factory_id) references public.factories (workspace_id, id) on delete cascade
);

comment on table internal.factory_deployment_included_commits is
  'Commits a successful GitHub deployment shipped beyond its own head: GitHub''s compare between the previous successful deployment of the same source and this one. Absent when the compare was unavailable, which leaves exact-commit linking only.';

create index factory_deployment_included_commits_sha_idx
  on internal.factory_deployment_included_commits (workspace_id, factory_id, sha);

alter table internal.factory_deployment_included_commits enable row level security;
revoke all on table internal.factory_deployment_included_commits from public, anon, authenticated, service_role;

create trigger factory_deployment_included_commits_immutable
  before delete or update on internal.factory_deployment_included_commits
  for each row execute function internal.guard_factory_deployment_history();

-- ----------------------------------------------------------------- summary

create or replace function internal.factory_deployment_source_summary(source internal.factory_deployment_sources)
returns jsonb
language sql stable
set search_path to ''
as $$
  select jsonb_build_object('sourceId', source.id, 'repositoryId', source.repository_id, 'kind', source.kind,
    'provider', source.provider, 'providerProjectId', source.provider_project_id, 'environment', source.environment,
    'servicePrincipalId', source.service_principal_id, 'executionGrantId', source.execution_grant_id,
    'executionGrantVersion', source.execution_grant_version, 'providerTimeAuthoritative', source.provider_time_authoritative,
    'approvedAt', source.approved_at, 'revokedAt', source.revoked_at);
$$;

-- ---------------------------------------------------------------- coverage

create function internal.factory_deployment_coverage_from(
  p_workspace_id uuid, p_factory_id uuid, p_environment text
) returns timestamptz
language sql stable
set search_path to ''
as $$
  select min(source.approved_at)
  from internal.factory_deployment_sources source
  where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id)
    and source.revoked_at is null
    and (p_environment is null or source.environment = p_environment)
$$;

comment on function internal.factory_deployment_coverage_from(uuid, uuid, text) is
  'When deployment recording started for one factory (and environment, when given): the earliest active source. Null when the factory has no active source, so undeployed sessions stay unknown.';

revoke all on function internal.factory_deployment_coverage_from(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- Identical to the baseline except that deployments_from is the factory's own
-- deployment coverage instead of the global schema installation time.
create or replace function internal.factory_flow_delivery_samples(
  p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone,
  p_environment text, p_limit integer default null::integer,
  p_cursor_at timestamp with time zone default null::timestamp with time zone,
  p_cursor_session_id uuid default null::uuid
) returns table(session_id uuid, requested_at timestamp with time zone, request_observation_id uuid,
  merge_status text, merged_at timestamp with time zone, canonical_merge_id uuid, merge_observation_id uuid,
  deployment_status text, deployed_at timestamp with time zone, deployment_id uuid,
  deployment_observation_id uuid, deployment_environment text, deployment_merge_id uuid,
  deployment_merge_observation_id uuid)
language sql stable
set search_path to ''
as $$
  with cohort as materialized (
    select projected.session_id, projected.requested_at, projected.request_observation_id
    from internal.factory_flow_projection_sessions projected
    where (projected.workspace_id, projected.factory_id) = (p_workspace_id, p_factory_id)
      and projected.requested_at >= p_from and projected.requested_at < p_to
      and (p_cursor_at is null or (projected.requested_at, projected.session_id) >
        (p_cursor_at, p_cursor_session_id))
    order by projected.requested_at, projected.session_id
    limit p_limit
  ), coverage as (
    select max(live_from) filter (where source = 'lifecycle') as lifecycle_from,
      max(live_from) filter (where source = 'pull_requests') as pull_requests_from,
      internal.factory_deployment_coverage_from(p_workspace_id, p_factory_id, p_environment) as deployments_from
    from internal.factory_outcome_capture_coverage
  ), delivery_ends as (
    select distinct on (request.session_id) request.session_id,
      source.deployment_id, source.deployment_observation_id, source.environment,
      source.deployed_at, source.canonical_merge_id, source.merge_observation_id,
      (source.merged_at >= request.requested_at and source.merged_at <= source.merge_observed_at
        and source.deployed_at <= source.deployment_observed_at) as eligible
    from internal.current_factory_linked_deployment_deliveries source
    join cohort request on request.session_id = source.session_id
    where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id)
      and (p_environment is null or source.environment = p_environment)
    order by request.session_id, eligible desc, source.deployed_at, source.deployment_id
  )
  select request.session_id, request.requested_at, request.request_observation_id,
    case when merge.eligible then 'measured'
      when merge.id is not null or terminal_epoch.present then 'unknown'
      when coverage.lifecycle_from is not null and coverage.pull_requests_from is not null
        and request.requested_at >= greatest(coverage.lifecycle_from, coverage.pull_requests_from)
        and request.requested_at <= statement_timestamp() then 'censored'
      else 'unknown' end as merge_status,
    case when merge.eligible then merge.merged_at end, merge.id, merge.observation_id,
    case when deployment.eligible then 'measured'
      when deployment.deployment_id is not null
        or ((merge.id is not null or terminal_epoch.present) and merge.eligible is distinct from true)
        then 'unknown'
      when coverage.lifecycle_from is not null and coverage.pull_requests_from is not null
        and coverage.deployments_from is not null
        and request.requested_at >= greatest(coverage.lifecycle_from, coverage.pull_requests_from,
          coverage.deployments_from)
        and request.requested_at <= statement_timestamp() then 'censored'
      else 'unknown' end as deployment_status,
    case when deployment.eligible then deployment.deployed_at end,
    deployment.deployment_id, deployment.deployment_observation_id, deployment.environment,
    deployment.canonical_merge_id, deployment.merge_observation_id
  from cohort request
  cross join coverage
  left join lateral (
    select source.id, source.observation_id, source.merged_at,
      coalesce(source.status = 'observed' and source.merged_at >= request.requested_at
        and source.merged_at <= source.observed_at, false) as eligible
    from internal.current_factory_canonical_pull_request_merges source
    where (source.workspace_id, source.factory_id, source.session_id) =
      (p_workspace_id, p_factory_id, request.session_id)
    order by eligible desc, source.merged_at nulls last, source.id
    limit 1
  ) merge on true
  left join lateral (
    select true as present from public.session_pr_epochs epoch
    where (epoch.workspace_id, epoch.session_id) = (p_workspace_id, request.session_id)
      and epoch.pr_state = 'merged'
    limit 1
  ) terminal_epoch on true
  left join delivery_ends deployment on deployment.session_id = request.session_id
$$;

-- ------------------------------------------------------------ linked view

-- Same columns as the baseline. A report now links through its own commit or
-- any commit it included; each commit still needs exactly one current
-- canonical merge, and the deployment must not precede that merge.
create or replace view internal.current_factory_linked_deployment_deliveries
with (security_invoker = true) as
select report.workspace_id,
  report.factory_id,
  report.repository_id,
  report.environment,
  report.deployment_id,
  report.observation_id as deployment_observation_id,
  report.revision,
  report.source_sha,
  report.authoritative_occurred_at as deployed_at,
  report.observed_at as deployment_observed_at,
  candidate.session_id,
  candidate.canonical_merge_id,
  candidate.merge_observation_id,
  candidate.merged_at,
  candidate.merge_observed_at
from internal.factory_current_deployment_observations report
cross join lateral (
  select report.source_sha as sha
  where report.source_sha is not null
  union
  select included.sha
  from internal.factory_deployment_included_commits included
  where included.observation_id = report.observation_id
) deployed
cross join lateral (
  select match.session_id, match.canonical_merge_id, match.status, match.merge_observation_id,
    match.merged_at, match.merge_observed_at, count(*) over () as match_count
  from (
    select merge.session_id, merge.id as canonical_merge_id, merge.status,
      merge.observation_id as merge_observation_id, merge.merged_at, merge.observed_at as merge_observed_at
    from internal.current_factory_canonical_pull_request_merges merge
    where (merge.workspace_id, merge.factory_id, merge.repository_id) =
        (report.workspace_id, report.factory_id, report.repository_id)
      and ((merge.status = 'observed' and merge.merge_commit_sha = deployed.sha)
        or (merge.status = 'conflicting' and exists (
          select 1 from internal.factory_canonical_pull_request_merge_observations snapshot
          where snapshot.merge_id = merge.id and snapshot.provider_updated_at = merge.provider_updated_at
            and snapshot.merge_commit_sha = deployed.sha)))
    limit 2
  ) match
) candidate
where report.outcome = 'succeeded' and candidate.match_count = 1 and candidate.status = 'observed'
  and report.authoritative_occurred_at >= candidate.merged_at;

comment on view internal.current_factory_linked_deployment_deliveries is
  'Latest successful reports with trusted provider time, linked to each merge they shipped: the deployed commit or a commit the deployment included, when exactly one current canonical merge in the same workspace, factory, and repository has that commit. Both observation IDs retain the exact delivery evidence.';

-- ------------------------------------------------------------ GitHub ingest

create function public.ingest_factory_github_deployment_status(
  p_installation_id bigint, p_github_repository_id bigint, p_deployment_id bigint, p_status_id bigint,
  p_environment text, p_outcome text, p_source_sha text, p_occurred_at timestamptz
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  repository public.github_repositories;
  source internal.factory_deployment_sources;
  deployment internal.factory_deployments;
  observation internal.factory_deployment_observation_revisions;
  latest internal.factory_deployment_observation_revisions;
  project_id text := p_github_repository_id::text;
  disposition text;
  previous_sha text;
  results jsonb := '[]'::jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_installation_id is null or p_installation_id not between 1 and 9007199254740991
    or p_github_repository_id is null or p_github_repository_id not between 1 and 9007199254740991
    or p_deployment_id is null or p_deployment_id not between 1 and 9007199254740991
    or p_status_id is null or p_status_id not between 1 and 9007199254740991
    or p_environment is null or p_environment !~ '^[a-z0-9][a-z0-9._-]{0,63}$'
    or p_outcome is null or p_outcome not in ('pending', 'failed', 'succeeded')
    or p_source_sha is null or p_source_sha !~ '^[a-f0-9]{40}$'
    or p_occurred_at is null or not isfinite(p_occurred_at) then
    raise exception 'Invalid GitHub deployment status.' using errcode = '22023';
  end if;

  -- The same GitHub repository can be linked by several workspaces through
  -- their own installation rows; each linked factory records its own copy.
  for repository in
    select candidate.* from public.github_repositories candidate
    join public.github_installations installation
      on (installation.workspace_id, installation.id) = (candidate.workspace_id, candidate.github_installation_id)
    join public.workspaces workspace on workspace.id = candidate.workspace_id
    join public.factories factory
      on (factory.workspace_id, factory.id) = (candidate.workspace_id, candidate.factory_id)
    where (installation.installation_id, candidate.repo_id) = (p_installation_id, p_github_repository_id)
      and not candidate.is_archived and not installation.suspended
      and workspace.deletion_requested_at is null and factory.status = 'active'
    order by candidate.workspace_id, candidate.factory_id, candidate.id
    for share of candidate, installation, workspace, factory
  loop
    disposition := null;
    previous_sha := null;
    source := null;
    deployment := null;
    observation := null;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'github-deployment-source:' || repository.factory_id::text || ':' || repository.id::text || ':' || p_environment, 0));
    select target.* into source from internal.factory_deployment_sources target
    where (target.workspace_id, target.factory_id, target.repository_id, target.kind, target.provider,
        target.provider_project_id, target.environment) =
      (repository.workspace_id, repository.factory_id, repository.id, 'github', 'github', project_id, p_environment)
    order by (target.revoked_at is null) desc, target.approved_at desc
    limit 1
    for share;

    if found and source.revoked_at is not null then
      -- A manager revoked tracking for this scope; do not resurrect it.
      disposition := 'source_revoked';
    elsif not found and p_environment <> 'production' then
      disposition := 'untracked_environment';
    elsif not found then
      insert into internal.factory_deployment_sources (
        workspace_id, factory_id, repository_id, kind, provider, provider_project_id, environment,
        provider_time_authoritative
      ) values (
        repository.workspace_id, repository.factory_id, repository.id, 'github', 'github', project_id,
        p_environment, true
      ) on conflict do nothing
      returning * into source;
      -- A reported source already owns this provider scope.
      if not found then disposition := 'source_conflict'; end if;
    end if;

    if disposition is null then
      insert into internal.factory_deployments (
        workspace_id, factory_id, repository_id, provider, provider_project_id, environment, external_deployment_id
      ) values (
        source.workspace_id, source.factory_id, source.repository_id, source.provider,
        source.provider_project_id, source.environment, p_deployment_id::text
      ) on conflict (workspace_id, factory_id, repository_id, provider, provider_project_id, environment, external_deployment_id)
        do nothing;
      select identity.* into strict deployment from internal.factory_deployments identity
      where (identity.workspace_id, identity.factory_id, identity.repository_id, identity.provider,
          identity.provider_project_id, identity.environment, identity.external_deployment_id) =
        (source.workspace_id, source.factory_id, source.repository_id, source.provider,
          source.provider_project_id, source.environment, p_deployment_id::text)
      for update;

      select report.* into observation from internal.factory_deployment_observation_revisions report
      where (report.deployment_id, report.provider_revision_id) = (deployment.id, p_status_id);
      if found then
        if (observation.outcome, observation.source_sha, observation.provider_occurred_at)
          is distinct from (p_outcome, p_source_sha, p_occurred_at) then
          raise exception 'This GitHub deployment status identifies a different observation.' using errcode = 'PT409';
        end if;
        disposition := 'replayed';
      else
        select report.* into latest from internal.factory_deployment_observation_revisions report
        where report.deployment_id = deployment.id order by report.revision desc limit 1;
        if found and (latest.provider_occurred_at > p_occurred_at
          or (latest.provider_occurred_at = p_occurred_at and coalesce(latest.provider_revision_id, 0) > p_status_id)) then
          -- GitHub can deliver statuses out of order; a status older than the
          -- current one must not become the current report.
          disposition := 'stale';
        else
          insert into internal.factory_deployment_observation_revisions (
            workspace_id, factory_id, repository_id, deployment_id, source_id, revision, outcome, source_sha,
            provider_occurred_at, authoritative_occurred_at, provider_revision_id
          ) values (
            source.workspace_id, source.factory_id, source.repository_id, deployment.id, source.id,
            coalesce(latest.revision, 0) + 1, p_outcome, p_source_sha, p_occurred_at,
            case when source.provider_time_authoritative and p_occurred_at <= clock_timestamp() then p_occurred_at end,
            p_status_id
          ) returning * into observation;
          perform internal.record_factory_outcome_observation(
            observation.workspace_id, observation.factory_id, 'deployment.observed', 'deployment_report', observation.id::text,
            coalesce(observation.authoritative_occurred_at, observation.observed_at),
            p_repository_id => observation.repository_id, p_status => observation.outcome
          );
          disposition := 'recorded';
        end if;
      end if;

      if observation.id is not null and observation.outcome = 'succeeded' then
        select report.source_sha into previous_sha
        from internal.factory_current_deployment_observations report
        where (report.workspace_id, report.factory_id, report.repository_id, report.provider,
            report.provider_project_id, report.environment) =
          (source.workspace_id, source.factory_id, source.repository_id, source.provider,
            source.provider_project_id, source.environment)
          and report.deployment_id <> deployment.id and report.outcome = 'succeeded'
          and report.source_sha is not null and report.provider_occurred_at < p_occurred_at
        order by report.provider_occurred_at desc, report.deployment_id desc
        limit 1;
      end if;
    end if;

    results := results || jsonb_build_array(jsonb_build_object(
      'workspaceId', repository.workspace_id, 'factoryId', repository.factory_id, 'repositoryId', repository.id,
      'disposition', disposition, 'sourceId', source.id, 'deploymentId', deployment.id,
      'observationId', observation.id, 'revision', observation.revision, 'outcome', observation.outcome,
      'previousSourceSha', previous_sha
    ));
  end loop;
  return results;
end;
$$;

comment on function public.ingest_factory_github_deployment_status(bigint, bigint, bigint, bigint, text, text, text, timestamptz) is
  'Service-only ingest of one signature-verified GitHub deployment_status for every active factory linked to the repository. Creates the built-in GitHub source for production on first use, never after a manager revoked it.';

revoke all on function public.ingest_factory_github_deployment_status(bigint, bigint, bigint, bigint, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.ingest_factory_github_deployment_status(bigint, bigint, bigint, bigint, text, text, text, timestamptz)
  to service_role;

create function public.record_factory_deployment_included_commits(p_observation_id uuid, p_shas text[])
returns integer
language plpgsql security definer
set search_path to ''
as $$
declare
  observation internal.factory_deployment_observation_revisions;
  inserted integer;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_observation_id is null or p_shas is null or cardinality(p_shas) > 1000
    or exists (select 1 from unnest(p_shas) listed(sha) where listed.sha is null or listed.sha !~ '^[a-f0-9]{40}$') then
    raise exception 'Invalid deployment commit list.' using errcode = '22023';
  end if;
  select report.* into observation from internal.factory_deployment_observation_revisions report
  join internal.factory_deployment_sources source on source.id = report.source_id
  where report.id = p_observation_id and report.outcome = 'succeeded' and source.kind = 'github';
  if not found then
    raise exception 'Successful GitHub deployment observation is unavailable.' using errcode = 'P0002';
  end if;
  insert into internal.factory_deployment_included_commits (observation_id, workspace_id, factory_id, sha)
  select distinct observation.id, observation.workspace_id, observation.factory_id, listed.sha
  from unnest(p_shas) listed(sha)
  on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function public.record_factory_deployment_included_commits(uuid, text[])
  from public, anon, authenticated;
grant execute on function public.record_factory_deployment_included_commits(uuid, text[]) to service_role;

-- --------------------------------------------------------- tracking status

create function public.get_factory_deployment_tracking_status(
  p_workspace_id uuid, p_factory_id uuid, p_from timestamptz, p_to timestamptz
) returns jsonb
language plpgsql stable security definer
set search_path to ''
as $$
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, null);
  return jsonb_build_object(
    'connected', exists (
      select 1 from internal.factory_deployment_sources source
      where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id) and source.revoked_at is null
    ),
    'coverageFrom', internal.factory_deployment_coverage_from(p_workspace_id, p_factory_id, null),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object('kind', source.kind, 'provider', source.provider,
        'environment', source.environment, 'approvedAt', source.approved_at) order by source.approved_at, source.id)
      from internal.factory_deployment_sources source
      where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id) and source.revoked_at is null
    ), '[]'::jsonb),
    'lastReceivedAt', (
      select max(report.observed_at) from internal.factory_deployment_observation_revisions report
      where (report.workspace_id, report.factory_id) = (p_workspace_id, p_factory_id)
    ),
    'deploymentsInWindow', (
      select count(*) from internal.factory_current_deployment_observations report
      where (report.workspace_id, report.factory_id) = (p_workspace_id, p_factory_id)
        and report.outcome = 'succeeded'
        and coalesce(report.authoritative_occurred_at, report.observed_at) >= p_from
        and coalesce(report.authoritative_occurred_at, report.observed_at) < p_to
    ),
    'linkedDeploymentsInWindow', (
      select count(distinct delivery.deployment_id) from internal.current_factory_linked_deployment_deliveries delivery
      where (delivery.workspace_id, delivery.factory_id) = (p_workspace_id, p_factory_id)
        and delivery.deployed_at >= p_from and delivery.deployed_at < p_to
    )
  );
end;
$$;

comment on function public.get_factory_deployment_tracking_status(uuid, uuid, timestamptz, timestamptz) is
  'Whether a factory records deployments, since when, and how many successful (and merge-linked) deployments fall in [from, to).';

revoke all on function public.get_factory_deployment_tracking_status(uuid, uuid, timestamptz, timestamptz)
  from public, anon;
grant execute on function public.get_factory_deployment_tracking_status(uuid, uuid, timestamptz, timestamptz)
  to authenticated;
