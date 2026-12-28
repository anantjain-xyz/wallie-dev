-- Migration: reporter_rotation_keeps_deployment_coverage
--
-- One environment has one active deployment source, so replacing its reporter
-- means revoking the source and approving another. Coverage was the approval
-- time of the source active now, so every replacement moved the start of
-- deployment tracking to that moment: sessions requested before it changed
-- from "not deployed yet" to unknown, and the merges before it were no longer
-- expected to link.
--
-- Coverage is now the periods in which an environment that is tracked today
-- had an active source, read from the dates the revoked rows already hold. The
-- time between two sources is not covered: a session requested or merged then
-- stays unknown. An environment whose last source is revoked has no coverage,
-- as before.

set lock_timeout = '5s';

create function internal.factory_deployment_coverage_periods(
  p_workspace_id uuid, p_factory_id uuid, p_environment text
) returns tstzmultirange
language sql stable
set search_path to ''
as $$
  select range_agg(tstzrange(source.approved_at, source.revoked_at))
  from internal.factory_deployment_sources source
  where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id)
    and (p_environment is null or source.environment = p_environment)
    and (source.revoked_at is null or source.revoked_at > source.approved_at)
    -- The columns of factory_deployment_sources_one_active_idx.
    and exists (
      select 1 from internal.factory_deployment_sources active
      where (active.workspace_id, active.factory_id, active.repository_id, active.provider,
          active.provider_project_id, active.environment) =
        (source.workspace_id, source.factory_id, source.repository_id, source.provider,
          source.provider_project_id, source.environment)
        and active.revoked_at is null
    )
$$;

comment on function internal.factory_deployment_coverage_periods(uuid, uuid, text) is
  'When one factory recorded deployments (for one environment, when given): every period with an active source, for each repository, provider project and environment that has an active source now. Null when there is none.';

revoke all on function internal.factory_deployment_coverage_periods(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function internal.factory_deployment_coverage_from(
  p_workspace_id uuid, p_factory_id uuid, p_environment text
) returns timestamptz
language sql stable
set search_path to ''
as $$
  select lower(internal.factory_deployment_coverage_periods(p_workspace_id, p_factory_id, p_environment))
$$;

comment on function internal.factory_deployment_coverage_from(uuid, uuid, text) is
  'When deployment recording started for one factory (and environment, when given): the start of its first coverage period. Null when the factory has no active source, so undeployed sessions stay unknown.';

-- Identical to 20261226210200_link_deployments_to_merges_by_commit except that
-- an undeployed session is censored when its request, and its merge if it has
-- one, fall within a coverage period.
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
      internal.factory_deployment_coverage_periods(p_workspace_id, p_factory_id, p_environment) as deployments
    from internal.factory_outcome_capture_coverage
  ), shipped as materialized (
    -- Deployments with a revision that named a merge commit of the cohort. The
    -- view decides whether they link, once per deployment: a release that ships
    -- many sessions is not linked again for each of them.
    select revision.deployment_id
    from cohort request
    join internal.factory_canonical_pull_request_merges own on own.session_id = request.session_id
    join internal.factory_canonical_pull_request_merge_observations fact on fact.merge_id = own.id
    join internal.factory_deployment_observation_revisions revision on
      (revision.workspace_id, revision.factory_id, revision.source_sha) =
      (p_workspace_id, p_factory_id, fact.merge_commit_sha)
    union
    select revision.deployment_id
    from cohort request
    join internal.factory_canonical_pull_request_merges own on own.session_id = request.session_id
    join internal.factory_canonical_pull_request_merge_observations fact on fact.merge_id = own.id
    join internal.factory_deployment_included_commits included on
      (included.workspace_id, included.factory_id, included.sha) =
      (p_workspace_id, p_factory_id, fact.merge_commit_sha)
    join internal.factory_deployment_observation_revisions revision on revision.id = included.observation_id
  ), linked as materialized (
    select source.*
    from internal.current_factory_linked_deployment_deliveries source
    where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id)
      and (p_environment is null or source.environment = p_environment)
      and source.deployment_id in (select shipped.deployment_id from shipped)
  ), delivery_ends as (
    select distinct on (request.session_id) request.session_id,
      source.deployment_id, source.deployment_observation_id, source.environment,
      source.deployed_at, source.canonical_merge_id, source.merge_observation_id,
      (source.merged_at >= request.requested_at and source.merged_at <= source.merge_observed_at
        and source.deployed_at <= source.deployment_observed_at) as eligible
    from linked source
    join cohort request on request.session_id = source.session_id
    -- One deployment can ship two merges of a session: name the first.
    order by request.session_id, eligible desc, source.deployed_at, source.deployment_id,
      source.merged_at, source.canonical_merge_id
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
        and request.requested_at >= greatest(coverage.lifecycle_from, coverage.pull_requests_from)
        and coverage.deployments @> request.requested_at
        -- Merged in a gap between two reporters: nothing could report the deployment.
        and (merge.merged_at is null or coverage.deployments @> merge.merged_at)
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

-- Identical to 20261220200500_deployment_tracking_merges_since_coverage except
-- that trackedMergesInWindow counts the merges within a coverage period.
create or replace function public.get_factory_deployment_tracking_status(
  p_workspace_id uuid, p_factory_id uuid, p_from timestamptz, p_to timestamptz
) returns jsonb
language plpgsql stable security definer
set search_path to ''
as $$
declare
  coverage tstzmultirange;
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, null);
  coverage := internal.factory_deployment_coverage_periods(p_workspace_id, p_factory_id, null);
  return jsonb_build_object(
    'connected', exists (
      select 1 from internal.factory_deployment_sources source
      where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id) and source.revoked_at is null
    ),
    'coverageFrom', lower(coverage),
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
    ),
    'trackedMergesInWindow', (
      select count(*) from internal.current_factory_canonical_pull_request_merges merge
      where (merge.workspace_id, merge.factory_id) = (p_workspace_id, p_factory_id)
        and merge.status = 'observed'
        and merge.merged_at >= p_from and merge.merged_at < p_to
        -- Null without coverage: nothing is expected to link.
        and coverage @> merge.merged_at
    )
  );
end;
$$;

comment on function public.get_factory_deployment_tracking_status(uuid, uuid, timestamptz, timestamptz) is
  'Whether a factory records deployments, since when, how many successful (and merge-linked) deployments fall in [from, to), and how many merges landed in [from, to) while deployments were being recorded.';
