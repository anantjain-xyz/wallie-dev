-- Access rules read from the live catalog for every function, policy and sequence, not for a
-- list of names. Nothing here writes.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp view app_function as
select procedure.oid, namespace.nspname as schema_name, procedure.oid::regprocedure::text as signature,
  namespace.nspname || '.' || procedure.proname as name, procedure.prosrc, procedure.prosecdef,
  procedure.proconfig, procedure.prorettype
from pg_catalog.pg_proc procedure join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
where namespace.nspname in ('public', 'internal') and not exists (
  select 1 from pg_catalog.pg_depend dependency
  where dependency.classid = 'pg_catalog.pg_proc'::regclass and dependency.objid = procedure.oid
    and dependency.deptype = 'e');
create temp table api_role as select unnest(array['anon', 'authenticated', 'service_role']) as role_name;

-- Fix: e56fbc8b (#1139)
select is_empty($$
  select signature, grantee from app_function cross join unnest(array['public', 'anon']) grantee
  where schema_name = 'internal' and prosecdef and has_function_privilege(grantee, oid, 'EXECUTE')
  union all
  select signature, role_name from app_function cross join api_role
  where schema_name = 'internal' and prosecdef and prorettype = 'trigger'::regtype
    and has_function_privilege(role_name, oid, 'EXECUTE')
$$, 'no internal SECURITY DEFINER function is executable by PUBLIC or anon, nor a trigger one by any API role');

-- Fix: 006770e3 (#1171)
select is_empty($$
  select signature, proconfig from app_function
  where prosecdef and not coalesce(proconfig, '{}') @> array['search_path=""']
$$, 'every SECURITY DEFINER function in public and internal runs with an empty search_path');

-- Fix: 006770e3 (#1171)
-- A membership check is a definer function that reads workspace_members for auth.uid(), itself or
-- through another one. A join to a table that has its own policy does not count.
create temp table membership_check(oid oid primary key, name text not null);
insert into membership_check
select oid, name from app_function
where prosecdef and prosrc ~ 'auth\.uid\(' and prosrc ~ 'public\.workspace_members\M';
do $$
declare added bigint;
begin
  loop
    insert into membership_check
    select candidate.oid, candidate.name from app_function candidate
    where candidate.prosecdef and candidate.oid not in (select oid from membership_check)
      and exists (select 1 from membership_check known where strpos(candidate.prosrc, known.name || '(') > 0);
    get diagnostics added = row_count;
    exit when added = 0;
  end loop;
end;
$$;
select is_empty($$
  select policy.polrelid::regclass::text, policy.polname
  from pg_catalog.pg_policy policy join pg_catalog.pg_class relation on relation.oid = policy.polrelid
  where policy.polpermissive
    and (policy.polroles @> array[0::oid] or policy.polroles @> array['authenticated'::regrole::oid])
    and relation.relnamespace in ('public'::regnamespace, 'internal'::regnamespace)
    and exists (select 1 from pg_catalog.pg_attribute attribute
      where attribute.attrelid = relation.oid and attribute.attname = 'workspace_id' and not attribute.attisdropped)
    and exists (
      select 1 from unnest(array[pg_get_expr(policy.polqual, policy.polrelid),
        pg_get_expr(policy.polwithcheck, policy.polrelid)]) expression where expression <> 'false')
    and not exists (
      select 1 from pg_catalog.pg_depend dependency join membership_check on membership_check.oid = dependency.refobjid
      where dependency.classid = 'pg_catalog.pg_policy'::regclass and dependency.objid = policy.oid
        and dependency.refclassid = 'pg_catalog.pg_proc'::regclass)
$$, 'every policy that opens a workspace table to signed-in users calls a membership check itself');

-- Fix: 9633b994 (#1190)
select is_empty($$
  select relation.oid::regclass::text, role_name, privilege
  from pg_catalog.pg_class relation cross join api_role cross join unnest(array['SELECT', 'USAGE']) privilege
  where relation.relkind = 'S'
    and relation.relnamespace in ('public'::regnamespace, 'internal'::regnamespace)
    and has_sequence_privilege(role_name, relation.oid, privilege)
$$, 'no API role can read or draw from a sequence directly');

-- Fix: 9633b994 (#1190)
-- Dispatch rows come only from the definer claim functions, so each role's own insert must be refused.
create temp table dispatch_insert(role_name text, table_name text, outcome text);
do $$
declare target record;
begin
  for target in
    select role_name, relation.oid::regclass as relation from api_role cross join pg_catalog.pg_class relation
    where relation.relkind = 'r' and relation.relnamespace = 'public'::regnamespace
      and relation.relname ~ '^worker_.*dispatches$'
  loop
    begin
      perform set_config('role', target.role_name, true);
      execute format('insert into %s default values', target.relation);
      perform set_config('role', 'postgres', true);
      insert into dispatch_insert values (target.role_name, target.relation::text, 'accepted');
    exception when others then
      perform set_config('role', 'postgres', true);
      insert into dispatch_insert values (target.role_name, target.relation::text, sqlstate);
    end;
    perform set_config('role', 'postgres', true);
  end loop;
end;
$$;
select results_eq(
  $$select role_name, table_name, outcome from dispatch_insert order by 1, 2$$,
  $$select role_name, table_name, '42501'
    from api_role cross join (values ('worker_dispatches'), ('worker_auth_dispatches')) dispatch(table_name) order by 1, 2$$,
  'every API role is refused an insert into every worker dispatch table');

select * from finish();
rollback;
