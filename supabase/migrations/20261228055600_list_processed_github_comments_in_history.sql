-- Migration: list_processed_github_comments_in_history
--
-- A GitHub comment that Wallie processed at once left only a receipt in
-- `internal.github_connector_comment_deliveries`. The connector history reads
-- `internal.github_connector_comment_retries`, so it listed a comment only when
-- a busy lock had delayed it.
--
-- `public.ingest_github_connector_comment` now stores the issue or pull request
-- and the arrival time with the receipt, and
-- `public.list_factory_connector_deliveries` lists receipts as settled comments,
-- one row per delivery. The history keeps its fields and values, so deployed web
-- code can read it. Both bodies are otherwise unchanged.
--
-- Receipts written earlier have no time, so they stay out of the history until
-- the next migration restores the ones it can identify.

set lock_timeout = '5s';

alter table internal.github_connector_comment_deliveries
  add column recorded_at timestamptz,
  add column source_kind text,
  add column source_number integer;
-- A separate default leaves receipts written earlier without a time.
alter table internal.github_connector_comment_deliveries
  alter column recorded_at set default clock_timestamp();

comment on column internal.github_connector_comment_deliveries.recorded_at is
  'When the delivery first arrived. Null for a receipt written before this column whose time is unknown.';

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

  -- A deferred comment keeps the time it first arrived.
  insert into internal.github_connector_comment_deliveries(resource_id, delivery_id, input_hash, result,
    source_kind, source_number, recorded_at)
  values (resource.id, p_delivery_id, input_hash, result, p_source_kind, p_source_number,
    coalesce(queued.recorded_at, clock_timestamp()));
  return jsonb_build_object('status', result, 'sessionId', target.id, 'replayed', false);
end;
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
        and not (deferred.status = 'failed' and exists (
          select 1 from internal.github_connector_comment_deliveries receipt
          where (receipt.resource_id, receipt.delivery_id) = (deferred.resource_id, deferred.delivery_id)
            and receipt.recorded_at is not null))
      union all
      -- One row per delivery: its retry says more, unless the retry failed and a
      -- redelivery was processed afterwards.
      select receipt.delivery_id, 'github_comment', 'settled', receipt.result, receipt.recorded_at,
        null::timestamptz, null::timestamptz, 0, 0, false, null::uuid, null::text,
        case receipt.source_kind when 'pull_request' then 'PR #' else 'Issue #' end || receipt.source_number::text
      from internal.github_connector_comment_deliveries receipt
      where p_lane <> 'outbound' and resource.provider = 'github'
        and receipt.resource_id = p_resource_id and receipt.recorded_at is not null
        and not exists (
          select 1 from internal.github_connector_comment_retries retried
          where (retried.resource_id, retried.delivery_id) = (receipt.resource_id, receipt.delivery_id)
            and retried.status <> 'failed')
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
