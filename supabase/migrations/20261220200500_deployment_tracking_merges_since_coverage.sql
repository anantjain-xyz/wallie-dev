-- Migration: deployment_tracking_merges_since_coverage
--
-- The deployment tracking read gains `trackedMergesInWindow`: the observed
-- canonical merges of the factory that landed in [from, to) at or after its
-- deployment coverage started. Data health warns when merges landed but no
-- deployment linked to them; it compared the period's whole merge count, so a
-- period that began before the factory's first deployment source warned about
-- merges that no deployment could ever link to. A merge only links when the
-- deployment is at or after it, and deployments are recorded only from the
-- coverage start, so only merges from that point can be expected to link.
-- Without an active source the count is 0.
--
-- Otherwise identical to 20261220200000_github_deployment_tracking.

set lock_timeout = '5s';

create or replace function public.get_factory_deployment_tracking_status(
  p_workspace_id uuid, p_factory_id uuid, p_from timestamptz, p_to timestamptz
) returns jsonb
language plpgsql stable security definer
set search_path to ''
as $$
declare
  coverage_from timestamptz;
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, null);
  coverage_from := internal.factory_deployment_coverage_from(p_workspace_id, p_factory_id, null);
  return jsonb_build_object(
    'connected', exists (
      select 1 from internal.factory_deployment_sources source
      where (source.workspace_id, source.factory_id) = (p_workspace_id, p_factory_id) and source.revoked_at is null
    ),
    'coverageFrom', coverage_from,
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
        -- greatest() ignores nulls: without coverage nothing is expected to link.
        and coverage_from is not null
        and merge.merged_at >= greatest(p_from, coverage_from)
        and merge.merged_at < p_to
    )
  );
end;
$$;

comment on function public.get_factory_deployment_tracking_status(uuid, uuid, timestamptz, timestamptz) is
  'Whether a factory records deployments, since when, how many successful (and merge-linked) deployments fall in [from, to), and how many merges landed in [from, to) since deployment coverage started.';
