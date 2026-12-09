begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

-- Count rows this transaction inserted, updated or deleted in application
-- schemas, so the idle call can prove it wrote nothing.
create function pg_temp.app_writes() returns bigint language sql as $$
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint
  from pg_stat_xact_user_tables where schemaname in ('public', 'internal');
$$;

-- Contract: a volatile definer with an empty search_path, executable only by
-- the service role.
select is(pg_get_function_result('public.claim_next_cursor_auth_flow(text,timestamptz,integer)'::regprocedure),
  'TABLE(id uuid, expires_at timestamp with time zone)', 'the claim returns the flow id and expiry');
select ok((select prosecdef and provolatile = 'v' and proconfig = array['search_path=""']
    from pg_proc where oid = 'public.claim_next_cursor_auth_flow(text,timestamptz,integer)'::regprocedure),
  'the claim is a volatile definer with an empty search_path');
select ok(has_function_privilege('service_role', 'public.claim_next_cursor_auth_flow(text,timestamptz,integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.claim_next_cursor_auth_flow(text,timestamptz,integer)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.claim_next_cursor_auth_flow(text,timestamptz,integer)', 'EXECUTE')
    and not exists (select 1 from pg_proc proc cross join lateral aclexplode(proc.proacl) acl
      where proc.oid = 'public.claim_next_cursor_auth_flow(text,timestamptz,integer)'::regprocedure
        and acl.grantee = 0),
  'only the service role may claim Cursor sign-ins');

set local role authenticated;
select throws_ok($$select * from public.claim_next_cursor_auth_flow('x', now(), 15000)$$, '42501', null,
  'a signed-in browser cannot claim Cursor sign-ins');
reset role;
set local role anon;
select throws_ok($$select * from public.claim_next_cursor_auth_flow('x', now(), 15000)$$, '42501', null,
  'an anonymous caller cannot claim Cursor sign-ins');
reset role;

select throws_ok($$select * from public.claim_next_cursor_auth_flow('', now(), 15000)$$, '22023', null,
  'an empty claim token is rejected');
select throws_ok($$select * from public.claim_next_cursor_auth_flow('x', null, 15000)$$, '22023', null,
  'a missing clock is rejected');
select throws_ok($$select * from public.claim_next_cursor_auth_flow('x', now(), 0)$$, '22023', null,
  'a non-positive lease is rejected');

-- Isolate from seed or concurrent fixtures. All changes roll back.
update public.cursor_auth_flows set status = 'canceled' where status in ('starting', 'processing', 'prompted');

-- Idle: nothing to expire, reclaim or claim, and nothing is written.
create temp table idle_mark as select pg_temp.app_writes() as writes;
select is((select count(*) from public.claim_next_cursor_auth_flow('worker-a:idle', now(), 15000)), 0::bigint,
  'an idle poll claims nothing');
select is(pg_temp.app_writes() - (select writes from idle_mark), 0::bigint, 'an idle poll writes nothing');

-- One user per active flow (cursor_auth_flows_one_active_per_user_idx).
create temp table poll_users as
select gen_random_uuid() as id, n from generate_series(1, 6) n;
insert into auth.users(id, email)
select id, 'worker-poll-test-' || n::text || '@example.invalid' from poll_users;

create temp table poll_clock as select now() + interval '1 hour' as at;

-- 1: overdue by the caller's clock (still in the future by the database clock).
-- 2: a lapsed processing lease, the oldest flow, so it is reclaimed and claimed first.
-- 3: a prompted flow with a live lease.
-- 4, 5: starting flows, oldest first.
-- 6: an expired flow that is already terminal.
insert into public.cursor_auth_flows(id, user_id, status, expires_at, claimed_by, claimed_at, login_url, created_at)
select
  ('00000000-0000-4000-8000-00000000c00' || n::text)::uuid,
  poll_users.id,
  case n when 2 then 'processing' when 3 then 'prompted' when 6 then 'expired' else 'starting' end,
  case n when 1 then clock.at - interval '1 second' else clock.at + interval '10 minutes' end,
  case n when 2 then 'worker-old:claim' when 3 then 'worker-live:claim' end,
  case n when 2 then clock.at - interval '16 seconds' when 3 then clock.at - interval '14 seconds' end,
  case n when 2 then 'https://cursor.example/stale' when 3 then 'https://cursor.example/live' end,
  case n when 1 then clock.at - interval '10 minutes' when 2 then clock.at - interval '9 minutes'
    when 3 then clock.at - interval '8 minutes' when 4 then clock.at - interval '7 minutes'
    when 5 then clock.at - interval '6 minutes' else clock.at - interval '5 minutes' end
from poll_users cross join poll_clock clock;

create temp table first_claim as
select * from public.claim_next_cursor_auth_flow('worker-a:claim-1', (select at from poll_clock), 15000);
select is((select count(*) from first_claim), 1::bigint, 'one poll claims at most one flow');
select is((select id from first_claim), '00000000-0000-4000-8000-00000000c002'::uuid,
  'the reclaimed lapsed lease is the oldest starting flow and is claimed first');
select is((select expires_at from first_claim), (select at + interval '10 minutes' from poll_clock),
  'the claim returns the flow expiry');
select ok((select status = 'processing' and claimed_by = 'worker-a:claim-1'
    and claimed_at = (select at from poll_clock) and login_url is null and error_message is null
  from public.cursor_auth_flows where id = '00000000-0000-4000-8000-00000000c002'),
  'the claim stamps the new token and the caller clock and clears the stale login URL');
select is((select status from public.cursor_auth_flows where id = '00000000-0000-4000-8000-00000000c001'),
  'expired', 'a flow past its expiry by the caller clock is expired');
select ok((select status = 'prompted' and claimed_by = 'worker-live:claim' and login_url = 'https://cursor.example/live'
  from public.cursor_auth_flows where id = '00000000-0000-4000-8000-00000000c003'),
  'a flow with a live lease is not reclaimed');
select is((select status from public.cursor_auth_flows where id = '00000000-0000-4000-8000-00000000c006'),
  'expired', 'a terminal flow is left alone');

select is((select id from public.claim_next_cursor_auth_flow('worker-b:claim-2', (select at from poll_clock), 15000)),
  '00000000-0000-4000-8000-00000000c004'::uuid, 'the next poll claims the next oldest starting flow');
select is((select id from public.claim_next_cursor_auth_flow('worker-b:claim-3', (select at from poll_clock), 15000)),
  '00000000-0000-4000-8000-00000000c005'::uuid, 'the poll after that claims the last starting flow');
select is((select count(*) from public.claim_next_cursor_auth_flow('worker-b:claim-4', (select at from poll_clock), 15000)),
  0::bigint, 'nothing is left to claim while every active flow holds a live lease');

-- The lease length comes from the caller: a shorter lease reclaims flow 3.
select is((select id from public.claim_next_cursor_auth_flow('worker-c:claim-5', (select at from poll_clock), 10000)),
  '00000000-0000-4000-8000-00000000c003'::uuid, 'a lease older than the caller lease is reclaimed and claimed');

select is((select count(*) from public.cursor_auth_flows where status = 'starting'), 0::bigint,
  'every claimed flow left the starting state');

select * from finish();
rollback;
