begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- internal.can_access_factory and internal.can_manage_factory must refuse a
-- factory that does not belong to the target workspace on every branch
-- (service role, workspace owner/admin, factory member/manager), and must
-- answer every matched (workspace, factory) pair exactly as the previous
-- definitions did.

create function pg_temp.own_id(slot integer) returns uuid language sql immutable as $$
  select ('5f310000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- The previous definitions, kept verbatim as the oracle for matched pairs.
create function pg_temp.old_can_access_factory(target_workspace_id uuid, target_factory_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(
    auth.role() = 'service_role'
    or exists (
      select 1
      from public.workspaces workspace
      join public.workspace_members workspace_member
        on workspace_member.workspace_id = workspace.id
      where workspace.id = target_workspace_id
        and workspace.deletion_requested_at is null
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
        and workspace_member.role in ('owner', 'admin')
    )
    or exists (
      select 1
      from public.factories factory
      join public.factory_members member
        on member.workspace_id = factory.workspace_id and member.factory_id = factory.id
      join public.workspace_members workspace_member on workspace_member.id = member.member_id
      join public.workspaces workspace on workspace.id = factory.workspace_id
      where factory.workspace_id = target_workspace_id
        and factory.id = target_factory_id
        and workspace.deletion_requested_at is null
        and member.revoked_at is null
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
    ),
    false
  )
$$;
create function pg_temp.old_can_manage_factory(target_workspace_id uuid, target_factory_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(
    auth.role() = 'service_role'
    or exists (
      select 1
      from public.workspaces workspace
      join public.workspace_members workspace_member
        on workspace_member.workspace_id = workspace.id
      where workspace.id = target_workspace_id
        and workspace.deletion_requested_at is null
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
        and workspace_member.role in ('owner', 'admin')
    )
    or exists (
      select 1
      from public.factories factory
      join public.factory_members member
        on member.workspace_id = factory.workspace_id and member.factory_id = factory.id
      join public.workspace_members workspace_member on workspace_member.id = member.member_id
      join public.workspaces workspace on workspace.id = factory.workspace_id
      where factory.workspace_id = target_workspace_id
        and factory.id = target_factory_id
        and workspace.deletion_requested_at is null
        and member.revoked_at is null
        and member.role = 'manager'
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
    ),
    false
  )
$$;

-- Fixture -------------------------------------------------------------------
-- Workspace A has its default factory and a second factory A2. Workspace B has
-- its default factory.
--   1 owner of A          2 admin of A           3 member of A, manager of A
--   4 member of A, member of A (factory)         5 inactive admin of A
--   6 member of A whose factory membership is revoked
--   7 owner of B          8 admin of B           9 member of B, manager of B
--  10 admin of A and of B

insert into auth.users(id, email)
select pg_temp.own_id(slot), 'factory-ownership-' || slot || '@example.test'
from generate_series(1, 10) slot;
insert into public.workspaces(id, slug, name) values
  (pg_temp.own_id(101), 'factory-ownership-a', 'Factory ownership A'),
  (pg_temp.own_id(102), 'factory-ownership-b', 'Factory ownership B');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.own_id(201), pg_temp.own_id(101), pg_temp.own_id(1), 'human', 'owner', true),
  (pg_temp.own_id(202), pg_temp.own_id(101), pg_temp.own_id(2), 'human', 'admin', true),
  (pg_temp.own_id(203), pg_temp.own_id(101), pg_temp.own_id(3), 'human', 'member', true),
  (pg_temp.own_id(204), pg_temp.own_id(101), pg_temp.own_id(4), 'human', 'member', true),
  (pg_temp.own_id(205), pg_temp.own_id(101), pg_temp.own_id(5), 'human', 'admin', false),
  (pg_temp.own_id(206), pg_temp.own_id(101), pg_temp.own_id(6), 'human', 'member', true),
  (pg_temp.own_id(207), pg_temp.own_id(102), pg_temp.own_id(7), 'human', 'owner', true),
  (pg_temp.own_id(208), pg_temp.own_id(102), pg_temp.own_id(8), 'human', 'admin', true),
  (pg_temp.own_id(209), pg_temp.own_id(102), pg_temp.own_id(9), 'human', 'member', true),
  (pg_temp.own_id(210), pg_temp.own_id(101), pg_temp.own_id(10), 'human', 'admin', true),
  (pg_temp.own_id(211), pg_temp.own_id(102), pg_temp.own_id(10), 'human', 'admin', true);
insert into public.factories(id, workspace_id, is_default, name, slug) values
  (pg_temp.own_id(302), pg_temp.own_id(101), false, 'Second factory', 'second');

create temp table own_factories(label text primary key, workspace_id uuid, factory_id uuid);
insert into own_factories
select 'A', workspace_id, id from public.factories where workspace_id = pg_temp.own_id(101) and is_default
union all
select 'A2', workspace_id, id from public.factories where id = pg_temp.own_id(302)
union all
select 'B', workspace_id, id from public.factories where workspace_id = pg_temp.own_id(102) and is_default;

-- Factory grants: 3 and 9 manage their default factory, 4 is a plain member,
-- 6's grant is revoked. Owners and admins hold no factory grant, so they pass
-- only through the workspace admin branch.
update public.factory_members fm set role = 'manager'
from own_factories f
where fm.factory_id = f.factory_id and f.label in ('A', 'B') and fm.revoked_at is null
  and fm.member_id in (pg_temp.own_id(203), pg_temp.own_id(209));
update public.factory_members fm set role = 'member'
from own_factories f
where fm.factory_id = f.factory_id and f.label = 'A' and fm.revoked_at is null
  and fm.member_id = pg_temp.own_id(204);
update public.factory_members set revoked_at = clock_timestamp(), revoke_reason = 'ownership fixture'
where revoked_at is null and factory_id = pg_temp.own_id(302);
update public.factory_members set revoked_at = clock_timestamp(), revoke_reason = 'ownership fixture'
where revoked_at is null
  and member_id in (pg_temp.own_id(201), pg_temp.own_id(202), pg_temp.own_id(205), pg_temp.own_id(206),
    pg_temp.own_id(207), pg_temp.own_id(208), pg_temp.own_id(210), pg_temp.own_id(211));

select is(
  (select count(*) from public.factory_members fm join own_factories f on f.factory_id = fm.factory_id
   where fm.revoked_at is null),
  3::bigint,
  'fixture: only members 3, 4 and 9 hold an active factory grant');

-- db_role is the database role the caller runs as; jwt_role is its claim. The
-- anonymous row has no identity: anon itself cannot reach schema internal, so
-- it runs as authenticated with an anon claim and no subject.
create temp table own_callers(caller text primary key, db_role text, jwt_role text, sub text);
insert into own_callers values
  ('service_role', 'service_role', 'service_role', ''),
  ('anonymous', 'authenticated', 'anon', ''),
  ('owner A', 'authenticated', 'authenticated', pg_temp.own_id(1)::text),
  ('admin A', 'authenticated', 'authenticated', pg_temp.own_id(2)::text),
  ('manager A', 'authenticated', 'authenticated', pg_temp.own_id(3)::text),
  ('member A', 'authenticated', 'authenticated', pg_temp.own_id(4)::text),
  ('inactive admin A', 'authenticated', 'authenticated', pg_temp.own_id(5)::text),
  ('revoked member A', 'authenticated', 'authenticated', pg_temp.own_id(6)::text),
  ('owner B', 'authenticated', 'authenticated', pg_temp.own_id(7)::text),
  ('admin B', 'authenticated', 'authenticated', pg_temp.own_id(8)::text),
  ('manager B', 'authenticated', 'authenticated', pg_temp.own_id(9)::text),
  ('admin A and B', 'authenticated', 'authenticated', pg_temp.own_id(10)::text);

-- Every (workspace, factory) pair: matched pairs, cross-workspace pairs, an
-- unknown factory, and NULL arguments.
create temp table own_pairs(pair text primary key, workspace_id uuid, factory_id uuid, matched boolean);
insert into own_pairs
select w.label || '/' || f.label, w.workspace_id, f.factory_id, w.workspace_id = f.workspace_id
from (select distinct on (workspace_id) label, workspace_id from own_factories where label in ('A', 'B')) w
cross join own_factories f;
insert into own_pairs values
  ('A/unknown', pg_temp.own_id(101), pg_temp.own_id(399), false),
  ('A/null', pg_temp.own_id(101), null, false),
  ('null/A', null, (select factory_id from own_factories where label = 'A'), false),
  ('unknown/A', pg_temp.own_id(199), (select factory_id from own_factories where label = 'A'), false);

create temp table own_results(caller text, pair text, matched boolean,
  new_access boolean, new_manage boolean, old_access boolean, old_manage boolean);

-- Evaluate every caller against every pair under that caller's identity.
-- Callers run as the API role, so the helpers are exercised exactly as RLS
-- policies and RPCs call them.
grant select on own_callers, own_pairs, own_factories to service_role, authenticated;
grant insert on own_results to service_role, authenticated;

create function pg_temp.own_evaluate(target_caller text) returns void language plpgsql as $$
declare caller_row own_callers;
begin
  select * into strict caller_row from own_callers where caller = target_caller;
  perform set_config('request.jwt.claim.role', caller_row.jwt_role, true);
  perform set_config('request.jwt.claim.sub', caller_row.sub, true);
  execute format('set local role %I', caller_row.db_role);
  insert into own_results
  select caller_row.caller, p.pair, p.matched,
    internal.can_access_factory(p.workspace_id, p.factory_id),
    internal.can_manage_factory(p.workspace_id, p.factory_id),
    pg_temp.old_can_access_factory(p.workspace_id, p.factory_id),
    pg_temp.old_can_manage_factory(p.workspace_id, p.factory_id)
  from own_pairs p;
  reset role;
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

select pg_temp.own_evaluate(caller) from own_callers order by caller;

select is((select count(*) from own_results), (select count(*) from own_callers) * (select count(*) from own_pairs),
  'every caller was evaluated against every pair');

-- Matched pairs: unchanged ----------------------------------------------------

select is(
  (select count(*) from own_results
   where matched and (new_access is distinct from old_access or new_manage is distinct from old_manage)),
  0::bigint,
  'every matched (workspace, factory) pair answers exactly as before for every caller');

select results_eq(
  $$select caller, pair, new_access, new_manage from own_results
    where matched and (new_access or new_manage) order by caller, pair$$,
  $$values
    ('admin A', 'A/A', true, true), ('admin A', 'A/A2', true, true),
    ('admin A and B', 'A/A', true, true), ('admin A and B', 'A/A2', true, true),
    ('admin A and B', 'B/B', true, true),
    ('admin B', 'B/B', true, true),
    ('manager A', 'A/A', true, true),
    ('manager B', 'B/B', true, true),
    ('member A', 'A/A', true, false),
    ('owner A', 'A/A', true, true), ('owner A', 'A/A2', true, true),
    ('owner B', 'B/B', true, true),
    ('service_role', 'A/A', true, true), ('service_role', 'A/A2', true, true),
    ('service_role', 'B/B', true, true)$$,
  'matched pairs grant exactly the expected access per branch');

-- Mismatched pairs: refused on every branch -----------------------------------

select is(
  (select count(*) from own_results where not matched and (new_access or new_manage)),
  0::bigint,
  'no caller passes either helper for a factory outside the target workspace');

select is(
  (select array_agg(distinct caller order by caller) from own_results
   where not matched and (old_access or old_manage)),
  array['admin A', 'admin A and B', 'admin B', 'owner A', 'owner B', 'service_role'],
  'the previous helpers accepted mismatched pairs only through the service-role and owner/admin branches');

select results_eq(
  $$select new_access, new_manage, old_access, old_manage from own_results
    where caller = 'admin B' and pair = 'B/A'$$,
  $$values (false, false, true, true)$$,
  'an admin of B no longer passes for A''s factory paired with workspace B');
select results_eq(
  $$select new_access, new_manage, old_access, old_manage from own_results
    where caller = 'owner A' and pair = 'A/B'$$,
  $$values (false, false, true, true)$$,
  'an owner of A no longer passes for B''s factory paired with workspace A');
select results_eq(
  $$select new_access, new_manage from own_results
    where caller = 'admin A and B' and pair in ('A/B', 'B/A', 'B/A2') order by pair$$,
  $$values (false, false), (false, false), (false, false)$$,
  'an admin of both workspaces still needs each factory paired with its own workspace');
select results_eq(
  $$select new_access, new_manage from own_results
    where caller = 'manager A' and pair in ('B/A', 'A/A2', 'A/B') order by pair$$,
  $$values (false, false), (false, false), (false, false)$$,
  'a factory manager passes only for the factory it manages, paired with its workspace');
select results_eq(
  $$select pair, new_access, new_manage from own_results
    where caller = 'service_role' and not matched order by pair$$,
  $$values ('A/B', false, false), ('A/null', false, false), ('A/unknown', false, false),
    ('B/A', false, false), ('B/A2', false, false), ('null/A', false, false), ('unknown/A', false, false)$$,
  'the service-role branch also requires the factory to belong to the workspace');
select results_eq(
  $$select pair, new_access, new_manage, old_access, old_manage from own_results
    where caller = 'owner A' and pair in ('A/null', 'A/unknown') order by pair$$,
  $$values ('A/null', false, false, true, true), ('A/unknown', false, false, true, true)$$,
  'an owner no longer passes for a NULL or unknown factory');

-- Catalog: the shape of both helpers is unchanged -----------------------------

select results_eq(
  $$select p.proname::text collate "default", l.lanname::text collate "default", p.provolatile::text, p.prosecdef, p.proconfig = array['search_path=""'],
      pg_get_function_identity_arguments(p.oid), p.prorettype::regtype::text, p.proowner::regrole::text
    from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid in ('internal.can_access_factory(uuid,uuid)'::regprocedure,
      'internal.can_manage_factory(uuid,uuid)'::regprocedure)
    order by 1$$,
  $$values
    ('can_access_factory', 'sql', 's', true, true,
      'target_workspace_id uuid, target_factory_id uuid', 'boolean', 'postgres'),
    ('can_manage_factory', 'sql', 's', true, true,
      'target_workspace_id uuid, target_factory_id uuid', 'boolean', 'postgres')$$,
  'both helpers keep their signature, language, volatility, security mode, search_path, and owner');
select ok(
  has_function_privilege('authenticated', f, 'EXECUTE') and has_function_privilege('service_role', f, 'EXECUTE')
    and not has_function_privilege('anon', f, 'EXECUTE')
    and not exists (select 1 from pg_proc p, aclexplode(p.proacl) acl
      where p.oid = f and acl.grantee = 0),
  f::text || ' keeps EXECUTE for authenticated and service_role only')
from unnest(array['internal.can_access_factory(uuid,uuid)'::regprocedure,
  'internal.can_manage_factory(uuid,uuid)'::regprocedure]) f;

-- Policies still evaluate through the helpers --------------------------------

insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.own_id(400 + row_number() over (order by label)::integer), workspace_id, factory_id,
  'Ownership pipeline ' || label
from own_factories;

create temp table own_visible_pipelines as
select f.label, count(*) as pipelines from public.pipelines pipeline
join own_factories f on f.factory_id = pipeline.factory_id group by f.label;
grant select on own_visible_pipelines to authenticated;
select is((select count(*) from own_visible_pipelines where pipelines > 0), 3::bigint,
  'fixture: every factory owns a pipeline');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5f310000-0000-4000-8000-000000000008';
select is(
  (select array_agg(f.label order by f.label) from public.factories factory
   join own_factories f on f.factory_id = factory.id),
  array['B'],
  'admin B reads exactly its own factory through factories_select_membership');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '5f310000-0000-4000-8000-000000000004';
select is(
  (select array_agg(f.label order by f.label) from public.factories factory
   join own_factories f on f.factory_id = factory.id),
  array['A'],
  'a factory member reads exactly its granted factory');
select is(
  (select count(*) from public.factory_audit_events event
   join own_factories f on f.factory_id = event.factory_id),
  0::bigint,
  'a plain factory member still cannot read manager-only audit events');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '5f310000-0000-4000-8000-000000000001';
select ok(
  (select count(*) from public.factory_audit_events event
   join own_factories f on f.factory_id = event.factory_id and f.label in ('A', 'A2')) > 0
  and not exists (select 1 from public.factory_audit_events event
    join own_factories f on f.factory_id = event.factory_id and f.label = 'B'),
  'an owner still reads its own workspace''s audit events and none of another workspace');
select results_eq(
  $$select f.label, count(*) from public.pipelines pipeline
    join own_factories f on f.factory_id = pipeline.factory_id group by f.label order by f.label$$,
  $$select label, pipelines from own_visible_pipelines where label in ('A', 'A2') order by label$$,
  'an owner reads every pipeline of its own factories and none of another workspace');
reset role;

select * from finish();
rollback;
