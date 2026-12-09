-- Migration 20261220182500 makes four SELECT policies call a membership helper
-- directly. This proves each caller sees exactly the rows the previous USING
-- clauses admitted. The previous clauses are evaluated as the same caller over
-- an unfiltered snapshot of the fixture rows, so they read
-- public.github_repositories and public.workspace_members through those
-- tables' own RLS policies, as the old policy subqueries did.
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

-- Unfiltered snapshots of the fixture rows, readable by authenticated.
create temp table policy_rows(table_name text, id uuid, workspace_id uuid, github_repository_id uuid,
  factory_definition_digest text, consenting_member_id uuid);
insert into policy_rows(table_name, id, workspace_id, github_repository_id)
select 'repository_onboarding_status', id, workspace_id, github_repository_id
from public.repository_onboarding_status where id between pg_temp.emp_id(600) and pg_temp.emp_id(699)
union all
select 'workspace_repository_profiles', id, workspace_id, github_repository_id
from public.workspace_repository_profiles where id between pg_temp.emp_id(700) and pg_temp.emp_id(799);
insert into policy_rows(table_name, id, workspace_id, github_repository_id, factory_definition_digest)
select 'sandbox_capability_checks', id, workspace_id, github_repository_id, factory_definition_digest
from public.sandbox_capability_checks where id between pg_temp.emp_id(800) and pg_temp.emp_id(899);
insert into policy_rows(table_name, id, workspace_id, consenting_member_id)
select 'factory_oauth_grants', id, workspace_id, consenting_member_id
from public.factory_oauth_grants where id between pg_temp.emp_id(900) and pg_temp.emp_id(999);
grant select on policy_rows to authenticated;

-- What the caller sees through RLS, and what the previous policies admitted,
-- both evaluated as the caller. The repository metadata tables also have a
-- FOR ALL manager policy (internal.can_manage_workspace), unchanged here.
create temp table policy_observations(user_n integer, table_name text, id uuid, source text);
grant insert on policy_observations to authenticated;

create function pg_temp.observe(user_n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', pg_temp.emp_id(user_n)::text, true);
  set local role authenticated;

  insert into policy_observations
  select user_n, 'repository_onboarding_status', id, 'actual' from public.repository_onboarding_status
  where id between pg_temp.emp_id(600) and pg_temp.emp_id(699)
  union all
  select user_n, 'workspace_repository_profiles', id, 'actual' from public.workspace_repository_profiles
  where id between pg_temp.emp_id(700) and pg_temp.emp_id(799)
  union all
  select user_n, 'sandbox_capability_checks', id, 'actual' from public.sandbox_capability_checks
  where id between pg_temp.emp_id(800) and pg_temp.emp_id(899)
  union all
  select user_n, 'factory_oauth_grants', id, 'actual' from public.factory_oauth_grants
  where id between pg_temp.emp_id(900) and pg_temp.emp_id(999);

  insert into policy_observations
  select user_n, candidate.table_name, candidate.id, 'previous'
  from policy_rows candidate
  where candidate.table_name in ('repository_onboarding_status', 'workspace_repository_profiles')
    and (
      exists (
        select 1 from public.github_repositories repository
        where repository.id = candidate.github_repository_id and repository.workspace_id = candidate.workspace_id
      )
      or internal.can_manage_workspace(candidate.workspace_id)
    )
  union all
  select user_n, candidate.table_name, candidate.id, 'previous'
  from policy_rows candidate
  where candidate.table_name = 'sandbox_capability_checks'
    and (
      (candidate.factory_definition_digest is null and exists (
        select 1 from public.github_repositories repository
        where repository.id = candidate.github_repository_id and repository.workspace_id = candidate.workspace_id
      ))
      or internal.can_manage_workspace(candidate.workspace_id)
    )
  union all
  select user_n, candidate.table_name, candidate.id, 'previous'
  from policy_rows candidate
  where candidate.table_name = 'factory_oauth_grants'
    and exists (
      select 1 from public.workspace_members member
      where member.workspace_id = candidate.workspace_id
        and member.user_id = (select auth.uid())
        and member.kind = 'human'::public.member_kind
        and member.is_active
        and (
          member.id = candidate.consenting_member_id
          or member.role = any (array['owner'::public.member_role, 'admin'::public.member_role])
        )
    );

  reset role;
  perform set_config('request.jwt.claim.role', 'service_role', true);
end;
$$;

select pg_temp.observe(n) from generate_series(1, 7) n;

select set_eq(
  $$select user_n, table_name, id from policy_observations where source = 'actual'$$,
  $$select user_n, table_name, id from policy_observations where source = 'previous'$$,
  'every caller sees exactly the rows the previous USING clauses admitted'
);

-- The fixture is not vacuous: each caller's visible set, per table.
create function pg_temp.visible(user_n integer, target text) returns integer[] language sql as $$
  select coalesce(array_agg(
    (right(id::text, 3))::integer order by id
  ), '{}') from policy_observations
  where source = 'actual' and policy_observations.user_n = visible.user_n and table_name = target
$$;

select is(pg_temp.visible(1, 'repository_onboarding_status'), array[601, 602],
  'a W1 owner sees onboarding status for both W1 repositories');
select is(pg_temp.visible(2, 'workspace_repository_profiles'), array[701, 702],
  'a W1 admin sees profiles for both W1 repositories');
select is(pg_temp.visible(3, 'repository_onboarding_status'), array[601, 602],
  'a member granted the restricted factory sees its repository metadata');
select is(pg_temp.visible(4, 'repository_onboarding_status'), array[601],
  'a member without the restricted factory sees only the default factory repository');
select is(pg_temp.visible(4, 'workspace_repository_profiles'), array[701],
  'profiles follow the same factory scope');
select is(pg_temp.visible(3, 'sandbox_capability_checks'), array[801, 802],
  'a member sees unpinned capability checks of repositories they can access');
select is(pg_temp.visible(1, 'sandbox_capability_checks'), array[801, 802, 804, 805],
  'a manager also sees pinned and repository-less capability checks');
select is(pg_temp.visible(5, 'repository_onboarding_status'), '{}'::integer[],
  'an inactive member sees no repository metadata despite a factory grant');
select is(pg_temp.visible(6, 'repository_onboarding_status'), array[603],
  'another workspace''s owner sees only their own workspace');
select is(pg_temp.visible(7, 'sandbox_capability_checks'), '{}'::integer[],
  'a user without membership sees no capability checks');

select is(pg_temp.visible(1, 'factory_oauth_grants'), array[911, 912, 913],
  'a workspace owner sees every grant in the workspace');
select is(pg_temp.visible(2, 'factory_oauth_grants'), array[911, 912, 913],
  'a workspace admin sees every grant in the workspace');
select is(pg_temp.visible(3, 'factory_oauth_grants'), array[911],
  'an ordinary member sees only the grant they consented to');
select is(pg_temp.visible(5, 'factory_oauth_grants'), '{}'::integer[],
  'an inactive member no longer sees the grant they consented to');
select is(pg_temp.visible(6, 'factory_oauth_grants'), array[914],
  'another workspace''s owner sees only their own workspace''s grants');
select is(pg_temp.visible(7, 'factory_oauth_grants'), '{}'::integer[],
  'a user without membership sees no grants');

select * from finish();
rollback;
