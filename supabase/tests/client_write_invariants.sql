-- Rows that only a checked server command may write. Each browser role tries the write itself,
-- one column at a time, because a grant can name single columns. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp table attempt(role_name text, command text, table_name text, column_name text, outcome text);
do $$
declare target record; statement text; outcome text;
begin
  for target in
    select role_name, command, forbidden.table_name, attribute.attname as column_name
    from unnest(array['anon', 'authenticated']) role_name
    cross join (values ('public.profiles', 'insert'), ('public.profiles', 'update'), ('public.sessions', 'insert')) forbidden(table_name, command)
    join pg_catalog.pg_attribute attribute on attribute.attrelid = forbidden.table_name::regclass
      and attribute.attnum > 0 and not attribute.attisdropped
  loop
    statement := case target.command
      when 'insert' then format('insert into %s (%I) values (default)', target.table_name, target.column_name)
      else format('update %s set %I = default where false', target.table_name, target.column_name) end;
    begin
      perform set_config('role', target.role_name, true);
      execute statement;
      outcome := 'allowed';
    exception
      when insufficient_privilege then outcome := sqlerrm;
      when others then outcome := 'passed the permission check: ' || sqlerrm;
    end;
    perform set_config('role', 'postgres', true);
    insert into attempt values (target.role_name, target.command, target.table_name, target.column_name, outcome);
  end loop;
end;
$$;

-- Fix: b835e328 (#380)
select is_empty($$select * from attempt where table_name = 'public.profiles' and outcome not like 'permission denied for %'$$,
  'no browser role can insert or update any column of a profile directly');

-- Fix: 59047a65 (#535)
select is_empty($$select * from attempt where table_name = 'public.sessions' and outcome not like 'permission denied for %'$$,
  'no browser role can insert a session through any column');
-- Fix: 59047a65 (#535)
select is_empty($$
  select polname, polroles::regrole[] from pg_catalog.pg_policy
  where polrelid = 'public.sessions'::regclass and polpermissive and polcmd in ('a', '*')
$$, 'no row policy admits a directly inserted session');

select * from finish();
rollback;
