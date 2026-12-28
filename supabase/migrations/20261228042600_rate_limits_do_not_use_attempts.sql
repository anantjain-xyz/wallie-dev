-- Migration: rate_limits_do_not_use_attempts
--
-- A provider rate limit was charged to the message that met it: six limits ended a
-- queued reply or a Slack mention, although the provider had only asked the whole
-- installation to wait. The settle functions now give that attempt back. The message's
-- deadline (24 hours for a reply, 15 minutes for a mention) bounds the wait.
--
-- The wait still grows with each limit in a row. The count moves from each worker
-- process to the cooldown rows, so every worker shares it. Signatures and grants are
-- unchanged, and a worker that still sends its own longer delay keeps working.

set lock_timeout = '5s';

-- Give back the attempts that earlier rate limits took from messages still waiting.
-- Only live rows have a next action, so this reads the small partial index. It runs
-- before the table change below, in the order the settle function locks the two tables.
update internal.connector_outbound_deliveries delivery set
  send_attempts = greatest(0, delivery.send_attempts - limited.sends),
  observation_attempts = greatest(0, delivery.observation_attempts - limited.observations)
from (
  select attempt.delivery_id,
    count(*) filter (where attempt.operation = 'sending')::integer as sends,
    count(*) filter (where attempt.operation = 'observing')::integer as observations
  from internal.connector_outbound_deliveries waiting
  join internal.connector_outbound_attempts attempt on attempt.delivery_id = waiting.id
  where waiting.next_action_at is not null
    and attempt.result = 'rate_limited' and attempt.authorized_at is not null
  group by attempt.delivery_id
) limited
where delivery.id = limited.delivery_id and delivery.next_action_at is not null;

alter table internal.connector_outbound_cooldowns add column limits_in_a_row integer not null default 0;
alter table internal.slack_connector_event_cooldowns add column limits_in_a_row integer not null default 0;

CREATE OR REPLACE FUNCTION public.settle_connector_outbound_delivery(p_delivery_id uuid, p_lease_id uuid, p_result public.connector_outbound_result, p_provider_reply_id text DEFAULT NULL::text, p_retry_after_seconds integer DEFAULT NULL::integer)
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
    -- Each further limit in a row waits at least 30 s longer, up to two minutes.
    insert into internal.connector_outbound_cooldowns as cooldown (installation_id, retry_at, limits_in_a_row)
    values (target.installation_id, retry_at, 1) on conflict (installation_id) do update
      set retry_at = greatest(cooldown.retry_at, excluded.retry_at,
          now_at + make_interval(secs => 30 * least(cooldown.limits_in_a_row, 4))),
        limits_in_a_row = cooldown.limits_in_a_row + 1
    returning cooldown.retry_at into retry_at;
    -- Messages held back by the cooldown become due when it ends. Let them go first,
    -- so a message that keeps being limited cannot hold up its installation.
    retry_at := retry_at + interval '1 millisecond';
  else
    if target_status in ('queued', 'unknown', 'blocked') then
      retry_at := now_at + make_interval(secs => 15 * (2 ^ least(
        case when target.status = 'observing' then target.observation_attempts else target.send_attempts end, 6))::integer);
    end if;
    update internal.connector_outbound_cooldowns cooldown set limits_in_a_row = 0
    where cooldown.installation_id = target.installation_id and cooldown.limits_in_a_row > 0;
  end if;
  update internal.connector_outbound_attempts recorded set settled_at = now_at, result = p_result
  where recorded.lease_id = p_lease_id;
  update internal.connector_outbound_deliveries delivery
  set status = target_status, last_result = p_result, provider_reply_id = p_provider_reply_id,
    uncertain = target_status = 'unknown' or (target_status = 'blocked' and target.uncertain),
    lease_id = null, lease_expires_at = null,
    -- The provider limited the installation, not this message. Give back the attempt that
    -- the authorization charged; the deadline bounds how long the message can wait.
    send_attempts = delivery.send_attempts
      - (p_result = 'rate_limited' and target.status = 'sending')::integer,
    observation_attempts = delivery.observation_attempts
      - (p_result = 'rate_limited' and target.status = 'observing')::integer,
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

CREATE OR REPLACE FUNCTION public.settle_slack_connector_event(p_queue_id uuid, p_lease_id uuid, p_result text, p_team_id text DEFAULT NULL::text, p_app_id text DEFAULT NULL::text, p_channel_id text DEFAULT NULL::text, p_bot_user_id text DEFAULT NULL::text, p_retry_after_seconds integer DEFAULT NULL::integer, p_rate_limited_method text DEFAULT NULL::text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET lock_timeout TO '2s'
    AS $$
declare
  pending internal.slack_connector_event_receipts;
  installation internal.connector_installations;
  live record;
  bot_user_id text;
  retry_at timestamptz;
  now_at timestamptz;
  outcome text;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_result is null or p_result not in ('verified', 'retry', 'rate_limited', 'unavailable')
    or (p_result = 'rate_limited') <> (p_rate_limited_method is not null)
    or p_rate_limited_method not in ('auth.test', 'conversations.info', 'users.conversations') then
    raise exception 'Invalid Slack connector event result.' using errcode = '22023';
  end if;
  select event.* into pending from internal.slack_connector_event_receipts event
  where (event.id, event.lease_id) = (p_queue_id, p_lease_id) and event.result is null;
  if not found then return 'stale'; end if;

  -- Parent fences precede the receipt row to avoid blocking a cascade with
  -- the worker holding its dependent row. Credential changes take this same installation fence.
  perform 1 from public.workspaces workspace where workspace.id = pending.workspace_id for share;
  perform 1 from public.factories factory
  where (factory.workspace_id, factory.id) = (pending.workspace_id, pending.factory_id) for share;
  select target.* into installation from internal.connector_installations target
  where (target.workspace_id, target.id) = (pending.workspace_id, pending.installation_id)
  for share;
  select event.* into pending from internal.slack_connector_event_receipts event
  where (event.id, event.lease_id) = (p_queue_id, p_lease_id) and event.result is null
    and event.lease_expires_at > clock_timestamp() for update;
  if not found then return 'stale'; end if;
  if pending.deadline_at <= clock_timestamp() then
    return internal.finish_slack_connector_event(pending.id, 'expired');
  end if;

  perform internal.lock_connector_authority(installation, pending.factory_id, pending.channel_id);
  select * into live from public.read_connector_subscription(pending.workspace_id, pending.factory_id, pending.resource_id);
  if pending.lease_expires_at <= clock_timestamp() then return 'stale'; end if;
  if not found or (live.installation_id, live.installation_generation, live.mapping_revision, live.credential_kind,
    installation.external_tenant_id, installation.external_installation_id) is distinct from
    (pending.installation_id, pending.installation_generation, pending.mapping_revision, 'slack_bot',
      pending.team_id, pending.app_id) then
    return internal.finish_slack_connector_event(pending.id, 'authority_unavailable');
  end if;
  if p_result in ('retry', 'rate_limited') then
    if p_result = 'rate_limited' then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        'slack-event-cooldown:' || pending.team_id || ':' || pending.app_id, 0));
      if pending.lease_expires_at <= clock_timestamp() then return 'stale'; end if;
    end if;
    now_at := clock_timestamp();
    retry_at := now_at + make_interval(secs => greatest(1, least(900, coalesce(p_retry_after_seconds, 5))));
    if p_result = 'rate_limited' then
      -- Each further limit in a row waits at least 30 s longer, up to two minutes. That added wait,
      -- never Slack's own, is cut so that one more attempt fits before the deadline. A limit
      -- reported while the cooldown runs belongs to the limit that started it.
      insert into internal.slack_connector_event_cooldowns as cooldown
        (team_id, app_id, method, installation_id, retry_at, limits_in_a_row)
      values (pending.team_id, pending.app_id, p_rate_limited_method, pending.installation_id, retry_at, 1)
      on conflict (team_id, app_id, method) do update
        set retry_at = greatest(cooldown.retry_at, excluded.retry_at, case when cooldown.retry_at <= now_at then
              least(now_at + make_interval(secs => 30 * least(cooldown.limits_in_a_row, 4)),
                pending.deadline_at - interval '10 seconds') end),
          limits_in_a_row = cooldown.limits_in_a_row + (cooldown.retry_at <= now_at)::integer,
          installation_id = excluded.installation_id
      returning cooldown.retry_at into retry_at;
    end if;
    if p_result = 'retry' and pending.attempt_count >= 6 then
      outcome := internal.finish_slack_connector_event(pending.id, 'attempt_limit');
    elsif retry_at >= pending.deadline_at then
      outcome := internal.finish_slack_connector_event(pending.id, 'expired');
    else
      -- Slack limited the app, not this mention. Give back the attempt that the claim charged.
      update internal.slack_connector_event_receipts event set lease_id = null, lease_expires_at = null,
        next_attempt_at = retry_at, attempt_count = event.attempt_count - (p_result = 'rate_limited')::integer
      where event.id = pending.id;
      outcome := 'retry';
    end if;
    if p_result = 'rate_limited' then return outcome; end if;
  elsif p_result = 'unavailable' then
    outcome := internal.finish_slack_connector_event(pending.id, 'membership_denied');
  else
    select credential.bot_user_id into bot_user_id from internal.slack_connector_credentials credential
    where (credential.installation_id, credential.credential_id) = (pending.installation_id, live.credential_ref);
    if (p_team_id, p_app_id, p_channel_id, p_bot_user_id) is distinct from
      (pending.team_id, pending.app_id, pending.channel_id, bot_user_id) then
      outcome := internal.finish_slack_connector_event(pending.id, 'membership_denied');
    else
      outcome := internal.apply_verified_slack_connector_event(pending, bot_user_id);
    end if;
  end if;

  -- Slack stopped limiting this app, so the next limit waits only Slack's own delay again. An
  -- answer that arrives while a method cools down may come from a call made before its limit.
  -- This comes last, so that no other lock is awaited while these shared rows are held.
  update internal.slack_connector_event_cooldowns cooldown set limits_in_a_row = 0
  where (cooldown.team_id, cooldown.app_id) = (pending.team_id, pending.app_id)
    and cooldown.limits_in_a_row > 0 and cooldown.retry_at <= clock_timestamp();
  return outcome;
end;
$$;
