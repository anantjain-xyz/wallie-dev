-- Migration: flow_deployments_from_per_factory
--
-- `internal.get_factory_flow_summary` returned as `coverage.deploymentsFrom` the
-- date this database began to store deployments, the same for every factory.
-- When the deployment tracking read failed, Analytics fell back to that date and
-- showed a factory without any deployment source as connected.
--
-- It now returns the date of the factory's own earliest active source, or null
-- without one, as `get_factory_deployment_tracking_status` does. The body is
-- otherwise unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.get_factory_flow_summary(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_environment text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  summary jsonb;
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, p_environment);
  with phases(phase) as (
    values ('queued'), ('active'), ('failed'), ('blocked'), ('review'), ('delivery'), ('unknown')
  ), flow as (
    select segment.phase, count(*) as segments, count(distinct segment.session_id) as sessions,
      sum(extract(epoch from least(segment.ended_at, p_to) - greatest(segment.started_at, p_from))) as seconds
    from internal.factory_flow_projection_segments segment
    where (segment.workspace_id, segment.factory_id) = (p_workspace_id, p_factory_id)
      and segment.started_at < p_to and segment.ended_at > p_from
    group by segment.phase
  ), review_targets as materialized (
    -- The Inbox predicate without its per-viewer approver check.
    select (target.target_session).id as session_id,
      bool_or(target.clarification_id is not null) as clarification
    from internal.factory_live_review_targets(p_workspace_id, p_factory_id) target
    group by (target.target_session).id
  ), live_cohort as (
    -- "Now" counts read each cohort session's live state, not the projection's
    -- open intervals: archive, Linear transitions, cancellation and superseded
    -- artifacts leave intervals open without a closing observation.
    select case
        when review.clarification then 'blocked'
        when review.session_id is not null then 'review'
        when active_job.status = 'queued' then 'queued'
        when active_job.status is not null then 'active'
        when session.phase_status = 'approved' and not exists (
            select 1 from internal.current_factory_canonical_pull_request_merges merge
            where (merge.workspace_id, merge.factory_id, merge.session_id) =
              (session.workspace_id, session.factory_id, session.id)
          ) and coalesce((
            select epoch.pr_state from public.session_pr_epochs epoch
            where (epoch.workspace_id, epoch.session_id) = (session.workspace_id, session.id)
            order by epoch.epoch_number desc limit 1
          ), 'open') not in ('merged', 'closed') then 'delivery'
        when latest_job.status = 'error' then 'failed'
      end as phase
    from internal.factory_flow_projection_sessions request
    join public.sessions session on (session.id, session.workspace_id, session.factory_id) =
      (request.session_id, request.workspace_id, request.factory_id)
    left join review_targets review on review.session_id = session.id
    left join lateral (
      select job.status from public.agent_jobs job
      where (job.workspace_id, job.session_id) = (session.workspace_id, session.id)
        and job.status in ('queued', 'started', 'running')
      order by job.created_at desc, job.id desc limit 1
    ) active_job on true
    left join lateral (
      select job.status from public.agent_jobs job
      where (job.workspace_id, job.session_id) = (session.workspace_id, session.id)
      order by job.created_at desc, job.id desc limit 1
    ) latest_job on true
    where (request.workspace_id, request.factory_id) = (p_workspace_id, p_factory_id)
      and request.requested_at >= p_from and request.requested_at < p_to
      and session.archived_at is null
  ), open_requests as (
    select live_cohort.phase, count(*) as sessions
    from live_cohort where live_cohort.phase is not null
    group by live_cohort.phase
  ), coverage as (
    select max(live_from) filter (where source = 'lifecycle') as lifecycle_from,
      max(live_from) filter (where source = 'pull_requests') as pull_requests_from,
      internal.factory_deployment_coverage_from(p_workspace_id, p_factory_id, null) as deployments_from
    from internal.factory_outcome_capture_coverage
  ), delivery as (
    select timing.kind, timing.status, extract(epoch from timing.delivered_at - sample.requested_at) as seconds
    from internal.factory_flow_delivery_samples(p_workspace_id, p_factory_id, p_from, p_to, p_environment) sample
    cross join lateral (values ('merge', sample.merge_status, sample.merged_at),
      ('deployment', sample.deployment_status, sample.deployed_at)) timing(kind, status, delivered_at)
  ), distributions as (
    select kind.name, count(delivery.status) as total,
      count(*) filter (where delivery.status = 'measured') as measured,
      count(*) filter (where delivery.status = 'censored') as censored,
      count(*) filter (where delivery.status = 'unknown') as unknown,
      case when count(delivery.seconds) > 0 then jsonb_build_object(
        'minSeconds', min(delivery.seconds),
        'p50Seconds', percentile_cont(0.5) within group (order by delivery.seconds::double precision),
        'p95Seconds', percentile_cont(0.95) within group (order by delivery.seconds::double precision),
        'maxSeconds', max(delivery.seconds)
      ) end as distribution
    from (values ('merge'), ('deployment')) kind(name)
    left join delivery on delivery.kind = kind.name
    group by kind.name
  )
  select jsonb_build_object(
    'window', jsonb_build_object('from', p_from, 'to', p_to, 'deploymentEnvironment', p_environment),
    'metricRevisions', jsonb_build_object('workflow_flow', 2, 'request_to_merge', 1, 'request_to_deployment', 1),
    'coverage', jsonb_build_object(
      'lifecycleFrom', coverage.lifecycle_from,
      'pullRequestsFrom', coverage.pull_requests_from,
      'deploymentsFrom', coverage.deployments_from,
      'lifecycleWindowCovered', coalesce(p_from >= coverage.lifecycle_from and p_to <= statement_timestamp(), false),
      'deploymentProviderCompleteness', 'unknown',
      'openRequests', (
        select jsonb_object_agg(phases.phase, coalesce(open_requests.sessions, 0))
        from phases left join open_requests using (phase)
      ),
      -- Sessions created in the window with no retained creation observation:
      -- they predate lifecycle recording, so no phase can be placed.
      'unplacedSessions', (
        select count(*) from internal.factory_flow_projection_sessions request
        join public.sessions session on (session.id, session.workspace_id, session.factory_id) =
          (request.session_id, request.workspace_id, request.factory_id)
        where (request.workspace_id, request.factory_id) = (p_workspace_id, p_factory_id)
          and request.requested_at is null
          and session.created_at >= p_from and session.created_at < p_to
      )
    ),
    'freshness', jsonb_build_object(
      'status', case when watermark.status = 'failed' then 'failed'
        when exists (
          select 1 from internal.factory_flow_projection_dirty_sessions dirty
          where (dirty.workspace_id, dirty.factory_id) = (p_workspace_id, p_factory_id)
        ) then 'building'
        else coalesce(watermark.status, 'unavailable') end,
      'lastSuccessAt', watermark.last_success_at,
      'sourceSnapshotAt', watermark.source_snapshot_at,
      'evaluatedAt', statement_timestamp()
    ),
    'flow', (
      select jsonb_object_agg(phases.phase, jsonb_build_object(
        'seconds', coalesce(flow.seconds, 0), 'segments', coalesce(flow.segments, 0),
        'sessions', coalesce(flow.sessions, 0)
      ))
      from phases left join flow using (phase)
    )
  ) || (
    select jsonb_object_agg(distributions.name, to_jsonb(distributions) - 'name')
    from distributions
  ) into summary
  from coverage
  left join internal.factory_outcome_projection_watermarks watermark on
    (watermark.workspace_id, watermark.factory_id, watermark.metric_key, watermark.metric_revision) =
    (p_workspace_id, p_factory_id, 'workflow_flow', 2);
  return summary;
end;
$function$;
