-- Migration: report_linear_discovery_paused_by_release
--
-- A Linear discovery configuration pins the factory definition it was saved
-- with, and `public.commit_linear_issue_discovery_page` refuses every page once
-- another definition is active. Both readers looked only at the saved switch, so
-- after a release discovery started no sessions while:
--
-- * `public.read_linear_issue_discovery_config` still reported it as enabled;
-- * `public.list_factory_connector_deliveries` reported each refused page as a
--   result Wallie could not save.
--
-- Both now report discovery as off until it is saved with the active definition,
-- like the GitHub request rules in 20261225101000. Going back to the pinned
-- definition turns it on again. The pin itself is unchanged: a manager still
-- confirms a new definition by saving. The saved switch stays as it was.
--
-- The answers keep their fields and values, so web code deployed before this
-- migration can read them. The bodies are otherwise unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.read_linear_issue_discovery_config(p_workspace_id uuid, p_factory_id uuid, p_resource_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'revision', coalesce(config.revision, 0), 'mappingRevision', resource.current_revision,
    'enabled', coalesce(config.enabled and config.definition_digest =
      (select base.digest from internal.factory_workflow_authoring_base(p_workspace_id, p_factory_id) base), false),
    'stateIds', coalesce(config.state_ids, '{}'),
    'labelId', config.label_id, 'serviceActorId', config.service_actor_id
  )
  from public.factory_connector_resources resource
  left join internal.linear_issue_discovery_config config on config.resource_id = resource.id
  where (resource.workspace_id, resource.factory_id, resource.id, resource.provider) =
    (p_workspace_id, p_factory_id, p_resource_id, 'linear'::public.connector_provider)
    and auth.uid() is not null and internal.can_manage_factory(p_workspace_id, p_factory_id)
$$;

CREATE OR REPLACE FUNCTION public.list_factory_connector_deliveries(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_resource_id uuid, p_lane text DEFAULT 'all'::text, p_limit integer DEFAULT 25, p_before_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_kind text DEFAULT NULL::text, p_before_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  resource public.factory_connector_resources;
  linear_discovery jsonb;
  now_at timestamptz := clock_timestamp();
begin
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  if p_lane is null or p_lane not in ('all','ingress','outbound') or p_limit is null or p_limit not between 1 and 50
    or num_nonnulls(p_before_at,p_before_kind,p_before_id) not in (0, 3)
    or (p_before_at is not null and (not isfinite(p_before_at)
      or p_before_kind not in ('github_admission','github_comment','linear_intake','slack_ingress','outbound'))) then
    raise exception 'Invalid connector delivery pagination.' using errcode = '22023';
  end if;

  select mapped.* into resource from public.factory_connector_resources mapped
  where (mapped.workspace_id, mapped.factory_id, mapped.id) = (p_workspace_id, p_factory_id, p_resource_id);
  if not found then raise exception 'Connector resource is unavailable.' using errcode = 'P0002'; end if;

  if resource.provider = 'linear' then
    select jsonb_build_object('status', case when not running.enabled then 'disabled'
        when subscription.installation_id is null then 'unavailable'
        when cooldown.retry_at is not null then 'rate_limited'
        when failure.recorded_at is not null then 'failed' else 'scheduled' end,
      'nextScanAt', case when running.enabled then config.next_scan_at end, 'retryAt', cooldown.retry_at,
      'lastFailureAt', failure.recorded_at, 'lastFailureReason', failure.reason)
    into linear_discovery
    from (values (p_resource_id)) selected(resource_id)
    left join internal.linear_issue_discovery_config config on config.resource_id = selected.resource_id
    cross join lateral (
      select coalesce(config.enabled and config.definition_digest =
        (select base.digest from internal.factory_workflow_authoring_base(p_workspace_id, p_factory_id) base), false)
    ) running(enabled)
    left join lateral public.read_connector_subscription(p_workspace_id, p_factory_id, p_resource_id, 'linear-discovery')
      subscription on running.enabled
    left join internal.linear_issue_discovery_cooldowns cooldown
      on (cooldown.workspace_id, cooldown.credential_ref, cooldown.credential_material_revision) =
        (p_workspace_id, subscription.credential_ref, subscription.credential_material_revision)
        and cooldown.retry_at > now_at
    left join internal.linear_issue_discovery_failures failure
      on (failure.workspace_id, failure.factory_id, failure.resource_id, failure.config_revision,
        failure.installation_generation, failure.mapping_revision, failure.credential_ref,
        failure.credential_material_revision, failure.cursor_generation) =
        (p_workspace_id, p_factory_id, p_resource_id, config.revision, subscription.installation_generation,
          subscription.mapping_revision, subscription.credential_ref, subscription.credential_material_revision,
          subscription.cursor_generation);
  end if;

  return (
    with records(id, kind, status, reason, recorded_at, next_attempt_at, deadline_at, attempts,
      observation_attempts, uncertain, session_id, operation, source_reference) as (
      select delivery.delivery_id, 'github_admission', delivery.disposition,
        case when delivery.disposition = 'denied' and delivery.snapshot->>'senderKind' <> 'human' then 'actor_not_allowed'
          when delivery.disposition = 'denied' then 'admission_denied' else delivery.disposition end,
        delivery.recorded_at, null::timestamptz, null::timestamptz, 0, 0, false, delivery.session_id, null::text,
        case delivery.source_kind when 'pull_request' then 'PR #' else 'Issue #' end || delivery.source_number::text
      from internal.github_connector_work_deliveries delivery
      where p_lane <> 'outbound' and resource.provider = 'github'
        and (delivery.workspace_id, delivery.factory_id, delivery.resource_id) = (p_workspace_id, p_factory_id, p_resource_id)
      union all
      select deferred.delivery_id, 'github_comment', deferred.status,
        case when deferred.status = 'failed' and deferred.attempt_count >= 8 then 'attempt_limit'
          when deferred.status = 'failed' and (deferred.settled_at < deferred.deadline_at
            or deferred.last_sqlstate not in ('55P03','40P01','40001')) then 'processing_failed'
          when deferred.status = 'failed' or (deferred.status = 'pending' and deferred.deadline_at <= now_at) then 'expired'
          when deferred.status = 'pending' and deferred.last_sqlstate in ('55P03','40P01','40001') then 'contention'
          else coalesce(deferred.result,'retry_pending') end,
        deferred.recorded_at, deferred.next_attempt_at, deferred.deadline_at, deferred.attempt_count, 0, false,
        null::uuid, null::text,
        case deferred.source_kind when 'pull_request' then 'PR #' else 'Issue #' end || deferred.source_number::text
      from internal.github_connector_comment_retries deferred
      where p_lane <> 'outbound' and resource.provider = 'github'
        and (deferred.workspace_id, deferred.factory_id, deferred.resource_id) = (p_workspace_id, p_factory_id, p_resource_id)
      union all
      select receipt.issue_id, 'linear_intake', 'admitted', 'admitted', receipt.recorded_at,
        null::timestamptz, null::timestamptz, 0, 0, false, receipt.session_id, null::text,
        case when source.label ~ '^[A-Z][A-Z0-9]*-[0-9]+$' then source.label end
      from internal.linear_issue_discovery_receipts receipt
      join public.session_conversation_sources source on (source.session_id, source.id) = (receipt.session_id, receipt.source_id)
      where p_lane <> 'outbound' and resource.provider = 'linear'
        and (receipt.workspace_id, receipt.factory_id, receipt.resource_id) = (p_workspace_id, p_factory_id, p_resource_id)
      union all
      select event.id, 'slack_ingress',
        case when event.result is null then 'pending'
          when event.result in ('actor_denied','membership_denied','authority_unavailable') then 'denied'
          when event.result in ('expired','attempt_limit') then 'failed'
          when event.result in ('appended','ignored') then 'settled'
          else event.result end,
        case when event.result is null and event.deadline_at <= now_at then 'expired'
          when event.result is null then 'retry_pending'
          when event.result = 'actor_denied' then 'actor_not_allowed'
          when event.result = 'authority_unavailable' then 'credential_unavailable'
          else event.result end,
        event.recorded_at, event.next_attempt_at, event.deadline_at, event.attempt_count, 0, false,
        event.session_id, null::text, null::text
      from internal.slack_connector_event_receipts event
      where p_lane <> 'outbound' and resource.provider = 'slack'
        and (event.workspace_id, event.factory_id, event.resource_id) = (p_workspace_id, p_factory_id, p_resource_id)
      union all
      select delivery.id, 'outbound', delivery.status::text,
        case when delivery.status = 'failed' and delivery.last_result = 'rejected' then 'rejected'
          when delivery.status not in ('delivered','sending','observing')
            and (case when delivery.uncertain then delivery.observation_attempts >= 8 else delivery.send_attempts >= 6 end)
            then 'attempt_limit'
          when delivery.status not in ('delivered','sending','observing') and delivery.deadline_at <= now_at then 'expired'
          else coalesce(delivery.last_result::text, delivery.status::text) end,
        delivery.created_at, delivery.next_action_at, delivery.deadline_at,
        delivery.send_attempts, delivery.observation_attempts, delivery.uncertain, delivery.session_id,
        delivery.operation::text, null::text
      from internal.connector_outbound_deliveries delivery
      where p_lane <> 'ingress'
        and (delivery.workspace_id, delivery.factory_id, delivery.resource_id) = (p_workspace_id, p_factory_id, p_resource_id)
    ), bounded as materialized (
      select * from records
      where p_before_at is null or (recorded_at, kind, id) < (p_before_at,p_before_kind,p_before_id)
      order by recorded_at desc, kind desc, id desc limit p_limit + 1
    ), page as (
      select * from bounded order by recorded_at desc, kind desc, id desc limit p_limit
    )
    select jsonb_build_object(
      'linearDiscovery', linear_discovery,
      'deliveries', coalesce((
        select jsonb_agg(jsonb_build_object('id', item.id, 'kind', item.kind, 'status', item.status,
          'reason', item.reason, 'recordedAt', item.recorded_at, 'nextAttemptAt', item.next_attempt_at,
          'deadlineAt', item.deadline_at, 'attempts', item.attempts, 'observationAttempts', item.observation_attempts,
          'uncertain', item.uncertain, 'sessionId', item.session_id, 'sessionNumber', session.number, 'operation', item.operation,
          'sourceReference', item.source_reference, 'canRetry',
          case item.kind
            when 'github_comment' then internal.can_retry_github_connector_comment(deferred, now_at)
            when 'outbound' then internal.can_retry_connector_outbound_delivery(outbound, now_at)
            else false end)
          order by item.recorded_at desc, item.kind desc, item.id desc)
        from page item
        left join public.sessions session on (session.id, session.workspace_id, session.factory_id) =
          (item.session_id, p_workspace_id, p_factory_id)
        left join internal.github_connector_comment_retries deferred on item.kind = 'github_comment'
          and (deferred.resource_id, deferred.delivery_id) = (p_resource_id, item.id)
        left join internal.connector_outbound_deliveries outbound on item.kind = 'outbound'
          and (outbound.resource_id, outbound.id) = (p_resource_id, item.id)
      ), '[]'::jsonb),
      'nextCursor', case when (select count(*) from bounded) > p_limit then (
        select jsonb_build_object('recordedAt', item.recorded_at, 'kind', item.kind, 'id', item.id)
        from page item order by item.recorded_at, item.kind, item.id limit 1
      ) end
    )
  );
end;
$_$;
