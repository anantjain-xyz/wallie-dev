-- Exposure rules for the browser roles, checked against every table and function in the live
-- catalog rather than a list of names. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp view app_tables as
select relation.oid, relation.oid::regclass::text as table_name, relation.relrowsecurity
from pg_catalog.pg_class relation
where relation.relnamespace in ('public'::regnamespace, 'internal'::regnamespace)
  and relation.relkind in ('r', 'p');
create temp table browser_role as select unnest(array['anon', 'authenticated']) as role_name;

-- Fix: cc8a2ef1 (#52)
-- Behaviour: every table is read as each role by a caller who belongs to no workspace.
insert into public.worker_heartbeats(worker_id)
select 'exposure-invariant-' || slot from generate_series(1, 3) slot;
create temp table stranger_read(role_name text, table_name text, visible bigint);
do $$
declare target record; seen bigint;
begin
  for target in select role_name, oid, table_name from browser_role cross join app_tables loop
    perform set_config('request.jwt.claim.role', target.role_name, true),
      set_config('request.jwt.claims', json_build_object('role', target.role_name,
        'sub', '7c1e0000-0000-4000-8000-000000000001')::text, true),
      set_config('request.jwt.claim.sub', '7c1e0000-0000-4000-8000-000000000001', true);
    begin
      perform set_config('role', target.role_name, true);
      execute format('select count(*) from %s', target.oid::regclass) into seen;
    exception when insufficient_privilege then
      seen := 0;
    end;
    perform set_config('role', 'postgres', true);
    insert into stranger_read values (target.role_name, target.table_name, seen);
  end loop;
end;
$$;
-- Catalog: the same rule for tables that hold no rows here.
create temp view unscoped_policy as
select role_name, table_name, policy.polname
from browser_role cross join app_tables
join pg_catalog.pg_policy policy on policy.polrelid = app_tables.oid and policy.polpermissive
where (policy.polroles @> array[0::oid] or policy.polroles @> array[role_name::regrole::oid])
  and exists (
    select 1 from unnest(array[pg_get_expr(policy.polqual, policy.polrelid),
      pg_get_expr(policy.polwithcheck, policy.polrelid)]) expression
    where expression <> 'false'
      and expression !~ '(auth\.uid\(\)|internal\.(current_user_(workspace|factory)_ids|can_\w+)\()'
  );
select is_empty($$
  select role_name, table_name, visible || ' rows' as reason from stranger_read where visible > 0
  union all select role_name, table_name, 'policy ' || polname from unscoped_policy
$$, 'no table shows a row to a browser caller outside every workspace');

-- Fix: f82b8390 (#128)
select is_empty($$
  select role_name, table_name, privilege
  from browser_role cross join app_tables
  cross join (values ('SELECT', 'r'), ('INSERT', 'a'), ('UPDATE', 'w'), ('DELETE', 'd'),
    ('TRUNCATE', null), ('REFERENCES', null), ('TRIGGER', null), ('MAINTAIN', null)) held(privilege, command)
  where (has_table_privilege(role_name, oid, privilege)
      or (privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege(role_name, oid, privilege)))
    and (not relrowsecurity or not exists (
      select 1 from pg_catalog.pg_policy policy
      where policy.polrelid = app_tables.oid and policy.polpermissive
        and policy.polcmd in (held.command::"char", '*')
        and (policy.polroles @> array[0::oid] or policy.polroles @> array[role_name::regrole::oid])
        and coalesce(pg_get_expr(policy.polqual, policy.polrelid), pg_get_expr(policy.polwithcheck, policy.polrelid)) <> 'false'
    ))
$$, 'a browser role holds a table privilege only for a command that a row policy filters');

-- Fix: f82b8390 (#128), e56fbc8b (#1139)
-- A definer function skips RLS, so it must reach the caller's identity itself or through a helper.
create temp table app_function as
select procedure.oid, namespace.nspname || '.' || procedure.proname as name, procedure.prosrc,
  procedure.prosecdef, procedure.oid::regprocedure::text as signature
from pg_catalog.pg_proc procedure join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
where namespace.nspname in ('public', 'internal');
create temp table checks_caller(name text primary key);
insert into checks_caller select distinct name from app_function where prosrc ~ 'auth\.(uid|jwt)\(';
do $$
declare added bigint;
begin
  loop
    insert into checks_caller
    select distinct candidate.name from app_function candidate
    where candidate.name not in (select name from checks_caller)
      and exists (select 1 from checks_caller known where strpos(candidate.prosrc, known.name || '(') > 0);
    get diagnostics added = row_count;
    exit when added = 0;
  end loop;
end;
$$;
select is_empty($$
  select grantee, signature from app_function cross join unnest(array['public', 'anon', 'authenticated']) grantee
  where prosecdef and has_function_privilege(grantee, oid, 'EXECUTE')
    and (grantee <> 'authenticated' or name not in (select name from checks_caller))
$$, 'every SECURITY DEFINER function is closed to PUBLIC and anon, and to authenticated unless it checks the caller');

-- Fix: f82b8390 (#128)
-- graphql_public holds only the platform placeholder while pg_graphql is absent.
select is_empty($$
  select distinct role_name, namespace.nspname, procedure.proname
  from browser_role cross join pg_catalog.pg_proc procedure
  join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
  where namespace.nspname not in ('pg_catalog', 'information_schema', 'public', 'internal', 'extensions',
      'auth', 'storage', 'realtime', 'supabase_functions', 'net', 'graphql_public')
    and namespace.nspname !~ '^pg_(toast_)?temp'
    and has_schema_privilege(role_name, namespace.oid, 'USAGE')
    and has_function_privilege(role_name, procedure.oid, 'EXECUTE')
$$, 'browser roles can call functions only in the schemas the app and platform use');

select * from finish();
rollback;
