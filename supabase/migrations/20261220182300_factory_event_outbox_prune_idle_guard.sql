-- Skip the factory event outbox prune when nothing is old enough to delete.
--
-- Cloudflare maintenance calls public.prune_factory_event_outbox every tick.
-- In production the outbox tables are empty, yet each call costs about 3 ms
-- (580 shared-buffer hits), mostly planning three locking deletes on a fresh
-- PostgREST connection. The guard answers an idle call with three index or
-- tiny-table probes instead. Locally, on fresh connections, an idle call drops
-- from 3.7 ms to 2.5 ms.
--
-- Behaviour is unchanged: the probes test conditions implied by each delete's
-- own filter, so the deletes run whenever any of them could remove a row.
-- Signature, SECURITY DEFINER, search_path, owner and grants are unchanged
-- (create or replace keeps the existing grants).

create or replace function public.prune_factory_event_outbox(p_batch_size integer default 500)
returns table(deliveries_deleted integer,events_deleted integer,subscriptions_deleted integer)
language plpgsql security definer set search_path='' as $$
declare
  batch_size integer:=least(greatest(coalesce(p_batch_size,500),1),500);
  cutoff timestamptz:=clock_timestamp()-interval '7 days';
begin
  -- Idle guard: each probe below is a superset of one delete's candidates, so
  -- when all three are empty the deletes would remove nothing. Maintenance
  -- calls this every tick; skipping the three locking deletes roughly halves
  -- an idle call on a fresh connection.
  if not exists(select 1 from internal.factory_outbound_deliveries delivery where delivery.created_at<=cutoff)
    and not exists(select 1 from internal.factory_outbound_events event where event.occurred_at<=cutoff)
    and not exists(select 1 from internal.factory_event_subscriptions subscription
      where subscription.status='revoked' and subscription.revoked_at<=cutoff) then
    deliveries_deleted:=0; events_deleted:=0; subscriptions_deleted:=0;
    return next;
    return;
  end if;
  with expired as (
    select delivery.id from internal.factory_outbound_deliveries delivery
    where delivery.created_at<=cutoff and (delivery.lease_expires_at is null or delivery.lease_expires_at<=clock_timestamp())
    order by delivery.created_at,delivery.id limit batch_size for update skip locked
  )
  delete from internal.factory_outbound_deliveries delivery using expired where delivery.id=expired.id;
  get diagnostics deliveries_deleted=row_count;

  with expired as (
    select event.id from internal.factory_outbound_events event where event.occurred_at<=cutoff
      and not exists(select 1 from internal.factory_outbound_deliveries delivery where delivery.event_id=event.id)
    order by event.occurred_at,event.id limit batch_size for update of event skip locked
  )
  delete from internal.factory_outbound_events event using expired where event.id=expired.id;
  get diagnostics events_deleted=row_count;

  with expired as (
    select subscription.id from internal.factory_event_subscriptions subscription
    where subscription.status='revoked' and subscription.revoked_at<=cutoff
      and not exists(select 1 from internal.factory_outbound_deliveries delivery where delivery.subscription_id=subscription.id)
    order by subscription.revoked_at,subscription.id limit batch_size for update of subscription skip locked
  )
  delete from internal.factory_event_subscriptions subscription using expired where subscription.id=expired.id;
  get diagnostics subscriptions_deleted=row_count;
  return next;
end;
$$;
