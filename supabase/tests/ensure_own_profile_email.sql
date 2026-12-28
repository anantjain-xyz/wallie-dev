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

-- A changed Auth email reaches the memberships co-workers see ----------------

-- User 1 owns one workspace, is a plain member of a second and was removed from
-- a third. User 2 shares the second one.
insert into public.workspaces(id, slug, name) values
  (pg_temp.prof_id(11), 'profile-email-shared', 'Shared'),
  (pg_temp.prof_id(12), 'profile-email-left', 'Left');
insert into public.workspace_members(workspace_id, user_id, kind, role, email, full_name, is_active) values
  (pg_temp.prof_id(11), pg_temp.prof_id(1), 'human', 'member', 'profile-real-one@example.test', null, true),
  (pg_temp.prof_id(11), pg_temp.prof_id(2), 'human', 'member', 'profile-real-two@example.test', 'Existing Two', true),
  (pg_temp.prof_id(12), pg_temp.prof_id(1), 'human', 'member', 'profile-real-one@example.test', null, false);
insert into public.workspace_invitations(workspace_id, email, role, token_hash, invited_by_member_id, expires_at)
select pg_temp.prof_id(12), 'profile-real-one@example.test', 'member', repeat('a', 64), member.id, now() + interval '1 day'
from public.workspace_members member where member.workspace_id = pg_temp.prof_id(12);

update auth.users set email = 'profile-new-one@example.test' where id = pg_temp.prof_id(1);
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000001';
select is(
  (public.ensure_own_profile('victim@example.test', null, null)).primary_email,
  'profile-new-one@example.test',
  'the profile follows a changed Auth email');
reset role;

-- What the shared workspace's Members list reads, as the co-worker.
set local role authenticated;
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000002';
select results_eq(
  $$select user_id, email from public.workspace_members
    where workspace_id = pg_temp.prof_id(11) and is_active order by user_id$$,
  $$values (pg_temp.prof_id(1), 'profile-new-one@example.test'::text),
    (pg_temp.prof_id(2), 'profile-real-two@example.test'::text)$$,
  'a co-worker sees the changed Auth email, and only that person''s row changed');
reset role;
select is(
  (select member.email from public.workspace_members member
   where member.workspace_id = (select id from prof_workspace) and member.user_id = pg_temp.prof_id(1)),
  'profile-new-one@example.test',
  'every active membership of the person carries the changed Auth email');
select is(
  (select email from public.workspace_members
   where workspace_id = pg_temp.prof_id(12) and user_id = pg_temp.prof_id(1)),
  'profile-real-one@example.test',
  'a workspace the person was removed from does not learn the new email');
select is(
  (select email from public.workspace_invitations where workspace_id = pg_temp.prof_id(12)),
  'profile-real-one@example.test',
  'a pending invitation stays addressed to the email it was sent to');

-- A membership that is already behind is corrected even when the profile is not.
update public.workspace_members set email = 'profile-real-one@example.test'
where workspace_id = pg_temp.prof_id(11) and user_id = pg_temp.prof_id(1);
set local role authenticated;
set local request.jwt.claim.sub = '5f340000-0000-4000-8000-000000000001';
select public.ensure_own_profile();
reset role;
select is(
  (select email from public.workspace_members
   where workspace_id = pg_temp.prof_id(11) and user_id = pg_temp.prof_id(1)),
  'profile-new-one@example.test',
  'a membership left behind by an earlier change catches up on the next visit');

-- An account without an Auth email never erases a membership email.
update auth.users set email = null where id = pg_temp.prof_id(1);
set local role authenticated;
select public.ensure_own_profile('victim@example.test', null, null);
reset role;
select is(
  (select email from public.workspace_members
   where workspace_id = pg_temp.prof_id(11) and user_id = pg_temp.prof_id(1)),
  'profile-new-one@example.test',
  'an account without an Auth email keeps its membership email');

-- Unauthenticated callers are refused ----------------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'anon';
set local request.jwt.claim.sub = '';
select throws_ok($$select public.ensure_own_profile('anyone@example.test')$$, '42501', null,
  'a call without an authenticated user is refused');
reset role;

select * from finish();
rollback;
