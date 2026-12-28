-- A repository keeps its ID and its factory when it is assigned to a factory, when GitHub stops and
-- starts listing it, and when GitHub is disconnected and connected again. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.fixture_id(p_slot integer) returns uuid language sql immutable as $$
  select ('c1000000-0000-4000-8000-' || lpad(p_slot::text, 12, '0'))::uuid
$$;
-- Workspace 2 links the same GitHub installation and repositories as workspace 1.
insert into auth.users(id, email)
select pg_temp.fixture_id(n), 'repository-identity-' || n || '@example.test' from generate_series(1, 3) n;
insert into public.workspaces(id, slug, name)
select pg_temp.fixture_id(10 + n), 'repository-identity-' || n, 'Repository identity ' || n from generate_series(1, 2) n;
insert into public.workspace_members(workspace_id, user_id, kind, role) values
  (pg_temp.fixture_id(11), pg_temp.fixture_id(1), 'human', 'owner'),
  (pg_temp.fixture_id(12), pg_temp.fixture_id(2), 'human', 'owner'),
  (pg_temp.fixture_id(11), pg_temp.fixture_id(3), 'human', 'member');
create temp table docs_factory as
select (public.create_factory(pg_temp.fixture_id(11), pg_temp.fixture_id(1), 'Docs', 'docs')).id;

create function pg_temp.connect(p_workspace integer) returns void language sql as $$
  insert into public.github_installations(workspace_id, installation_id, installation_url, app_id, target_type,
    target_name, permissions)
  values (pg_temp.fixture_id(10 + p_workspace), 10135, 'https://github.com/settings/installations/10135', 1,
    'Organization', 'fixture', '{}');
$$;
-- The upsert `syncGitHubRepositoriesForWorkspace` sends: neither an ID nor a factory.
create function pg_temp.sync(p_workspace integer, p_repo_ids bigint[]) returns void language sql as $$
  insert into public.github_repositories(workspace_id, github_installation_id, repo_id, name, full_name, private,
    html_url, default_branch)
  select installation.workspace_id, installation.id, repo_id, 'r' || repo_id, 'fixture/r' || repo_id, true,
    'https://github.com/fixture/r' || repo_id, 'main'
  from public.github_installations installation cross join unnest(p_repo_ids) repo_id
  where installation.workspace_id = pg_temp.fixture_id(10 + p_workspace)
  on conflict (github_installation_id, repo_id) do update set full_name = excluded.full_name;
  delete from public.github_repositories
  where workspace_id = pg_temp.fixture_id(10 + p_workspace) and repo_id <> all(p_repo_ids);
$$;
create function pg_temp.listed(p_workspace integer default 1)
returns table(repo_id bigint, id uuid, factory_id uuid) language sql as $$
  select repository.repo_id, repository.id, repository.factory_id from public.github_repositories repository
  where repository.workspace_id = pg_temp.fixture_id(10 + p_workspace) order by repository.repo_id;
$$;

select pg_temp.connect(n), pg_temp.sync(n, array[1, 2, 3]) from generate_series(1, 2) n;
create temp table original as select 1 as workspace, * from pg_temp.listed(1)
union all select 2, * from pg_temp.listed(2);

-- The first revision of a skill in the default factory comes from repository 2, which the default factory uses nowhere else.
create temp table skill as
select (public.create_factory_skill(pg_temp.fixture_id(11), original.factory_id, pg_temp.fixture_id(1),
  'Release notes', 'release-notes', '# Release notes', 'repository',
  original.id || '@' || repeat('a', 40) || ':docs/SKILL.md')).id
from original where workspace = 1 and repo_id = 2;

create temp table assigned as
select public.provision_factory_serial_setup(pg_temp.fixture_id(11), docs_factory.id, pg_temp.fixture_id(1), 0,
  null, original.id) as id
from docs_factory cross join original where workspace = 1 and repo_id = 2;
select is((select id from assigned), (select id from original where workspace = 1 and repo_id = 2),
  'assigning a repository to a factory keeps its ID');
select results_eq(
  $$select left(revision.source_ref, 36)::uuid, repository.repo_id
    from public.factory_skill_revisions revision join skill using (id)
    left join public.github_repositories repository on repository.id = left(revision.source_ref, 36)::uuid$$,
  $$select id, 2::bigint from original where workspace = 1 and repo_id = 2$$,
  'a skill still names the repository it was imported from after that repository is assigned');

create temp table expected as
select repo_id, id, case when repo_id = 2 then (select docs_factory.id from docs_factory) else factory_id end as factory_id
from original where workspace = 1;
select results_eq('select * from pg_temp.listed()', 'select * from expected order by repo_id',
  'only the assigned repository changes factory');

-- GitHub stops listing repositories 2 and 3.
select pg_temp.sync(1, array[1]);
select results_eq('select repo_id from pg_temp.listed()', array[1::bigint],
  'a repository GitHub no longer lists has no row to read or use');
select pg_temp.sync(1, array[1, 2, 3]);
select results_eq('select * from pg_temp.listed()', 'select * from expected order by repo_id',
  'a repository GitHub lists again returns to its factory with its ID');
select pg_temp.sync(1, array[1, 2, 3]);
select results_eq('select * from pg_temp.listed()', 'select * from expected order by repo_id',
  'a repeated sync changes neither');

-- GitHub is disconnected and connected again.
delete from public.github_installations where workspace_id = pg_temp.fixture_id(11);
select is_empty('select * from pg_temp.listed()', 'disconnecting GitHub removes every repository row');
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = 'c1000000-0000-4000-8000-000000000001';
select is_empty($$select id from public.github_repositories$$, 'an owner reads no repository after the disconnection');
select throws_ok('select * from internal.github_repository_identities', '42501', null,
  'members cannot read which repositories were connected before');
reset role;
set local request.jwt.claim.role = 'service_role';
select results_eq('select * from pg_temp.listed(2)',
  $$select repo_id, id, factory_id from original where workspace = 2 order by repo_id$$,
  'another workspace on the same installation keeps its own repositories');
select pg_temp.connect(1), pg_temp.sync(1, array[1, 2, 3, 4]);
select results_eq('select * from pg_temp.listed() where repo_id < 4', 'select * from expected order by repo_id',
  'connecting GitHub again returns each repository to its factory with its ID');
select is((select factory_id from pg_temp.listed() where repo_id = 4),
  (select factory_id from original where workspace = 1 and repo_id = 1),
  'a repository the workspace never had goes to the default factory');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = 'c1000000-0000-4000-8000-000000000003';
select results_eq('select repo_id from public.github_repositories order by repo_id', array[1, 3, 4]::bigint[],
  'a default-factory member cannot read the returned repository of a factory they are not in');
reset role;
set local request.jwt.claim.role = 'service_role';

-- An archived factory takes back a repository it had, and still refuses to be given a new one.
select pg_temp.sync(1, array[1, 3, 4]);
select status from public.archive_factory(pg_temp.fixture_id(11), (select id from docs_factory), pg_temp.fixture_id(1));
select lives_ok('select pg_temp.sync(1, array[1, 2, 3, 4])',
  'a returning repository of an archived factory does not fail the sync');
select results_eq('select * from pg_temp.listed() where repo_id < 4', 'select * from expected order by repo_id',
  'the returned repository belongs to its archived factory');
select throws_ok($$insert into public.github_repositories(workspace_id, factory_id, github_installation_id, repo_id,
    name, full_name, private, html_url)
  select installation.workspace_id, docs_factory.id, installation.id, 5, 'r5', 'fixture/r5', true, 'https://github.com/fixture/r5'
  from public.github_installations installation cross join docs_factory
  where installation.workspace_id = pg_temp.fixture_id(11)$$,
  'P0011', 'Factory is archived.', 'an archived factory still refuses a new repository');

-- Nothing about the repositories outlives the workspace.
select lives_ok($$delete from public.workspaces where id = pg_temp.fixture_id(12)$$,
  'a workspace with remembered repositories can be deleted');
select is((select count(*) from internal.github_repository_identities where workspace_id = pg_temp.fixture_id(12)),
  0::bigint, 'deleting a workspace forgets its repositories');

select * from finish();
rollback;
