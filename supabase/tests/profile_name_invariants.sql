-- Who may change a person's name and where it shows, checked over generated profiles, provider
-- metadata and memberships. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.pni_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('b835e328-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
-- Missing, blank, padded, ordinary, longest allowed and too long names.
create function pg_temp.some_name(seed text) returns text language sql immutable as $$
  select (array[null, '', '   ', 'Ada Lovelace', '  Zoë Müller ', repeat('é', 100), repeat('x', 101), 'Name ' || md5(seed)])
    [1 + pg_temp.pick(seed, 8)]
$$;
create function pg_temp.some_avatar(seed text) returns text language sql immutable as $$
  select (array[null, '', ' ', 'https://avatars.example/' || md5(seed) || '.png'])[1 + pg_temp.pick(seed, 4)]
$$;
create function pg_temp.is_valid_name(name text) returns boolean language sql immutable as $$
  select coalesce(char_length(btrim(name)) between 1 and 100, false)
$$;

create temp table person as select slot, pg_temp.pni_id(1, slot) as id from generate_series(1, 240) slot;
insert into auth.users(id, email)
select id, case when pg_temp.pick('auth email' || slot, 3) > 0 then 'profile-name-' || slot || '@example.test' end from person;
insert into public.profiles(id, primary_email, full_name, avatar_url, avatar_overridden)
select id, case when pg_temp.pick('stored email' || slot, 3) > 0 then 'stored-' || slot || '@example.test' end,
  pg_temp.some_name('stored' || slot), nullif(btrim(pg_temp.some_avatar('stored' || slot)), ''), pg_temp.pick('override' || slot, 4) = 0
from person where pg_temp.pick('has profile' || slot, 8) > 0;
insert into public.workspaces(id, slug, name)
select pg_temp.pni_id(2, slot), 'profile-name-' || slot, 'Profile names' from generate_series(1, 3) slot;
-- Nobody belongs to workspace 3 yet; the others hold active and inactive, named and unnamed members.
insert into public.workspace_members(workspace_id, user_id, kind, role, full_name, is_active)
select pg_temp.pni_id(2, workspace), id, 'human', 'member',
  (array[null, '', '  ', 'Chosen here'])[1 + pg_temp.pick('member' || workspace || '/' || slot, 4)],
  pg_temp.pick('active' || workspace || '/' || slot, 4) > 0
from person cross join generate_series(1, 2) workspace where pg_temp.pick('joined' || workspace || '/' || slot, 4) > 0;
create temp table before as select person.slot, profile.* from person join public.profiles profile using (id);

-- Each person takes one step that touches a name; "affected" is where the step must show it.
create temp table affected(slot integer, step text, workspace_id uuid);
do $$
declare who record; step text; joined uuid; answer jsonb;
begin
  for who in select person.*, users.email from person join auth.users users using (id) order by slot loop
    step := (array['sign in', 'edit', 'accept', 'create'])[1 + who.slot % 4];
    if step = 'sign in' then
      perform set_config('request.jwt.claim.sub', who.id::text, true), set_config('request.jwt.claim.role', 'authenticated', true);
      perform public.ensure_own_profile(who.email, pg_temp.some_name('metadata' || who.slot), pg_temp.some_avatar('metadata' || who.slot));
      perform set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true);
      insert into affected select who.slot, step, member.workspace_id from public.workspace_members member where member.user_id = who.id;
    elsif step = 'edit' then
      perform public.update_user_profile(who.id, 'Edited ' || who.slot);
      insert into affected select who.slot, step, member.workspace_id from public.workspace_members member where member.user_id = who.id;
    elsif step = 'accept' then
      joined := pg_temp.pni_id(2, 1 + pg_temp.pick('invited to' || who.slot, 3));
      insert into public.workspace_invitations(workspace_id, email, token_hash, expires_at)
      values (joined, 'invited-' || who.slot || '@example.test', 'profile-name-' || who.slot, now() + interval '1 day');
      answer := public.accept_workspace_invitation('profile-name-' || who.slot, who.id, 'invited-' || who.slot || '@example.test',
        pg_temp.some_name('metadata' || who.slot), pg_temp.some_avatar('metadata' || who.slot));
      if answer->>'ok' is distinct from 'true' then raise exception 'Invitation refused: %', answer; end if;
      insert into affected values (who.slot, step, joined);
    else
      insert into affected select who.slot, step, created.id from public.create_workspace(who.id, 'Created by ' || who.slot,
        actor_full_name => pg_temp.some_name('metadata' || who.slot)) created;
    end if;
  end loop;
end;
$$;

-- Fix: b835e328 (#380)
select is_empty($$
  select before.slot, before.full_name as name, profile.full_name as name_after, before.primary_email as email,
    profile.primary_email as email_after, before.avatar_url as avatar, profile.avatar_url as avatar_after
  from before join affected on affected.slot = before.slot and affected.step = 'sign in' join public.profiles profile using (id)
  where (btrim(before.full_name) <> '' and profile.full_name is distinct from btrim(before.full_name))
    or (before.primary_email is not null and profile.primary_email is null)
    or (before.avatar_url is not null and profile.avatar_url is null)
$$, 'a sign-in never changes a stored profile name beyond trimming it and never erases a stored email or avatar');

-- Fix: b835e328 (#380)
select is_empty($$
  select affected.slot, affected.step, profile.full_name as profile_name, member.full_name as member_name
  from affected join person using (slot) join public.profiles profile on profile.id = person.id
  join public.workspace_members member on (member.user_id, member.workspace_id) = (person.id, affected.workspace_id)
  where member.kind = 'human' and pg_temp.is_valid_name(profile.full_name) and coalesce(btrim(member.full_name), '') = ''
$$, 'after a sign-in, name edit, accepted invitation or new workspace, a person with a valid profile name has a name in that workspace');
select ok((select count(*) = 4 and min(cases) >= 40 from (select count(*) cases from affected group by step) steps),
  'the generated people cover every step');

select * from finish();
rollback;
