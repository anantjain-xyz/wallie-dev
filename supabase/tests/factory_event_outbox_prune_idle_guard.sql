begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- The idle guard in public.prune_factory_event_outbox must skip only calls
-- where every delete would remove nothing, and let each kind of expired row
-- through on its own. Fixture rows are written with foreign keys and triggers
-- off (replica role) so each case can hold exactly one kind of row.

create function pg_temp.prune_id(n integer) returns uuid language sql immutable
as $$ select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

delete from internal.factory_outbound_delivery_attempts;
delete from internal.factory_outbound_deliveries;
delete from internal.factory_outbound_events;
delete from internal.factory_event_subscriptions;

select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (0,0,0)',
  'an empty outbox prunes nothing');

set local session_replication_role = replica;
create function pg_temp.insert_event(n integer, age interval) returns void language sql as $$
  insert into internal.factory_outbound_events(id,workspace_id,factory_id,writer_repository_id,session_id,event_type,anchor,occurred_at,payload)
  values (pg_temp.prune_id(n),pg_temp.prune_id(1),pg_temp.prune_id(2),pg_temp.prune_id(3),pg_temp.prune_id(4),
    (enum_range(null::public.factory_outbound_event_type))[1],'anchor-' || n,clock_timestamp()-age,'{}'::jsonb)
$$;
create function pg_temp.insert_subscription(n integer, revoked_age interval) returns void language sql as $$
  insert into internal.factory_event_subscriptions(id,workspace_id,factory_id,name,endpoint_url,event_types,credential_kind,
    credential_id,service_principal_id,execution_grant_id,execution_grant_version,writer_repository_id,status,
    signing_secret_encrypted,created_by_member_id,revoked_at,revoked_by_member_id)
  values (pg_temp.prune_id(n),pg_temp.prune_id(1),pg_temp.prune_id(2),'Prune fixture ' || n,'https://example.com/hook',
    array[(enum_range(null::public.factory_outbound_event_type))[1]],
    (enum_range(null::public.factory_event_subscription_credential_kind))[1],
    pg_temp.prune_id(5),pg_temp.prune_id(6),pg_temp.prune_id(7),1,pg_temp.prune_id(3),'revoked','synthetic',
    pg_temp.prune_id(8),clock_timestamp()-revoked_age,pg_temp.prune_id(8))
$$;
create function pg_temp.insert_delivery(n integer, event_n integer, subscription_n integer, age interval,
  leased boolean default false) returns void language sql as $$
  insert into internal.factory_outbound_deliveries(id,workspace_id,factory_id,writer_repository_id,subscription_id,event_id,
    status,created_at,deadline_at,lease_id,lease_expires_at)
  values (pg_temp.prune_id(n),pg_temp.prune_id(1),pg_temp.prune_id(2),pg_temp.prune_id(3),pg_temp.prune_id(subscription_n),
    pg_temp.prune_id(event_n),case when leased then 'claimed' else 'failed' end::public.factory_outbound_delivery_status,
    clock_timestamp()-age,clock_timestamp()-age+interval '1 hour',
    case when leased then pg_temp.prune_id(n+1000) end,case when leased then clock_timestamp()+interval '1 minute' end)
$$;

-- Rows inside the retention window keep the guard closed and stay put.
select pg_temp.insert_event(100, interval '1 day');
select pg_temp.insert_subscription(101, interval '1 day');
select pg_temp.insert_delivery(102, 100, 101, interval '1 day');
set local session_replication_role = origin;
select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (0,0,0)',
  'recent history is not old enough to prune');
select is((select count(*) from internal.factory_outbound_deliveries), 1::bigint, 'recent delivery remains');
select is((select count(*) from internal.factory_outbound_events), 1::bigint, 'recent event remains');
select is((select count(*) from internal.factory_event_subscriptions), 1::bigint, 'recent revocation remains');

-- An old event with no deliveries opens the guard on its own.
set local session_replication_role = replica;
select pg_temp.insert_event(200, interval '8 days');
set local session_replication_role = origin;
select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (0,1,0)',
  'an expired unreferenced event alone is pruned');

-- An old revoked subscription with no deliveries opens the guard on its own.
set local session_replication_role = replica;
select pg_temp.insert_subscription(300, interval '8 days');
set local session_replication_role = origin;
select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (0,0,1)',
  'an expired revoked subscription alone is pruned');

-- An old delivery opens the guard; its event becomes unreferenced and is
-- pruned in the same call, as before the guard.
set local session_replication_role = replica;
select pg_temp.insert_event(400, interval '8 days');
select pg_temp.insert_delivery(401, 400, 101, interval '8 days');
set local session_replication_role = origin;
select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (1,1,0)',
  'an expired delivery and its newly unreferenced event are pruned');

-- An old delivery under a live lease passes the guard but is still protected
-- by the delete's own lease condition.
set local session_replication_role = replica;
select pg_temp.insert_event(500, interval '8 days');
select pg_temp.insert_delivery(501, 500, 101, interval '8 days', true);
set local session_replication_role = origin;
select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (0,0,0)',
  'a leased expired delivery and its referenced event are kept');
select ok(exists(select 1 from internal.factory_outbound_deliveries where id = pg_temp.prune_id(501)),
  'leased delivery remains after the guard lets the deletes run');

-- With only recent and leased history left, repeated calls stay no-ops.
select results_eq('select * from public.prune_factory_event_outbox(500)', 'values (0,0,0)',
  'a repeated call removes nothing more');

select ok(not has_function_privilege('authenticated', 'public.prune_factory_event_outbox(integer)', 'execute')
  and not has_function_privilege('anon', 'public.prune_factory_event_outbox(integer)', 'execute')
  and has_function_privilege('service_role', 'public.prune_factory_event_outbox(integer)', 'execute'),
  'replacing the function keeps its service-role-only grants');
select ok((select prosecdef from pg_proc where oid = 'public.prune_factory_event_outbox(integer)'::regprocedure),
  'prune remains SECURITY DEFINER');

select * from finish();
rollback;
