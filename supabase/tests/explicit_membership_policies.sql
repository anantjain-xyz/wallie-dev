-- What each kind of caller sees through the SELECT policies that call a membership
-- helper: repository metadata, sandbox capability checks and OAuth grants.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.emp_id(n integer) returns uuid language sql immutable as $$
  select ('5ee00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Users 1-7: W1 owner, W1 admin, W1 member granted the restricted factory,
-- W1 member without it, inactive W1 member granted the restricted factory,
-- W2 owner, and a user with no membership.
insert into auth.users(id, email)
select pg_temp.emp_id(n), 'membership-policy-' || n || '@example.test' from generate_series(1, 7) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.emp_id(101), 'membership-policy-one', 'Membership policy one'),
  (pg_temp.emp_id(102), 'membership-policy-two', 'Membership policy two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.emp_id(201), pg_temp.emp_id(101), pg_temp.emp_id(1), 'human', 'owner', true),
  (pg_temp.emp_id(202), pg_temp.emp_id(101), pg_temp.emp_id(2), 'human', 'admin', true),
  (pg_temp.emp_id(203), pg_temp.emp_id(101), pg_temp.emp_id(3), 'human', 'member', true),
  (pg_temp.emp_id(204), pg_temp.emp_id(101), pg_temp.emp_id(4), 'human', 'member', true),
  (pg_temp.emp_id(205), pg_temp.emp_id(101), pg_temp.emp_id(5), 'human', 'member', true),
  (pg_temp.emp_id(206), pg_temp.emp_id(102), pg_temp.emp_id(6), 'human', 'owner', true);

insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.emp_id(301), pg_temp.emp_id(101), 'Restricted', 'membership-restricted', false);
insert into public.factory_members(workspace_id, factory_id, member_id, role, granted_by_member_id) values
  (pg_temp.emp_id(101), pg_temp.emp_id(301), pg_temp.emp_id(203), 'member', pg_temp.emp_id(201)),
  (pg_temp.emp_id(101), pg_temp.emp_id(301), pg_temp.emp_id(205), 'member', pg_temp.emp_id(201));
update public.workspace_members set is_active = false where id = pg_temp.emp_id(205);

insert into public.github_installations(
  id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions
) values
  (pg_temp.emp_id(401), pg_temp.emp_id(101), 5553001, 'https://github.com/installations/1', 5501,
    'Organization', 'one', '{}'),
  (pg_temp.emp_id(402), pg_temp.emp_id(102), 5553002, 'https://github.com/installations/2', 5502,
    'Organization', 'two', '{}');
-- Repositories: 501 in W1's default factory, 502 in W1's restricted factory,
-- 503 in W2's default factory.
insert into public.github_repositories(
  id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch
)
select pg_temp.emp_id(repo.n), repo.workspace_id,
  coalesce(repo.factory_id, (select factory.id from public.factories factory
    where factory.workspace_id = repo.workspace_id and factory.is_default)),
  repo.installation_id, 5553000 + repo.n, 'repo-' || repo.n, 'fixture/repo-' || repo.n, true,
  'https://github.com/fixture/repo-' || repo.n, 'main'
from (values
  (501, pg_temp.emp_id(101), null::uuid, pg_temp.emp_id(401)),
  (502, pg_temp.emp_id(101), pg_temp.emp_id(301), pg_temp.emp_id(401)),
  (503, pg_temp.emp_id(102), null::uuid, pg_temp.emp_id(402))
) repo(n, workspace_id, factory_id, installation_id);

insert into public.repository_onboarding_status(id, workspace_id, github_repository_id)
select pg_temp.emp_id(600 + n), repository.workspace_id, repository.id
from generate_series(1, 3) n
join public.github_repositories repository on repository.id = pg_temp.emp_id(500 + n);
insert into public.workspace_repository_profiles(id, workspace_id, github_repository_id, is_primary)
select pg_temp.emp_id(700 + n), repository.workspace_id, repository.id, false
from generate_series(1, 3) n
join public.github_repositories repository on repository.id = pg_temp.emp_id(500 + n);
-- Capability checks: one per repository, a pinned-definition check (only
-- managers see it) and a check with no repository (only managers see it).
insert into public.sandbox_capability_checks(id, workspace_id, github_repository_id)
select pg_temp.emp_id(800 + n), repository.workspace_id, repository.id
from generate_series(1, 3) n
join public.github_repositories repository on repository.id = pg_temp.emp_id(500 + n);
insert into public.sandbox_capability_checks(id, workspace_id, github_repository_id, factory_definition_digest) values
  (pg_temp.emp_id(804), pg_temp.emp_id(101), pg_temp.emp_id(502), repeat('a', 64)),
  (pg_temp.emp_id(805), pg_temp.emp_id(101), null, null);

-- OAuth grants consented by members 203, 204, the inactive 205, and W2's 206.
insert into public.factory_oauth_clients(id, workspace_id, name, redirect_uris, allowed_scopes, created_by_member_id)
values
  (pg_temp.emp_id(901), pg_temp.emp_id(101), 'Client one', '{https://example.test/one}', '{sessions:read}',
    pg_temp.emp_id(201)),
  (pg_temp.emp_id(902), pg_temp.emp_id(102), 'Client two', '{https://example.test/two}', '{sessions:read}',
    pg_temp.emp_id(206));
insert into public.factory_oauth_grants(id, client_id, workspace_id, consenting_member_id, scopes, created_at, expires_at)
values
  (pg_temp.emp_id(911), pg_temp.emp_id(901), pg_temp.emp_id(101), pg_temp.emp_id(203), '{sessions:read}',
    now(), now() + interval '1 day'),
  (pg_temp.emp_id(912), pg_temp.emp_id(901), pg_temp.emp_id(101), pg_temp.emp_id(204), '{sessions:read}',
    now(), now() + interval '1 day'),
  (pg_temp.emp_id(913), pg_temp.emp_id(901), pg_temp.emp_id(101), pg_temp.emp_id(205), '{sessions:read}',
    now(), now() + interval '1 day'),
  (pg_temp.emp_id(914), pg_temp.emp_id(902), pg_temp.emp_id(102), pg_temp.emp_id(206), '{sessions:read}',
    now(), now() + interval '1 day');

select ok(
  (select count(*) from public.workspace_members where id = pg_temp.emp_id(205) and not is_active) = 1
  and (select count(*) from public.factory_members
    where member_id = pg_temp.emp_id(205) and factory_id = pg_temp.emp_id(301) and revoked_at is null) = 1,
  'the inactive member still holds an unrevoked restricted factory grant');

create temp table observed(user_n integer, table_name text, id uuid);
grant insert on observed to authenticated;
create function pg_temp.observe(user_n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', pg_temp.emp_id(user_n)::text, true);
  set local role authenticated;
  insert into observed
  select user_n, 'repository_onboarding_status', id from public.repository_onboarding_status
  where id between pg_temp.emp_id(600) and pg_temp.emp_id(699)
  union all
  select user_n, 'workspace_repository_profiles', id from public.workspace_repository_profiles
  where id between pg_temp.emp_id(700) and pg_temp.emp_id(799)
  union all
  select user_n, 'sandbox_capability_checks', id from public.sandbox_capability_checks
  where id between pg_temp.emp_id(800) and pg_temp.emp_id(899)
  union all
  select user_n, 'factory_oauth_grants', id from public.factory_oauth_grants
  where id between pg_temp.emp_id(900) and pg_temp.emp_id(999);
  reset role;
  perform set_config('request.jwt.claim.role', 'service_role', true);
end;
$$;
select pg_temp.observe(n) from generate_series(1, 7) n;

select is(coalesce((select array_agg(right(id::text, 3)::integer order by id) from observed
    where observed.user_n = expected.user_n and observed.table_name = expected.table_name), '{}'),
  expected.ids, format('%s: %s', expected.table_name, expected.title))
from (values
  ('repository_onboarding_status', 1, array[601, 602], 'an owner sees both of the workspace''s repositories'),
  ('repository_onboarding_status', 2, array[601, 602], 'an admin sees both of the workspace''s repositories'),
  ('repository_onboarding_status', 3, array[601, 602], 'a member granted the restricted factory sees its repository too'),
  ('repository_onboarding_status', 4, array[601], 'a member without the restricted factory sees only the default factory''s repository'),
  ('repository_onboarding_status', 5, '{}', 'an inactive member sees nothing despite a factory grant'),
  ('repository_onboarding_status', 6, array[603], 'another workspace''s owner sees only their own workspace'),
  ('repository_onboarding_status', 7, '{}', 'a user without membership sees nothing'),
  ('workspace_repository_profiles', 1, array[701, 702], 'an owner sees both of the workspace''s repositories'),
  ('workspace_repository_profiles', 2, array[701, 702], 'an admin sees both of the workspace''s repositories'),
  ('workspace_repository_profiles', 3, array[701, 702], 'a member granted the restricted factory sees its repository too'),
  ('workspace_repository_profiles', 4, array[701], 'a member without the restricted factory sees only the default factory''s repository'),
  ('workspace_repository_profiles', 5, '{}', 'an inactive member sees nothing despite a factory grant'),
  ('workspace_repository_profiles', 6, array[703], 'another workspace''s owner sees only their own workspace'),
  ('workspace_repository_profiles', 7, '{}', 'a user without membership sees nothing'),
  ('sandbox_capability_checks', 1, array[801, 802, 804, 805], 'an owner also sees pinned and repository-less checks'),
  ('sandbox_capability_checks', 2, array[801, 802, 804, 805], 'an admin also sees pinned and repository-less checks'),
  ('sandbox_capability_checks', 3, array[801, 802], 'a member sees unpinned checks of repositories they can access'),
  ('sandbox_capability_checks', 4, array[801], 'a member without the restricted factory sees only the default factory''s check'),
  ('sandbox_capability_checks', 5, '{}', 'an inactive member sees nothing despite a factory grant'),
  ('sandbox_capability_checks', 6, array[803], 'another workspace''s owner sees only their own workspace'),
  ('sandbox_capability_checks', 7, '{}', 'a user without membership sees nothing'),
  ('factory_oauth_grants', 1, array[911, 912, 913], 'an owner sees every grant in the workspace'),
  ('factory_oauth_grants', 2, array[911, 912, 913], 'an admin sees every grant in the workspace'),
  ('factory_oauth_grants', 3, array[911], 'a member sees only the grant they consented to'),
  ('factory_oauth_grants', 4, array[912], 'another member sees only the grant they consented to'),
  ('factory_oauth_grants', 5, '{}', 'an inactive member no longer sees the grant they consented to'),
  ('factory_oauth_grants', 6, array[914], 'another workspace''s owner sees only their own workspace''s grant'),
  ('factory_oauth_grants', 7, '{}', 'a user without membership sees nothing')
) expected(table_name, user_n, ids, title);

select * from finish();
rollback;
