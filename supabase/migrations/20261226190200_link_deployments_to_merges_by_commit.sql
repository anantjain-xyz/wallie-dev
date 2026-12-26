-- Migration: link_deployments_to_merges_by_commit
--
-- Analytics links each deployed commit to its merge. The linked view had no way
-- to look a merge up by commit, so it read every merge of the repository, with
-- its latest snapshot, for each deployed commit: about 1,300 deployments of
-- 1,300 merges read 1.8 million snapshots and hit the 8 s statement timeout.
--
-- - The view now finds merges by commit, through a new index.
-- - `factory_flow_delivery_samples` links only the deployments that shipped a
--   merge commit of the period's sessions, each once, instead of every
--   deployment of the factory.
-- - `factory_cost_contributions` probes its merges by key or by hash instead of
--   scanning all of them once per run, and skips runs of unmerged sessions.
--
-- Columns, options and grants are unchanged, and so are results, except that a
-- deployment which ships two merges of one session now always names the first of
-- them. The choice was arbitrary before.

set lock_timeout = '5s';

create index factory_canonical_merge_observations_commit_idx
  on internal.factory_canonical_pull_request_merge_observations (merge_commit_sha);
create index factory_deployment_revisions_source_sha_idx
  on internal.factory_deployment_observation_revisions (workspace_id, factory_id, source_sha);

-- A merge that carries the commit now, observed or conflicting, has an
-- observation of it; the conditions after the lookup are unchanged.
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
    where merge.id in (
        select fact.merge_id from internal.factory_canonical_pull_request_merge_observations fact
        where fact.merge_commit_sha = deployed.sha)
      and (merge.workspace_id, merge.factory_id, merge.repository_id) =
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

CREATE OR REPLACE FUNCTION internal.factory_cost_contributions(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_basis text) RETURNS TABLE(run_id uuid, session_id uuid, attempt_count integer, run_status text, started_at timestamp with time zone, finished_at timestamp with time zone, merge_id uuid, merge_observation_id uuid, candidate_merge_id uuid, attribution text, cost_state text, cost_usd numeric, usage_recorded_at timestamp with time zone, usage_finalized_at timestamp with time zone, usage_estimation_revision text)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with verified_merges as not materialized (
    select fact.id, fact.observation_id, fact.session_id, fact.epoch_id, fact.merged_at,
      epoch.epoch_number, epoch.created_at as epoch_created_at
    from internal.current_factory_canonical_pull_request_merges fact
    join public.session_pr_epochs epoch on epoch.id = fact.epoch_id
    where (fact.workspace_id, fact.factory_id) = (p_workspace_id, p_factory_id) and fact.status = 'observed'
  ), period_merges as materialized (
    select id, session_id from verified_merges where merged_at >= p_from and merged_at < p_to
  ), attempts as materialized (
    select run.id, run.session_id, run.attempt_count, run.status, run.started_at, run.finished_at,
      run.cost_provenance, run.total_cost_usd, run.usage_recorded_at, run.usage_finalized_at, run.usage_estimation_revision,
      -- Most runs belong to sessions without a merge; they skip both lookups.
      run.session_id in (
        select merge.session_id from internal.factory_canonical_pull_request_merges merge
        where (merge.workspace_id, merge.factory_id) = (p_workspace_id, p_factory_id)
      ) as has_merge
    from public.agent_runs run join public.sessions session
      on (session.workspace_id, session.id) = (run.workspace_id, run.session_id)
    where (session.workspace_id, session.factory_id) = (p_workspace_id, p_factory_id)
      and session.execution_purpose = 'production'
      and run.started_at is not null and (
        (p_basis = 'operating' and run.started_at >= p_from and run.started_at < p_to)
        or (p_basis = 'delivery' and run.session_id in (select merge.session_id from period_merges merge))
      )
  ), assignment as (
    select attempt.*, exact.id as exact_merge_id, exact.observation_id as exact_observation_id,
      candidate.id as window_merge_id, candidate.observation_id as window_observation_id,
      candidate.id is not null and attempt.status in ('success', 'error', 'canceled')
        and attempt.finished_at between attempt.started_at and candidate.merged_at
        and not exists (
          select 1 from public.session_pr_epochs successor
          where (successor.workspace_id, successor.session_id) = (p_workspace_id, attempt.session_id)
            and successor.epoch_number > candidate.epoch_number and successor.created_at <= attempt.finished_at
        )
        and not exists (
          select 1 from public.session_pr_epochs previous
          left join verified_merges evidence on evidence.epoch_id = previous.id
          where (previous.workspace_id, previous.session_id) = (p_workspace_id, attempt.session_id)
            and previous.epoch_number < candidate.epoch_number and previous.pr_state = 'merged'
            and (
              (evidence.id is not null and evidence.merged_at >= attempt.started_at)
              or (evidence.id is null and candidate.epoch_created_at > attempt.started_at
                and (previous.pr_updated_at is null or previous.pr_updated_at >= attempt.started_at))
            )
        ) as window_proven
    from attempts attempt
    left join lateral (
      -- If a checkpoint really reached multiple successive PRs, its charge
      -- belongs to the first verified exact publication, once.
      select merge.id, merge.observation_id
      from internal.factory_canonical_pull_request_merge_runs source
      join verified_merges merge on merge.observation_id = source.observation_id
      where attempt.has_merge and (source.run_id, source.attempt_count, merge.session_id) =
        (attempt.id, attempt.attempt_count, attempt.session_id)
      order by merge.epoch_number
      limit 1
    ) exact on true
    left join lateral (
      -- A failed or detached attempt may still belong to the next delivery.
      -- Choose its candidate before filtering the requested period.
      select merge.* from verified_merges merge
      where attempt.has_merge and exact.id is null and merge.session_id = attempt.session_id and merge.merged_at >= attempt.started_at
        and not exists (
          select 1 from public.session_pr_epochs successor
          where (successor.workspace_id, successor.session_id) = (p_workspace_id, attempt.session_id)
            and successor.epoch_number > merge.epoch_number and successor.created_at <= attempt.started_at
        )
      order by merge.epoch_number
      limit 1
    ) candidate on true
  ), membership as (
    select assignment.*,
      coalesce(exact_merge_id, case when window_proven then window_merge_id end) as assigned_merge_id,
      coalesce(exact_observation_id, case when window_proven then window_observation_id end) as assigned_observation_id,
      case when exact_merge_id is not null then 'exact_publication_receipt'
        when window_proven then 'settled_session_window'
        when window_merge_id is not null then 'unresolved'
        else 'unlinked' end as assigned_by,
      case when status not in ('success', 'error', 'canceled') then 'pending'
        when usage_finalized_at is not null and total_cost_usd is not null and total_cost_usd >= 0
          and total_cost_usd not in ('NaN'::numeric, 'Infinity'::numeric)
          and cost_provenance in ('measured', 'estimated') then cost_provenance
        else 'unavailable' end as usage_state
    from assignment
  )
  select id, membership.session_id, membership.attempt_count, status::text, membership.started_at, membership.finished_at,
    assigned_merge_id, assigned_observation_id,
    case when assigned_by = 'unresolved' then window_merge_id end, assigned_by, usage_state,
    case when usage_state in ('measured', 'estimated') then total_cost_usd end,
    membership.usage_recorded_at, membership.usage_finalized_at, membership.usage_estimation_revision
  from membership
  where p_basis = 'operating'
    or coalesce(assigned_merge_id, window_merge_id) in (select merge.id from period_merges merge)
$$;
