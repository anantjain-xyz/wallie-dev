-- Migration: connector_authority_recovery
--
-- Keep connector deliveries and credentials consistent when an installation or
-- mapping changes while work is in flight, and announce every completion of a
-- Linear session. Signatures, grants and trigger bindings are unchanged.
--
-- * `resolve_slack_connector_delivery` reserves a new review target when the
--   installation or mapping changed after a send that made no write.
-- * `settle_connector_outbound_delivery` fences the installation generation only
--   when the attempt's authority is still live.
-- * `revoke_slack_connector_installations` checks the credential again after it
--   locks the installation, so an older event cannot clear a newer token.
-- * `capture_linear_connector_notice` keys the approved outcome by artifact.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.resolve_slack_connector_delivery(p_delivery_id uuid, p_lease_id uuid)
 RETURNS TABLE(session_id uuid, session_number integer, workspace_slug text, team_id text, app_id text, bot_user_id text, channel_id text, thread_ts text, encrypted_token text, original_write_authorized_at timestamp with time zone, deadline_at timestamp with time zone, action_target_id uuid, review_revision bigint, previous_correlation_id uuid, superseded boolean, review_paused boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '100ms'
AS $function$
declare
  delivery internal.connector_outbound_deliveries;
  attempt internal.connector_outbound_attempts;
  authority record;
  source public.session_conversation_sources;
  target public.sessions;
  installation internal.connector_installations;
  credential internal.slack_connector_credentials;
  association internal.slack_connector_notice_actions;
  action_target internal.slack_review_targets;
  new_action_target_id uuid;
  current_revision bigint;
  pending_clarification_id uuid;
  previous_write timestamptz;
  notice_kind text;
  obsolete boolean := false;
  stale boolean := false;
  paused boolean := false;
  can_reserve boolean := false;
begin
  perform internal.assert_checkpoint_publication_service();
  select queued.* into delivery from internal.connector_outbound_deliveries queued
  where (queued.id, queued.lease_id, queued.provider) = (p_delivery_id, p_lease_id, 'slack')
    and queued.lease_expires_at > clock_timestamp() for share;
  if not found then return; end if;
  select recorded.* into attempt from internal.connector_outbound_attempts recorded
  where (recorded.lease_id, recorded.delivery_id) = (p_lease_id, p_delivery_id)
    and recorded.authorized_at is not null and recorded.settled_at is null;
  if not found then return; end if;

  select * into authority from internal.lock_connector_outbound_authority(delivery);
  if not found or (authority.installation_generation, authority.mapping_revision) is distinct from
    (attempt.installation_generation, attempt.mapping_revision) or delivery.lease_expires_at <= clock_timestamp()
  then return; end if;

  select bound.* into source from public.session_conversation_sources bound
  where (bound.id, bound.session_id, bound.workspace_id, bound.factory_id, bound.provider, bound.source_namespace) =
    (delivery.source_id, delivery.session_id, delivery.workspace_id, delivery.factory_id, 'slack', delivery.resource_id::text);
  if not found or exists (
    select 1 from internal.slack_connector_message_versions deleted
    where (deleted.resource_id, deleted.message_ts, deleted.deleted) = (delivery.resource_id, source.external_thread_id, true)
  ) then return; end if;
  select session.* into strict target from public.sessions session
  where (session.workspace_id, session.factory_id, session.id) = (source.workspace_id, source.factory_id, source.session_id);
  select installed.* into strict installation from internal.connector_installations installed
  where (installed.workspace_id, installed.id, installed.provider) = (delivery.workspace_id, delivery.installation_id, 'slack');
  select token.* into credential from internal.slack_connector_credentials token
  where (token.installation_id, token.credential_id) = (installation.id, authority.credential_ref)
    and token.encrypted_token is not null;
  if not found then return; end if;

  notice_kind := delivery.content->>'kind';
  if notice_kind in ('review_ready', 'clarification') then
    select notice.* into association from internal.slack_connector_notice_actions notice where notice.delivery_id = delivery.id;
    if found then
      select stored.* into strict action_target from internal.slack_review_targets stored where stored.id = association.target_id;
    end if;
    select question.id into pending_clarification_id from public.session_specification_clarifications question
    where (question.workspace_id, question.factory_id, question.session_id, question.artifact_id, question.status) =
      (target.workspace_id, target.factory_id, target.id, target.current_artifact_id, 'pending');
    obsolete := target.phase_status <> 'awaiting_review'
      or (target.current_artifact_id::text, target.current_stage_id::text, target.current_artifact_version::text) is distinct from
        (delivery.content#>>'{reviewTarget,artifactId}', delivery.content#>>'{reviewTarget,stageId}',
          delivery.content#>>'{reviewTarget,artifactVersion}')
      or pending_clarification_id::text is distinct from (delivery.content#>>'{reviewTarget,clarificationId}');
    paused := target.archived_at is not null and not obsolete;
    if paused and attempt.operation = 'sending' and not attempt.slack_review_paused then
      -- Retain the pause on the exact lease even if the user restores the review
      -- before a definite no-write result returns.
      update internal.connector_outbound_attempts recorded set slack_review_paused = true
      where (recorded.lease_id, recorded.delivery_id) = (attempt.lease_id, delivery.id);
    end if;
    if action_target.id is not null then
      current_revision := action_target.review_revision;
      -- A target is bound to the authority it was reserved under. A reconnect or
      -- mapping edit retires that target, but not the review it was reserved for.
      stale := (authority.installation_generation, authority.mapping_revision) is distinct from
        (action_target.installation_generation, action_target.mapping_revision);
    end if;

    if not paused and not obsolete and attempt.operation = 'sending' and not delivery.uncertain then
      -- A safe new attempt must reserve its target even when the review revision stayed the same.
      -- Subsequent checks in that lease must keep the exact action already rendered for its write.
      can_reserve := action_target.id is null or (
        association.reserving_lease_id <> attempt.lease_id and action_target.card_message_ts is null
        and exists (select 1 from internal.connector_outbound_attempts prior
          where (prior.delivery_id, prior.lease_id, prior.operation) =
            (delivery.id, association.reserving_lease_id, 'sending')
            and prior.result in ('not_sent', 'rate_limited', 'credential_unavailable'))
        and not exists (select 1 from internal.connector_outbound_attempts prior
          where prior.delivery_id = delivery.id and prior.operation = 'sending' and prior.result = 'uncertain'));
      if can_reserve then
        new_action_target_id := action_target.id;
        if stale or current_revision is distinct from target.artifact_review_revision then
          current_revision := target.artifact_review_revision;
          new_action_target_id := public.create_slack_review_target(delivery.workspace_id, delivery.factory_id,
            delivery.resource_id, target.id, target.current_stage_id, target.current_artifact_id,
            target.current_artifact_version, current_revision, pending_clarification_id);
          stale := false;
        end if;
        insert into internal.slack_connector_notice_actions as notice (delivery_id, target_id, reserving_lease_id)
          values (delivery.id, new_action_target_id, attempt.lease_id)
          on conflict (delivery_id) do update set target_id = excluded.target_id, reserving_lease_id = excluded.reserving_lease_id
          where notice.reserving_lease_id = association.reserving_lease_id;
        if not found then return; end if;
      end if;
    end if;
    obsolete := obsolete or stale or (current_revision is not null and current_revision is distinct from target.artifact_review_revision);
  end if;

  if attempt.operation = 'observing' then
    select max(recorded.authorized_at) into previous_write from internal.connector_outbound_attempts recorded
    where recorded.delivery_id = delivery.id and recorded.operation = 'sending' and recorded.result = 'uncertain';
    if previous_write is null then return; end if;
  else
    previous_write := attempt.authorized_at;
  end if;

  return query select target.id, target.number, workspace.slug,
    installation.external_tenant_id, installation.external_installation_id, credential.bot_user_id,
    authority.external_resource_id, source.external_thread_id, credential.encrypted_token,
    previous_write, delivery.deadline_at, coalesce(new_action_target_id, action_target.id), current_revision,
    delivery.edited_delivery_id, obsolete, paused
  from public.workspaces workspace where workspace.id = target.workspace_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.settle_connector_outbound_delivery(p_delivery_id uuid, p_lease_id uuid, p_result connector_outbound_result, p_provider_reply_id text DEFAULT NULL::text, p_retry_after_seconds integer DEFAULT NULL::integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target internal.connector_outbound_deliveries;
  attempt internal.connector_outbound_attempts;
  target_status public.connector_outbound_status;
  now_at timestamptz;
  retry_at timestamptz;
begin
  select delivery.* into target from internal.connector_outbound_deliveries delivery
  where (delivery.id, delivery.lease_id) = (p_delivery_id, p_lease_id)
    and delivery.lease_expires_at > clock_timestamp() for update;
  now_at := clock_timestamp();
  if not found or target.lease_expires_at <= now_at then return false; end if;
  select recorded.* into attempt from internal.connector_outbound_attempts recorded
  where recorded.lease_id = p_lease_id and recorded.authorized_at is not null and recorded.settled_at is null;
  if not found then return false; end if;
  if (p_result in ('sent', 'found')) is distinct from (p_provider_reply_id is not null)
    or (p_result <> 'rate_limited' and p_retry_after_seconds is not null)
    or (p_provider_reply_id is not null
      and (length(p_provider_reply_id) not between 1 and 256 or p_provider_reply_id ~ '[[:space:][:cntrl:]]'))
    or (p_provider_reply_id is not null and target.edit_target is not null and p_provider_reply_id <> target.edit_target)
    or (case target.status
      when 'sending' then p_result in ('sent', 'not_sent', 'uncertain', 'rate_limited', 'credential_unavailable', 'rejected')
      when 'observing' then p_result in ('found', 'absent', 'inconclusive', 'rate_limited', 'credential_unavailable')
      else false end) is not true then
    raise exception 'Connector delivery settlement does not match its attempt.' using errcode = '22023';
  end if;

  target_status := case p_result
    when 'sent' then 'delivered' when 'found' then 'delivered' when 'rejected' then 'failed'
    when 'credential_unavailable' then 'blocked'
    when 'uncertain' then 'unknown' when 'inconclusive' then 'unknown'
    when 'absent' then 'queued'
    else case when target.uncertain then 'unknown' else 'queued' end
  end;
  if p_result = 'rate_limited' then
    retry_at := now_at + make_interval(secs => greatest(1, least(coalesce(p_retry_after_seconds, 30), 3600)));
    insert into internal.connector_outbound_cooldowns as cooldown (installation_id, retry_at)
    values (target.installation_id, retry_at) on conflict (installation_id) do update
      set retry_at = greatest(cooldown.retry_at, excluded.retry_at);
  elsif target_status in ('queued', 'unknown', 'blocked') then
    retry_at := now_at + make_interval(secs => 15 * (2 ^ least(
      case when target.status = 'observing' then target.observation_attempts else target.send_attempts end, 6))::integer);
  end if;
  update internal.connector_outbound_attempts recorded set settled_at = now_at, result = p_result
  where recorded.lease_id = p_lease_id;
  update internal.connector_outbound_deliveries delivery
  set status = target_status, last_result = p_result, provider_reply_id = p_provider_reply_id,
    uncertain = target_status = 'unknown' or (target_status = 'blocked' and target.uncertain),
    lease_id = null, lease_expires_at = null,
    next_action_at = case when retry_at is not null then least(target.deadline_at, retry_at) end,
    -- Adapters also report unavailable credentials when the authority changed during the
    -- attempt. Fence the generation only if that authority is still live, so that the
    -- provider must have rejected it. The plain read cannot fail this settlement on a lock.
    blocked_generation = case when target_status = 'blocked' and exists (
      select 1 from public.read_connector_subscription(target.workspace_id, target.factory_id, target.resource_id) live
      where (live.installation_id, live.installation_generation, live.mapping_revision) =
        (target.installation_id, attempt.installation_generation, attempt.mapping_revision)
    ) then attempt.installation_generation end
  where delivery.id = target.id;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_slack_connector_installations(p_team_id text, p_app_id text, p_bot_user_ids text[] DEFAULT NULL::text[], p_event_time timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  installation internal.connector_installations;
  revoked integer := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_team_id is null or p_team_id !~ '^T[A-Z0-9]{2,63}$' or p_app_id is null or p_app_id !~ '^A[A-Z0-9]{2,63}$'
    or (p_bot_user_ids is not null and (cardinality(p_bot_user_ids) > 64
      or exists (select 1 from unnest(p_bot_user_ids) bot where bot is null or bot !~ '^[UW][A-Z0-9]{2,63}$'))) then
    raise exception 'Invalid Slack revocation.' using errcode = '22023';
  end if;

  -- Every workspace's row for the team and app, in a stable order.
  for installation in
    select target.* from internal.connector_installations target
    where (target.provider, target.external_tenant_id, target.external_installation_id) = ('slack', p_team_id, p_app_id)
      and target.disconnected_at is null
      and (p_bot_user_ids is null or exists (
        select 1 from internal.slack_connector_credentials credential
        where credential.installation_id = target.id and credential.bot_user_id = any(p_bot_user_ids)
      ))
      -- A retried or late event must not revoke a token stored after it was sent.
      and (p_event_time is null or not exists (
        select 1 from internal.slack_connector_credentials credential
        where credential.installation_id = target.id and credential.configured_at >= p_event_time
      ))
    order by target.id
    for update of target
  loop
    -- The query above may have waited for a reauthorization and read the credential from
    -- before it. Read it again under the installation lock, which serializes every writer.
    continue when exists (
      select 1 from internal.slack_connector_credentials credential
      where credential.installation_id = installation.id
        and (credential.configured_at >= p_event_time or credential.bot_user_id <> all(p_bot_user_ids))
    );
    update internal.slack_connector_credentials credential
    set credential_id = null, encrypted_token = null
    where credential.installation_id = installation.id;
    update internal.connector_installations target
    set generation = target.generation + 1, legacy_credential_id = null, linear_material_revision = null,
      disconnected_at = clock_timestamp(), updated_at = clock_timestamp()
    where target.id = installation.id;
    revoked := revoked + 1;
  end loop;
  return revoked;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.capture_linear_connector_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target public.sessions;
  artifact public.session_artifacts;
begin
  if tg_table_name = 'linear_issue_discovery_receipts' then
    select session.* into target from public.sessions session where session.id = new.session_id;
    if found then
      perform internal.queue_linear_connector_notice(target, 'linear:accepted', 'progress',
        'Wallie accepted this request.');
    end if;
    return new;
  end if;

  if new.phase_status = 'awaiting_review' and new.archived_at is null then
    select current_artifact.* into artifact from public.session_artifacts current_artifact
    where (current_artifact.id, current_artifact.session_id, current_artifact.workspace_id,
      current_artifact.stage_id, current_artifact.version) =
      (new.current_artifact_id, new.id, new.workspace_id, new.current_stage_id, new.current_artifact_version);
    if found then
      perform internal.queue_linear_connector_notice(new, 'linear:review:' || artifact.id::text, 'review_ready',
        'Wallie published an artifact for review.', artifact);
    end if;
  elsif new.phase_status = 'approved' and old.phase_status is distinct from new.phase_status then
    -- Linear Rework can run an approved session again, so each approved artifact has its own
    -- outcome. A session can also reach approved without a current artifact.
    perform internal.queue_linear_connector_notice(new,
      'linear:approved' || coalesce(':' || new.current_artifact_id::text, ''), 'outcome',
      'Wallie completed this session. The final stage was approved.');
  elsif new.phase_status = 'rejected' and new.execution_exhaustion_code is not null then
    perform internal.queue_linear_connector_notice(new, 'linear:budget-exhausted', 'outcome',
      'Wallie stopped work because of the session execution budget.');
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.queue_linear_connector_notice(p_session sessions, p_key text, p_kind text, p_body text, p_artifact session_artifacts DEFAULT NULL::session_artifacts)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  context record;
  notice_id uuid;
  now_at timestamptz := clock_timestamp();
begin
  select admitted.issue_id, admitted.origin_span_id, admitted.source_event, source.id as source_id,
    resource.id as resource_id, resource.installation_id, policy.revision, policy.mapping_revision,
    policy.comments_enabled, policy.status_team_id, policy.status_from_state_id, policy.status_to_state_id,
    workspace.slug into context
  from internal.linear_issue_discovery_receipts admitted
  join public.session_conversation_sources source
    on (source.session_id, source.id, source.workspace_id, source.factory_id, source.provider, source.source_namespace,
      source.external_thread_id) = (admitted.session_id, admitted.source_id, admitted.workspace_id, admitted.factory_id,
      'linear', admitted.resource_id::text, admitted.issue_id::text)
  join public.factory_connector_resources resource
    on (resource.workspace_id, resource.factory_id, resource.id, resource.provider, resource.external_tenant_id) =
      (admitted.workspace_id, admitted.factory_id, admitted.resource_id, 'linear', admitted.external_tenant_id::text)
  join internal.linear_connector_outbound_policies policy
    on (policy.resource_id, policy.mapping_revision) = (resource.id, resource.current_revision)
  join public.workspaces workspace on workspace.id = admitted.workspace_id
  where (admitted.session_id, admitted.workspace_id, admitted.factory_id) = (p_session.id, p_session.workspace_id, p_session.factory_id)
    and workspace.deletion_requested_at is null;
  if not found then return; end if;

  if context.comments_enabled then
    insert into internal.connector_outbound_deliveries (
      workspace_id, factory_id, resource_id, installation_id, session_id, source_id,
      provider, logical_key, operation, content, deadline_at, next_action_at
    ) values (
      p_session.workspace_id, p_session.factory_id, context.resource_id, context.installation_id, p_session.id, context.source_id,
      'linear', p_key, 'reply', jsonb_build_object('kind', p_kind, 'body', p_body, 'sessionId', p_session.id,
        'workspaceSlug', context.slug, 'sessionNumber', p_session.number)
        || case when p_artifact.id is null then '{}'::jsonb
          else jsonb_build_object('reviewTarget', jsonb_build_object('stageId', p_artifact.stage_id,
            'stageSlug', p_artifact.stage_slug, 'artifactId', p_artifact.id, 'artifactVersion', p_artifact.version,
            'reviewRevision', p_session.artifact_review_revision, 'clarificationId', null)) end,
      now_at + interval '24 hours', now_at
    )
    on conflict (workspace_id, factory_id, resource_id, source_id, logical_key) do nothing
    returning id into notice_id;
    if found then
      insert into internal.linear_connector_notice_targets(delivery_id, policy_revision, mapping_revision,
        kind, expected_phase, artifact_id)
      values (notice_id, context.revision, context.mapping_revision, p_kind, p_session.phase_status, p_artifact.id);
    end if;
  end if;

  -- The status transition starts from the original Linear state, so it is queued at most once.
  if starts_with(p_key, 'linear:approved') and context.origin_span_id is not null and context.status_team_id is not null
    and (context.source_event->>'teamId', context.source_event->>'stateId') =
      (context.status_team_id::text, context.status_from_state_id::text) then
    insert into internal.connector_outbound_deliveries (
      workspace_id, factory_id, resource_id, installation_id, session_id, source_id,
      provider, logical_key, operation, content, deadline_at, next_action_at
    ) values (
      p_session.workspace_id, p_session.factory_id, context.resource_id, context.installation_id, p_session.id, context.source_id,
      'linear', 'linear:approved-status', 'linear_status',
      jsonb_build_object('kind', 'linear_status', 'policyRevision', context.revision), now_at + interval '24 hours', now_at
    )
    on conflict (workspace_id, factory_id, resource_id, source_id, logical_key) do nothing
    returning id into notice_id;
    if found then
      insert into internal.linear_connector_notice_targets(delivery_id, policy_revision, mapping_revision,
        kind, expected_phase, from_state_id, to_state_id)
      values (notice_id, context.revision, context.mapping_revision, 'linear_status', p_session.phase_status,
        context.status_from_state_id, context.status_to_state_id);
    end if;
  end if;
end;
$function$;
