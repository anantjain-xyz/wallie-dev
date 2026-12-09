begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- ensure_own_profile stores the caller's auth.users.email as
-- profiles.primary_email and ignores the actor_email argument, so a user
-- cannot choose the email that create_workspace copies into
-- workspace_members.email.

create function pg_temp.prof_id(slot integer) returns uuid language sql immutable as $$
  select ('5f340000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- 1 has an Auth email and no profile, 2 has an Auth email and a profile that
-- already holds a different address, 3 has no Auth email (phone sign-in).
insert into auth.users(id, email) values
  (pg_temp.prof_id(1), 'profile-real-one@example.test'),
  (pg_temp.prof_id(2), 'profile-real-two@example.test'),
  (pg_temp.prof_id(3), null);
insert into public.profiles(id, primary_email, full_name) values
  (pg_temp.prof_id(2), 'stale-chosen@example.test', 'Existing Two'),
  (pg_temp.prof_id(3), 'kept@example.test', null);

-- Catalog: unchanged signature and authority ---------------------------------

select results_eq(
  $$select pg_get_function_arguments(p.oid), p.prorettype::regtype::text, p.prosecdef, p.proconfig = array['search_path=""'],
      p.proowner::regrole::text
    from pg_proc p where p.oid = 'public.ensure_own_profile(text,text,text)'::regprocedure$$,
  $$values ('actor_email text DEFAULT NULL::text, actor_full_name text DEFAULT NULL::text, actor_avatar_url text DEFAULT NULL::text',
    'profiles', true, true, 'postgres')$$,
  'ensure_own_profile keeps its signature, return type, and definer settings');
select is(
  array(select r from unnest(array['anon', 'authenticated', 'service_role']) r
        where has_function_privilege(r, 'public.ensure_own_profile(text,text,text)', 'EXECUTE') order by r),
  array['authenticated'],
  'only authenticated can execute ensure_own_profile');

-- A forged email is ignored ---------------------------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000001';

select results_eq(
  $$select (p).id, (p).primary_email, (p).full_name, (p).avatar_url
    from (select public.ensure_own_profile('victim@example.test', 'Profile One',
      'https://provider.example/one.png') as p) call$$,
  $$values (pg_temp.prof_id(1), 'profile-real-one@example.test'::text, 'Profile One'::text,
    'https://provider.example/one.png'::text)$$,
  'a new profile stores the Auth email, not the caller-chosen one; name and avatar are unchanged');

select is(
  (public.ensure_own_profile('profile-real-one@example.test', null, null)).primary_email,
  'profile-real-one@example.test',
  'the app''s call with the caller''s own Auth email still works');
select is(
  (public.ensure_own_profile()).primary_email,
  'profile-real-one@example.test',
  'a call without an email still resolves the Auth email');
select is(
  (public.ensure_own_profile('   ', null, null)).primary_email,
  'profile-real-one@example.test',
  'a blank email argument changes nothing');
reset role;

select is(
  (select primary_email from public.profiles where id = pg_temp.prof_id(1)),
  'profile-real-one@example.test',
  'the stored profile email is the Auth email');

-- An existing profile is corrected to the Auth email --------------------------

set local role authenticated;
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000002';
select results_eq(
  $$select (p).primary_email, (p).full_name
    from (select public.ensure_own_profile('another-victim@example.test', 'Provider Two', null) as p) call$$,
  $$values ('profile-real-two@example.test'::text, 'Existing Two'::text)$$,
  'an existing profile email is replaced by the Auth email; an existing name is kept');
reset role;

-- No Auth email: the stored email is kept, never the argument ---------------

set local role authenticated;
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000003';
select is(
  (public.ensure_own_profile('chosen@example.test', 'Phone User', null)).primary_email,
  'kept@example.test',
  'a user without an Auth email keeps the stored profile email and cannot set one');
reset role;
delete from public.profiles where id = pg_temp.prof_id(3);
set local role authenticated;
select is(
  (public.ensure_own_profile('chosen@example.test', 'Phone User', null)).primary_email,
  null::text,
  'a new profile for a user without an Auth email has no email');
reset role;

-- create_workspace copies the verified email into the membership -------------

-- The last profile call before workspace creation passes a chosen address.
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000001';
select is(
  (public.ensure_own_profile('victim@example.test', null, null)).primary_email,
  'profile-real-one@example.test',
  'a repeated call with a chosen email keeps the Auth email');
reset role;

set local request.jwt.claim.role = 'service_role';
set local role service_role;
create temp table prof_workspace as
select (public.create_workspace(pg_temp.prof_id(1), 'Profile email workspace', 'profile-email-ws',
  'victim@example.test', 'Profile One', null)).id;
reset role;
select is(
  (select member.email from public.workspace_members member
   where member.workspace_id = (select id from prof_workspace) and member.user_id = pg_temp.prof_id(1)),
  'profile-real-one@example.test',
  'the workspace owner membership carries the Auth email, not a caller-chosen one');

-- Unauthenticated callers are refused ----------------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'anon';
set local request.jwt.claim.sub = '';
select throws_ok($$select public.ensure_own_profile('anyone@example.test')$$, '42501', null,
  'a call without an authenticated user is refused');
reset role;

select * from finish();
rollback;
