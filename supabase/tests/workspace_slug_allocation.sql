begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

insert into auth.users(id, email) values
  ('51a90000-0000-4000-8000-000000000001', 'slug-allocation@example.test');

insert into public.workspaces(id, slug, name) values
  ('51a90000-0000-4000-8000-000000000101', 'slug-alloc-taken', 'Taken'),
  ('51a90000-0000-4000-8000-000000000102', 'slug-alloc-busy', 'Busy'),
  ('51a90000-0000-4000-8000-000000000103', 'slug-alloc-busy-1', 'Busy 1'),
  ('51a90000-0000-4000-8000-000000000104', 'slug-alloc-gap-1', 'Gap 1');

-- ===========================================================================
-- Part 1: privileges.
-- ===========================================================================
select ok(not has_function_privilege('anon', 'public.preview_workspace_slug(text)', 'EXECUTE'),
  'anon cannot execute preview_workspace_slug');
select ok(has_function_privilege('authenticated', 'public.preview_workspace_slug(text)', 'EXECUTE'),
  'authenticated can execute preview_workspace_slug');
select ok(not has_function_privilege('authenticated',
  'internal.next_available_workspace_slug(text)', 'EXECUTE'),
  'authenticated cannot call the internal allocator directly');
select ok(not has_function_privilege('authenticated',
  'public.create_workspace(uuid,text,text,text,text,text)', 'EXECUTE'),
  'create_workspace stays service-role only');

set local role anon;
set local request.jwt.claim.role = 'anon';
select throws_ok($q$select public.preview_workspace_slug('slug-alloc-free')$q$, '42501', null,
  'anon is denied preview_workspace_slug');
reset role;

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '';
select throws_ok($q$select public.preview_workspace_slug('slug-alloc-free')$q$, '42501', null,
  'preview_workspace_slug requires a signed-in user');

-- ===========================================================================
-- Part 2: preview resolves the address create_workspace would allocate.
-- ===========================================================================
set local request.jwt.claim.sub = '51a90000-0000-4000-8000-000000000001';
select is(public.preview_workspace_slug('slug-alloc-free'), 'slug-alloc-free',
  'a free address previews as itself');
select is(public.preview_workspace_slug('slug-alloc-taken'), 'slug-alloc-taken-1',
  'a taken address previews with the first free suffix');
select is(public.preview_workspace_slug('slug-alloc-busy'), 'slug-alloc-busy-2',
  'suffixes already in use are skipped');
select is(public.preview_workspace_slug('slug-alloc-gap'), 'slug-alloc-gap',
  'a free base is not suffixed because a suffixed address exists');
select is(public.preview_workspace_slug(repeat('a', 63)), repeat('a', 63),
  'a 63-character address is accepted');

select throws_ok($q$select public.preview_workspace_slug('Slug Alloc')$q$, '22023', null,
  'preview rejects an address that is not slug-formatted');
select throws_ok($q$select public.preview_workspace_slug(repeat('a', 64))$q$, '22023', null,
  'preview rejects an address longer than 63 characters');
select throws_ok($q$select public.preview_workspace_slug(null)$q$, '22023', null,
  'preview rejects a missing address');
reset role;
set local request.jwt.claim.role = 'service_role';

-- ===========================================================================
-- Part 3: the allocator caps long names at 63 characters.
-- ===========================================================================
select is(internal.next_available_workspace_slug('  '), 'workspace',
  'an empty base falls back to workspace');
select is(internal.next_available_workspace_slug(repeat('b', 80)), repeat('b', 63),
  'a long base is capped at 63 characters');
select is(internal.next_available_workspace_slug(repeat('c', 62) || ' d'), repeat('c', 62),
  'a cap that ends on a separator drops the trailing hyphen');

insert into public.workspaces(slug, name) values (repeat('e', 63), 'Long taken');
select is(internal.next_available_workspace_slug(repeat('e', 80)), repeat('e', 61) || '-1',
  'a suffixed long address is shortened to stay within 63 characters');

-- ===========================================================================
-- Part 4: create_workspace allocates through the shared allocator.
-- ===========================================================================
set local role service_role;
select is((public.create_workspace('51a90000-0000-4000-8000-000000000001', 'Slug alloc busy')).slug,
  'slug-alloc-busy-2', 'create_workspace skips a pre-existing suffixed address');
select is((public.create_workspace('51a90000-0000-4000-8000-000000000001', 'Anything',
  'slug-alloc-taken')).slug, 'slug-alloc-taken-1',
  'create_workspace suffixes a taken requested address');
select is((public.create_workspace('51a90000-0000-4000-8000-000000000001', repeat('Long name ', 8))).slug,
  'long-name-long-name-long-name-long-name-long-name-long-name-lon',
  'create_workspace caps a long derived address at 63 characters');
select is(public.preview_workspace_slug('slug-alloc-busy'), 'slug-alloc-busy-3',
  'service_role preview sees the newly created address');
reset role;

-- ===========================================================================
-- Part 5: a concurrent create that takes the candidate first is retried.
-- A test trigger inserts a competing workspace with the same slug just before
-- create_workspace's insert. The competitor lives in the failed attempt's
-- subtransaction, so a retry finds the address free again; the sequence is not
-- transactional and counts attempts.
-- ===========================================================================
create temp sequence slug_race_attempts;
create table pg_temp.slug_race_mode(mode text not null);
insert into pg_temp.slug_race_mode values ('once');

create function pg_temp.slug_race_competitor() returns trigger language plpgsql as $$
declare
  attempt bigint;
begin
  if new.name <> 'Slug race' then
    return new;
  end if;
  attempt := nextval('pg_temp.slug_race_attempts');
  if attempt = 1 or (select mode from pg_temp.slug_race_mode) = 'always' then
    insert into public.workspaces(slug, name) values (new.slug, 'Slug race competitor');
  end if;
  return new;
end;
$$;
create trigger slug_race_competitor before insert on public.workspaces
  for each row execute function pg_temp.slug_race_competitor();

select is((public.create_workspace('51a90000-0000-4000-8000-000000000001', 'Slug race')).slug,
  'slug-race', 'create_workspace retries after losing the address to a concurrent create');
select is(currval('pg_temp.slug_race_attempts'), 2::bigint,
  'the lost race costs exactly one retry');

update pg_temp.slug_race_mode set mode = 'always';
select setval('pg_temp.slug_race_attempts', 1, false);
select throws_ok(
  $q$select public.create_workspace('51a90000-0000-4000-8000-000000000001', 'Slug race')$q$,
  '23505', null, 'create_workspace re-raises the unique violation after repeated losses');
select is(currval('pg_temp.slug_race_attempts'), 5::bigint,
  'create_workspace gives up after five attempts');
select is((select count(*) from public.workspaces where name = 'Slug race'), 1::bigint,
  'the failed create leaves no workspace behind');

drop trigger slug_race_competitor on public.workspaces;

select * from finish();
rollback;
