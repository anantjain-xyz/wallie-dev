begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- The legacy internal definer helpers are no longer executable by PUBLIC.
-- Each keeps EXECUTE for exactly the roles that run it: authenticated (RLS
-- policies, the invoker get_workspace_usage, and the invoker sessions trigger)
-- and service_role. The trigger function seed_workspace_sandbox_settings keeps
-- no grant at all, because Postgres does not check EXECUTE when a trigger
-- fires.

create function pg_temp.leg_id(slot integer) returns uuid language sql immutable as $$
  select ('5f330000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

create function pg_temp.leg_affected(statement text) returns bigint language plpgsql as $$
declare affected bigint;
begin
  execute statement;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create temp table leg_helpers(fn regprocedure primary key, roles text[] not null);
insert into leg_helpers values
  ('internal.can_manage_workspace(uuid)', array['authenticated', 'service_role']),
  ('internal.current_user_workspace_ids()', array['authenticated', 'service_role']),
  ('internal.current_workspace_member_id(uuid)', array['authenticated', 'service_role']),
  ('internal.seed_workspace_sandbox_settings()', array[]::text[]);
grant select on leg_helpers to service_role, authenticated;

-- Catalog -------------------------------------------------------------------

select ok(
  p.proacl is not null
  and not exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0),
  h.fn::text || ': PUBLIC has no EXECUTE')
from leg_helpers h join pg_proc p on p.oid = h.fn order by h.fn::text;

select ok(not has_function_privilege('anon', h.fn, 'EXECUTE'), h.fn::text || ': anon cannot execute')
from leg_helpers h order by h.fn::text;

select is(
  array(select r from unnest(array['anon', 'authenticated', 'service_role']) r
        where has_function_privilege(r, h.fn, 'EXECUTE') order by r),
  h.roles,
  h.fn::text || ': exactly the intended API roles can execute')
from leg_helpers h order by h.fn::text;

select results_eq(
  $$select p.oid::regprocedure::text, p.prosecdef, p.proconfig = array['search_path=""'], p.proowner::regrole::text
    from pg_proc p join leg_helpers h on h.fn = p.oid order by 1$$,
  $$values
    ('internal.can_manage_workspace(uuid)', true, true, 'postgres'),
    ('internal.current_user_workspace_ids()', true, true, 'postgres'),
    ('internal.current_workspace_member_id(uuid)', true, true, 'postgres'),
    ('internal.seed_workspace_sandbox_settings()', true, true, 'postgres')$$,
  'the helpers stay postgres-owned SECURITY DEFINER functions with an empty search_path');

-- Every role a policy applies to can execute every helper the policy calls.
select is_empty(
  $$select policy.schemaname || '.' || policy.tablename || ' ' || policy.policyname || ' as ' || role_name
      || ' needs ' || h.fn::text
    from pg_policies policy
    cross join unnest(policy.roles) role_name
    join leg_helpers h
      on coalesce(policy.qual, '') || ' ' || coalesce(policy.with_check, '')
        like '%' || (select proname from pg_proc where oid = h.fn) || '(%'
    where role_name <> 'public' and not has_function_privilege(role_name, h.fn, 'EXECUTE')$$,
  'every policy role can execute the legacy helpers its policies call');
select is(
  (select count(*) from pg_policies policy
   where coalesce(policy.qual, '') || coalesce(policy.with_check, '')
     ~ 'internal\.(can_manage_workspace|current_user_workspace_ids)\(' and not ('authenticated' = any(policy.roles))),
  0::bigint,
  'every policy that calls a legacy helper applies to authenticated');

-- Every role that can write public.sessions, whose invoker trigger calls
-- current_workspace_member_id, can execute it.
select is_empty(
  $$select r.rolname from pg_roles r
    where r.rolname in ('anon', 'authenticated', 'service_role')
      and (has_table_privilege(r.oid, 'public.sessions', 'INSERT')
        or has_any_column_privilege(r.oid, 'public.sessions', 'UPDATE'))
      and not has_function_privilege(r.oid, 'internal.current_workspace_member_id(uuid)', 'EXECUTE')$$,
  'every API role that writes sessions can run the sessions reference trigger helper');
select ok(
  exists (select 1 from pg_trigger
    where tgrelid = 'public.workspaces'::regclass
      and tgfoid = 'internal.seed_workspace_sandbox_settings()'::regprocedure and not tgisinternal),
  'seed_workspace_sandbox_settings still backs the workspaces trigger');

-- Fixture -------------------------------------------------------------------
-- Workspace A: 1 owner, 2 member. Workspace B: 3 owner.

insert into auth.users(id, email) values
  (pg_temp.leg_id(1), 'legacy-owner@example.test'),
  (pg_temp.leg_id(2), 'legacy-member@example.test'),
  (pg_temp.leg_id(3), 'legacy-foreign@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.leg_id(101), 'legacy-helper-a', 'Legacy helper A'),
  (pg_temp.leg_id(102), 'legacy-helper-b', 'Legacy helper B');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.leg_id(201), pg_temp.leg_id(101), pg_temp.leg_id(1), 'human', 'owner'),
  (pg_temp.leg_id(202), pg_temp.leg_id(101), pg_temp.leg_id(2), 'human', 'member'),
  (pg_temp.leg_id(203), pg_temp.leg_id(102), pg_temp.leg_id(3), 'human', 'owner');
insert into public.workspace_agent_config(workspace_id, key, value_json) values
  (pg_temp.leg_id(101), 'max_retries', '2'),
  (pg_temp.leg_id(101), 'concurrency_limit', '3'),
  (pg_temp.leg_id(102), 'max_retries', '4');
delete from public.workspace_onboarding where workspace_id in (pg_temp.leg_id(101), pg_temp.leg_id(102));
-- The agent-config insert trigger seeds a provider row; these checks count only the rows above.
delete from public.workspace_agent_config
where key = 'agent_provider' and workspace_id in (pg_temp.leg_id(101), pg_temp.leg_id(102));

-- Trigger: the seed fires for a service_role insert, which holds no EXECUTE.

set local role service_role;
select lives_ok(
  $$insert into public.workspaces(id, slug, name) values (pg_temp.leg_id(103), 'legacy-helper-c', 'Legacy helper C')$$,
  'service_role can insert a workspace without EXECUTE on the seed trigger function');
select results_eq(
  $$select active_provider from public.workspace_sandbox_settings where workspace_id = pg_temp.leg_id(103)$$,
  $$values ('vercel'::text)$$,
  'the seed trigger still creates the sandbox settings row');
select results_eq(
  $$select workspace_id from public.workspace_sandbox_settings
    where workspace_id in (pg_temp.leg_id(101), pg_temp.leg_id(102)) order by workspace_id$$,
  $$values (pg_temp.leg_id(101)), (pg_temp.leg_id(102))$$,
  'workspaces inserted by the owner role are seeded too');

-- service_role still runs the helpers and the invoker usage RPC.
select lives_ok($$select internal.current_user_workspace_ids()$$, 'service_role can call current_user_workspace_ids');
select is(internal.can_manage_workspace(pg_temp.leg_id(101)), true,
  'service_role still passes can_manage_workspace');
select lives_ok($$select * from public.get_workspace_usage(pg_temp.leg_id(101))$$,
  'service_role can still run get_workspace_usage');
select throws_ok($$select internal.seed_workspace_sandbox_settings()$$, '42501', null,
  'service_role cannot call the trigger function directly');
reset role;

-- Ordinary member of A ------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5f330000-0000-4000-8000-000000000002';

select results_eq(
  $$select internal.current_user_workspace_ids()$$,
  $$values (pg_temp.leg_id(101))$$,
  'member resolves exactly its workspace ids');
select is(internal.current_workspace_member_id(pg_temp.leg_id(101)), pg_temp.leg_id(202),
  'member resolves its own member id');
select is(internal.can_manage_workspace(pg_temp.leg_id(101)), false, 'member is not a workspace manager');

select results_eq(
  $$select id from public.workspaces where id in (pg_temp.leg_id(101), pg_temp.leg_id(102))$$,
  $$values (pg_temp.leg_id(101))$$,
  'workspaces_select_membership still admits the member to its workspace only');
select results_eq(
  $$select id from public.workspace_members
    where workspace_id in (pg_temp.leg_id(101), pg_temp.leg_id(102)) order by id$$,
  $$values (pg_temp.leg_id(201)), (pg_temp.leg_id(202))$$,
  'workspace_members_select_membership still lists the member''s workspace');
select results_eq(
  $$select key from public.workspace_agent_config
    where workspace_id in (pg_temp.leg_id(101), pg_temp.leg_id(102)) order by key$$,
  $$values ('concurrency_limit'::text), ('max_retries'::text)$$,
  'workspace_agent_config_select still admits the member to its workspace only');
select is(
  pg_temp.leg_affected($$update public.workspace_members set preferences = '{"legacy": true}'::jsonb
    where user_id = pg_temp.leg_id(2)$$),
  1::bigint,
  'workspace_members_update_own_preferences still lets a member update its preferences');
select lives_ok($$select * from public.get_workspace_usage(pg_temp.leg_id(101))$$,
  'member can still run get_workspace_usage, which calls current_user_workspace_ids');

select is(
  pg_temp.leg_affected($$update public.workspace_agent_config set value_json = '9'
    where workspace_id = pg_temp.leg_id(101) and key = 'max_retries'$$),
  0::bigint,
  'workspace_agent_config_update still refuses a member');
select is(
  pg_temp.leg_affected($$delete from public.workspace_agent_config where workspace_id = pg_temp.leg_id(101)$$),
  0::bigint,
  'workspace_agent_config_delete still refuses a member');
select throws_ok(
  $$insert into public.workspace_onboarding(workspace_id) values (pg_temp.leg_id(101))$$,
  '42501', null,
  'workspace_onboarding_insert_managers still refuses a member');
reset role;

-- Owner of A ----------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = '5f330000-0000-4000-8000-000000000001';

select is(internal.can_manage_workspace(pg_temp.leg_id(101)), true, 'owner manages its workspace');
select is(internal.can_manage_workspace(pg_temp.leg_id(102)), false, 'owner does not manage another workspace');
select is(
  pg_temp.leg_affected($$update public.workspace_agent_config set value_json = '5'
    where workspace_id = pg_temp.leg_id(101) and key = 'max_retries'$$),
  1::bigint,
  'workspace_agent_config_update still admits the owner');
select is(
  pg_temp.leg_affected($$update public.workspace_agent_config set value_json = '5'
    where workspace_id = pg_temp.leg_id(102)$$),
  0::bigint,
  'workspace_agent_config_update still hides another workspace');
select is(
  pg_temp.leg_affected($$delete from public.workspace_agent_config
    where workspace_id = pg_temp.leg_id(101) and key = 'concurrency_limit'$$),
  1::bigint,
  'workspace_agent_config_delete still admits the owner');
select lives_ok(
  $$insert into public.workspace_onboarding(workspace_id) values (pg_temp.leg_id(101))$$,
  'workspace_onboarding_insert_managers still admits the owner');
select is(
  pg_temp.leg_affected($$update public.workspace_onboarding set status = 'in_progress'
    where workspace_id = pg_temp.leg_id(101)$$),
  1::bigint,
  'workspace_onboarding_update_managers still admits the owner');
select throws_ok(
  $$insert into public.workspace_onboarding(workspace_id) values (pg_temp.leg_id(102))$$,
  '42501', null,
  'workspace_onboarding_insert_managers still refuses another workspace');
reset role;

select results_eq(
  $$select key, value_json from public.workspace_agent_config
    where workspace_id = pg_temp.leg_id(101) order by key$$,
  $$values ('max_retries'::text, '5'::jsonb)$$,
  'only the owner''s writes landed');

-- Anonymous -----------------------------------------------------------------

set local role anon;
set local request.jwt.claim.role = 'anon';
set local request.jwt.claim.sub = '';
select throws_ok($$select internal.current_user_workspace_ids()$$, '42501', null,
  'anon cannot call the legacy helpers');
reset role;

select * from finish();
rollback;
