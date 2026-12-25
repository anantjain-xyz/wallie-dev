-- What browser roles can read or call, and which rows may reference another workspace, checked
-- against the live catalog and generated fixtures. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create temp view browser_column as
select role_name, relation.oid::regclass::text as table_name, attribute.attname::text as column_name,
  has_column_privilege(role_name, relation.oid, attribute.attnum, 'SELECT') as readable,
  exists (
    select 1 from pg_catalog.pg_constraint reference
    where reference.conrelid = relation.oid and reference.contype = 'f' and attribute.attnum = any (reference.conkey)
  ) as references_row
from unnest(array['anon', 'authenticated']) role_name
cross join pg_catalog.pg_class relation
join pg_catalog.pg_attribute attribute
  on attribute.attrelid = relation.oid and attribute.attnum > 0 and not attribute.attisdropped
where relation.relnamespace = 'public'::regnamespace and relation.relkind in ('r', 'p', 'v', 'm');

-- Fix: e82faf35 (#1132)
select is_empty($$
  select role_name, table_name, column_name from browser_column
  where readable and column_name ~ '(encrypted|cipher)'
$$, 'no browser role can read a public column that holds ciphertext');

-- Fix: e480c50f (#1135), e56fbc8b (#1139)
-- A fencing id proves the holder may finish the work. An id that names a stored row is not one:
-- foreign keys say so themselves, and the listed columns name a stored verification observation.
create temp table names_stored_row(table_name text, column_name text);
insert into names_stored_row values
  ('session_review_repairs', 'observation_id'),
  ('session_pr_verification_currentness', 'observation_id');
select is_empty($$
  select role_name, table_name, column_name from browser_column
  where readable and not references_row
    and column_name ~ '((^|_)(claim|lease|observation|fence|fencing)_(id|token)|_token)$'
    and (table_name, column_name) not in (select table_name, column_name from names_stored_row)
$$, 'no browser role can read a public column that holds a claim, lease or observation token');

-- Fix: e82faf35 (#1132)
select is_empty($$
  select grantee, procedure.oid::regprocedure::text
  from pg_catalog.pg_proc procedure cross join unnest(array['public', 'anon']) grantee
  where procedure.pronamespace = 'public'::regnamespace
    and has_function_privilege(grantee, procedure.oid, 'EXECUTE')
$$, 'no function in the public schema is executable by PUBLIC or anon');

-- Fix: e82faf35 (#1132)
select is_empty($$
  select relation.oid::regclass::text from pg_catalog.pg_class relation
  where relation.relnamespace in ('public'::regnamespace, 'internal'::regnamespace)
    and relation.relkind in ('r', 'p') and not relation.relrowsecurity
$$, 'every table in the public and internal schemas has row level security enabled');

create function pg_temp.tenant_id(slot integer) returns uuid language sql immutable as $$
  select ('7e4a0000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Three workspaces with two factories each, and in every workspace one member for every
-- combination of role, activity and factory grant. User 900 administers all three.
insert into public.workspaces(id, slug, name)
select pg_temp.tenant_id(slot), 'tenant-isolation-' || slot, 'Tenant isolation ' || slot from generate_series(1, 3) slot;
insert into public.factories(id, workspace_id, is_default, name, slug)
select pg_temp.tenant_id(10 + slot), pg_temp.tenant_id(slot), false, 'Second factory', 'second' from generate_series(1, 3) slot;
create temp table tenant_member as
select 100 + (row_number() over ())::integer as slot, home, member_role, active, factory_grant
from generate_series(1, 3) home, unnest(array['owner', 'admin', 'member']) member_role,
  unnest(array[true, false]) active, unnest(array['none', 'member', 'manager', 'revoked']) factory_grant
union all
select 900 + home, home, 'admin', true, 'none' from generate_series(1, 3) home;
alter table tenant_member add column user_slot integer;
update tenant_member set user_slot = least(slot, 900);
insert into auth.users(id, email)
select distinct pg_temp.tenant_id(user_slot), 'tenant-isolation-' || user_slot || '@example.test' from tenant_member;
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
select pg_temp.tenant_id(1000 + slot), pg_temp.tenant_id(home), pg_temp.tenant_id(user_slot), 'human',
  member_role::public.member_role, active from tenant_member;
delete from public.factory_members where workspace_id in (select pg_temp.tenant_id(slot) from generate_series(1, 3) slot);
insert into public.factory_members(workspace_id, factory_id, member_id, role, revoked_at)
select factory.workspace_id, factory.id, pg_temp.tenant_id(1000 + member.slot),
  case member.factory_grant when 'member' then 'member' else 'manager' end,
  case member.factory_grant when 'revoked' then clock_timestamp() end
from tenant_member member
join public.factories factory on factory.workspace_id = pg_temp.tenant_id(member.home) and factory.is_default
where member.factory_grant <> 'none';

create temp table factory_pair as
select workspace_id, factory_id, home, is_default
from (select pg_temp.tenant_id(slot) as workspace_id, slot as target from generate_series(1, 3) slot
  union all select pg_temp.tenant_id(99), null union all select null, null) target_workspace
cross join (select factory.id as factory_id, slot as home, factory.is_default
  from generate_series(1, 3) slot join public.factories factory on factory.workspace_id = pg_temp.tenant_id(slot)
  union all select pg_temp.tenant_id(98), null, null union all select null, null, null) target_factory;
create temp table factory_answer(caller integer, workspace_id uuid, factory_id uuid, home integer, is_default boolean,
  can_access boolean, can_manage boolean);
do $$
declare caller integer;
begin
  for caller in select distinct user_slot from tenant_member union all select null loop
    perform set_config('request.jwt.claim.role', case when caller is null then 'service_role' else 'authenticated' end, true),
      set_config('request.jwt.claim.sub', coalesce(pg_temp.tenant_id(caller)::text, ''), true);
    insert into factory_answer
    select caller, pair.*, internal.can_access_factory(pair.workspace_id, pair.factory_id),
      internal.can_manage_factory(pair.workspace_id, pair.factory_id) from factory_pair pair;
  end loop;
  perform set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claim.sub', '', true);
end;
$$;

-- Fix: e56fbc8b (#1139)
select is_empty($$
  select answer.* from factory_answer answer
  cross join lateral (
    select coalesce(answer.workspace_id = pg_temp.tenant_id(answer.home), false) as owned,
      answer.caller is null or exists (select 1 from tenant_member member where member.user_slot = answer.caller
        and member.home = answer.home and member.active and member.member_role <> 'member') as administers,
      coalesce((select member.factory_grant from tenant_member member where member.user_slot = answer.caller
        and member.home = answer.home and member.active and answer.is_default), 'none') as held
  ) expected
  where can_access is distinct from (owned and (administers or held in ('member', 'manager')))
    or can_manage is distinct from (owned and (administers or held = 'manager'))
$$, 'the factory access helpers accept a factory only when it belongs to the given workspace and the caller holds it');

-- Fix: e82faf35 (#1132)
-- Before triggers run ahead of not-null checks, so a row with only the two ids reaches the guard of every
-- table. Out of reach here: tables no client role can write, and session_source_deliveries, whose only
-- writer (internal.prepare_session_source_delivery) checks the repository itself.
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id,
  target_type, target_name, permissions)
select pg_temp.tenant_id(20 + slot), pg_temp.tenant_id(slot), 77310 + slot, 'https://github.test/installations/' || slot,
  1, 'Organization', 'isolation-' || slot, '{}' from generate_series(1, 3) slot;
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name,
  private, html_url)
select pg_temp.tenant_id(30 + number), pg_temp.tenant_id(1 + number % 3), pg_temp.tenant_id(21 + number % 3), 77310 + number,
  'app-' || number, 'isolation/app-' || number, true, 'https://github.test/isolation/app'
from generate_series(0, 5) number;
create temp table repository_reference as
select reference.conrelid::regclass as target, attribute.attname as column_name
from pg_catalog.pg_constraint reference
join pg_catalog.pg_attribute attribute on attribute.attrelid = reference.conrelid and attribute.attnum = any (reference.conkey)
where reference.contype = 'f' and reference.confrelid = 'public.github_repositories'::regclass and attribute.attname <> 'workspace_id'
  and reference.conrelid <> 'public.session_source_deliveries'::regclass
  and exists (select 1 from unnest(array['authenticated', 'service_role']) role_name, unnest(array['INSERT', 'UPDATE']) command
    where has_column_privilege(role_name, reference.conrelid, attribute.attnum, command));
create temp table reference_attempt(target regclass, command text, foreign_repository boolean, refused boolean);
-- Runs one write and tells whether the workspace guard refused it. A deadlock with another session is not an answer.
create function pg_temp.attempt(statement text, first_id uuid, second_id uuid, out refused boolean, out row_id uuid) language plpgsql as $$
begin
  for tries in 1..5 loop
    begin
      execute statement into row_id using first_id, second_id;
      refused := false;
      return;
    exception when deadlock_detected then null;
    when others then
      refused := sqlerrm like '%must belong to workspace%';
      return;
    end;
  end loop;
  raise exception 'The write kept deadlocking: %', statement;
end;
$$;
do $$
declare
  reference record; pair record; other record; written record;
begin
  for reference in select * from repository_reference loop
    for pair in select workspace.slot, repository.id as repository_id, repository.workspace_id <> pg_temp.tenant_id(workspace.slot) as is_foreign
      from generate_series(1, 3) workspace(slot) cross join public.github_repositories repository
      where repository.id in (select pg_temp.tenant_id(30 + number) from generate_series(0, 5) number)
    loop
      written := pg_temp.attempt(format('insert into %s(workspace_id, %I) values ($1, $2) returning (to_jsonb(%1$s.*)->>''id'')::uuid',
        reference.target, reference.column_name), pg_temp.tenant_id(pair.slot), pair.repository_id);
      insert into reference_attempt values (reference.target, 'insert', pair.is_foreign, written.refused);
      continue when pair.is_foreign or written.row_id is null;
      for other in select repository.id, repository.workspace_id <> pg_temp.tenant_id(pair.slot) as is_foreign
        from public.github_repositories repository
        where repository.id in (select pg_temp.tenant_id(30 + number) from generate_series(0, 5) number)
      loop
        insert into reference_attempt select reference.target, 'change repository', other.is_foreign, attempt.refused
        from pg_temp.attempt(format('update %s set %I = $1 where id = $2 returning id', reference.target, reference.column_name),
          other.id, written.row_id) attempt;
      end loop;
      -- The other way to end up with a foreign repository: the row moves and the repository stays.
      insert into reference_attempt select reference.target, 'change workspace', true, attempt.refused
      from generate_series(1, 3) slot cross join lateral pg_temp.attempt(format(
        'update %s set workspace_id = $1, %I = %2$I where id = $2 returning id', reference.target, reference.column_name),
        pg_temp.tenant_id(slot), written.row_id) attempt
      where slot <> pair.slot;
    end loop;
  end loop;
end;
$$;
select is_empty($$
  select target, command, foreign_repository, count(*) from reference_attempt
  where refused is distinct from foreign_repository group by 1, 2, 3
$$, 'every client-writable table except session_source_deliveries refuses a repository of another workspace and never its own');

select * from finish();
rollback;
