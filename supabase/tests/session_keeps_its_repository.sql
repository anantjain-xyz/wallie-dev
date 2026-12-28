-- A session's repository is the one it records. A repository its workspace links, selects or names
-- in a pull request later never becomes the session's. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

create temp table started as select 'without a repository' as kind, created.* from public.create_session_with_first_job(
  pg_temp.fx(2), pg_temp.fx(3), 'No repository', 'Do something', 'codex', 'gpt-5.5') created;

insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
values (pg_temp.fx(61), pg_temp.fx(2), pg_temp.fx(5), 1067061, 'later', 'fixture/later', true, 'https://github.test/later', 'main');
insert into public.workspace_repository_profiles(workspace_id, github_repository_id, is_primary) values (pg_temp.fx(2), pg_temp.fx(61), true);
insert into public.workspace_onboarding(workspace_id, selected_github_repository_id) values (pg_temp.fx(2), pg_temp.fx(61))
on conflict (workspace_id) do update set selected_github_repository_id = excluded.selected_github_repository_id;
insert into started select 'with a repository', created.* from public.create_session_with_first_job(
  pg_temp.fx(2), pg_temp.fx(3), 'Own repository', 'Do something', 'codex', 'gpt-5.5',
  session_github_repository_id => pg_temp.fx(6)) created;
insert into public.session_pull_requests(session_id, workspace_id, github_repository_id, branch_name)
select session_id, pg_temp.fx(2), pg_temp.fx(61), 'fixture/' || session_number from started;

set local "request.jwt.claim.role" = 'authenticated';
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(1), 'role', 'authenticated')::text, true);
create temp table shown as select kind, public.get_session_detail_page(workspace_slug, session_number) -> 'activity' as activity from started;
select is((select activity - 'sessionId' - 'workspaceId' from shown where kind = 'without a repository'),
  '{"repository": null, "sessionGithubRepositoryId": null}'::jsonb,
  'a session started without a repository has none after its workspace links, selects and names one in a pull request');
select is((select jsonb_build_array(activity ->> 'sessionGithubRepositoryId', activity #>> '{repository,fullName}') from shown where kind = 'with a repository'),
  jsonb_build_array(pg_temp.fx(6), 'fixture/generated'),
  'a session shows the repository it records, whatever its workspace and pull request name');

select * from finish();
rollback;
