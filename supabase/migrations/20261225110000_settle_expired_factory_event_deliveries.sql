-- Migration: settle_expired_factory_event_deliveries
--
-- `claim_factory_event_delivery` settles a due delivery that is past its
-- deadline or out of attempts before it claims the next one. That update set the
-- enum column from an untyped CASE, which Postgres resolves to text, so it
-- raised 42804. The claim takes the oldest rows first: one such row made every
-- later claim fail, and no workspace received a factory event until the row was
-- pruned after 7 days.
--
-- The CASE is now typed. The body is otherwise unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.claim_factory_event_delivery()
 RETURNS TABLE(delivery_id uuid, lease_id uuid, endpoint_url text, subscription_revision bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate internal.factory_outbound_deliveries;
  subscription internal.factory_event_subscriptions;
  now_at timestamptz:=clock_timestamp();
  next_lease uuid;
begin
  for candidate in
    select delivery.* from internal.factory_outbound_deliveries delivery
    where delivery.status in ('queued','claimed','sending','unknown')
      and (delivery.status<>'unknown' or delivery.next_attempt_at is not null)
      and coalesce(delivery.next_attempt_at,delivery.lease_expires_at,delivery.deadline_at)<=now_at
    order by coalesce(delivery.next_attempt_at,delivery.lease_expires_at,delivery.deadline_at),delivery.id
    limit 25 for update of delivery skip locked
  loop
    if candidate.status in ('claimed','sending') then
      perform internal.settle_locked_factory_event_attempt(candidate,
        case when candidate.status='sending' then 'unknown'::public.factory_outbound_delivery_outcome else 'retryable_failure' end,
        null,null);
      continue;
    end if;
    if candidate.attempt_count>=candidate.attempt_limit or candidate.deadline_at<=now_at+interval '10 seconds' then
      update internal.factory_outbound_deliveries delivery set
        status=case when candidate.has_unknown_outcome then 'unknown'::public.factory_outbound_delivery_status else 'failed' end,
        next_attempt_at=null where delivery.id=candidate.id;
      continue;
    end if;
    select target.* into strict subscription from internal.factory_event_subscriptions target where target.id=candidate.subscription_id;
    if subscription.status<>'active' or not internal.factory_event_subscription_has_authority(subscription) then
      update internal.factory_outbound_deliveries delivery set status='revoked',next_attempt_at=null where delivery.id=candidate.id;
      continue;
    end if;
    next_lease:=gen_random_uuid();
    update internal.factory_outbound_deliveries delivery set status='claimed',lease_id=next_lease,
      lease_expires_at=least(now_at+interval '45 seconds',candidate.deadline_at),next_attempt_at=null,
      attempt_count=candidate.attempt_count+1,last_attempt_at=now_at where delivery.id=candidate.id;
    insert into internal.factory_outbound_delivery_attempts(delivery_id,lease_id,number,claimed_at)
    values (candidate.id,next_lease,candidate.attempt_count+1,now_at);
    return query select candidate.id,next_lease,subscription.endpoint_url,subscription.revision;
    return;
  end loop;
end;
$function$;
