-- A due delivery that can no longer be sent is settled by the claim that meets it, and the claim goes on to
-- the next one. The claim takes the oldest rows first, so a row it cannot settle would stop every workspace.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.fixture_id(slot integer) returns uuid language sql immutable as $$
  select ('0cde1000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
delete from internal.factory_outbound_deliveries;
-- Credentials are not under test: every active subscription counts as authorized.
create or replace function internal.factory_event_subscription_has_authority(p_subscription internal.factory_event_subscriptions)
returns boolean language sql stable set search_path to '' as 'select true';

-- Subscriptions and events are written without their workspace, factory and credential.
set local session_replication_role = replica;
insert into internal.factory_event_subscriptions(id, workspace_id, factory_id, name, endpoint_url, event_types, credential_kind, credential_id,
  service_principal_id, execution_grant_id, execution_grant_version, writer_repository_id, status, signing_secret_encrypted,
  created_by_member_id, verified_at, verified_by_member_id)
values (pg_temp.fixture_id(10), pg_temp.fixture_id(1), pg_temp.fixture_id(2), 'Claims', 'https://events.example.test/claims', '{session.created}',
  'machine_token', pg_temp.fixture_id(4), pg_temp.fixture_id(5), pg_temp.fixture_id(6), 1, pg_temp.fixture_id(3), 'active', 'synthetic',
  pg_temp.fixture_id(7), clock_timestamp(), pg_temp.fixture_id(7));
insert into internal.factory_outbound_events(id, workspace_id, factory_id, writer_repository_id, session_id, event_type, anchor, occurred_at, payload)
select pg_temp.fixture_id(slot), pg_temp.fixture_id(1), pg_temp.fixture_id(2), pg_temp.fixture_id(3), pg_temp.fixture_id(8), 'session.created',
  'claim-' || slot, clock_timestamp(), '{}' from generate_series(20, 21) slot;
set local session_replication_role = origin;

create function pg_temp.queue(slot integer, p_status public.factory_outbound_delivery_status, p_unknown boolean, p_attempts integer,
  p_remaining interval, p_due interval) returns void language sql as $$
  insert into internal.factory_outbound_deliveries(id, workspace_id, factory_id, writer_repository_id, subscription_id, event_id, status,
    has_unknown_outcome, attempt_count, created_at, deadline_at, next_attempt_at)
  values (pg_temp.fixture_id(slot), pg_temp.fixture_id(1), pg_temp.fixture_id(2), pg_temp.fixture_id(3), pg_temp.fixture_id(10),
    pg_temp.fixture_id(slot), p_status, p_unknown, p_attempts, clock_timestamp() + p_remaining - interval '24 hours',
    clock_timestamp() + p_remaining, clock_timestamp() - p_due)
$$;

create temp table reading(status public.factory_outbound_delivery_status, had_unknown boolean, attempts integer, remaining interval,
  sendable boolean, claimed text, settled text, next_attempt_at timestamptz);
do $$
declare
  generated record;
  claimed text;
  after_claim internal.factory_outbound_deliveries;
begin
  for generated in
    -- An unknown delivery always has an unknown outcome; a manager's retry queues one that had it.
    select * from (values ('queued'::public.factory_outbound_delivery_status, false), ('queued', true), ('unknown', true)) state(status, had_unknown)
    cross join generate_series(0, 6) attempts
    cross join unnest(array['-20 hours', '-1 second', '0 seconds', '8 seconds', '1 minute', '23 hours']::interval[]) remaining
  loop
    begin
      -- The generated delivery is due first, a fresh one of another event right behind it.
      perform pg_temp.queue(20, generated.status, generated.had_unknown, generated.attempts, generated.remaining, interval '2 minutes');
      perform pg_temp.queue(21, 'queued', false, 0, interval '24 hours', interval '1 minute');
      begin
        select case claim.delivery_id when pg_temp.fixture_id(20) then 'generated' when pg_temp.fixture_id(21) then 'next' end
        into claimed from public.claim_factory_event_delivery() claim;
      exception when others then claimed := sqlstate || ' ' || sqlerrm;
      end;
      select * into strict after_claim from internal.factory_outbound_deliveries where id = pg_temp.fixture_id(20);
      raise exception 'undo this case' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    insert into reading values (generated.status, generated.had_unknown, generated.attempts, generated.remaining,
      generated.attempts < 6 and generated.remaining > interval '10 seconds', claimed, after_claim.status, after_claim.next_attempt_at);
  end loop;
end;
$$;

select ok((select count(*) filter (where sendable) > 20 and count(*) filter (where not sendable) > 60 from reading),
  'the cases include sendable, expired and exhausted deliveries');
select is_empty($$select * from reading where sendable and (claimed, settled) is distinct from ('generated', 'claimed')$$,
  'a due delivery with attempts and time left is the one claimed');
select is_empty($$
  select * from reading where not sendable and (claimed is distinct from 'next' or next_attempt_at is not null
    or settled is distinct from case when had_unknown then 'unknown' else 'failed' end)
$$, 'a delivery past its deadline or out of attempts is settled, as unknown if it may have arrived, and the claim returns the next one');

select * from finish();
rollback;
