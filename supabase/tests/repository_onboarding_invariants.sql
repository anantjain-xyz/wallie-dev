begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.id(slot integer) returns uuid language sql immutable as $$
  select ('af140000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into public.workspaces (id, name, slug)
values (pg_temp.id(1), 'Setup active', 'setup-invariants-active'), (pg_temp.id(2), 'Setup deleting', 'setup-invariants-deleting');
insert into public.github_installations
  (id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
select pg_temp.id(10 + slot), pg_temp.id(slot), 981420 + slot, 'https://github.com/installations/' || 981420 + slot,
  9814, 'Organization', 'Setup', '{}' from generate_series(1, 2) slot;
insert into public.github_repositories
  (id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url)
select pg_temp.id(slot * 100 + repository), pg_temp.id(slot), pg_temp.id(10 + slot), 981400 + slot * 100 + repository,
  'r' || repository, 'setup-' || slot || '/r' || repository, true, 'https://github.com/setup-' || slot || '/r' || repository
from generate_series(1, 2) slot cross join generate_series(1, 5) repository;
create temp table statuses as
  select ordinality::integer as repository, status
  from unnest(array['not_set_up', 'pr_open', 'ready', 'conflict', 'error']) with ordinality as item(status, ordinality);
-- Repositories 1 to 3 have an onboarding row before deletion; 4 and 5 have none.
insert into public.repository_onboarding_status (workspace_id, github_repository_id, status)
select pg_temp.id(slot), pg_temp.id(slot * 100 + repository), status
from generate_series(1, 2) slot cross join statuses where repository <= 3;
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(2);

create temp table attempts (deleting boolean, wrote boolean, sqlstate text);
grant all on attempts, statuses to service_role;
create temp table before_rows as select * from public.repository_onboarding_status where workspace_id = pg_temp.id(2);
set local role service_role;
do $$
declare
  slot integer; repository integer; next_status text; statement text; affected integer;
begin
  for slot, repository, next_status in
    select workspace, target.repository, statuses.status
    from generate_series(1, 2) workspace cross join generate_series(1, 5) target(repository) cross join statuses
  loop
    foreach statement in array array[
      'insert into public.repository_onboarding_status (workspace_id, github_repository_id, status) values ($1, $2, $3)
        on conflict (workspace_id, github_repository_id) do update set status = excluded.status',
      'update public.repository_onboarding_status set status = $3, last_error = ''changed''
        where workspace_id = $1 and github_repository_id = $2',
      'update public.repository_onboarding_status set setup_branch_name = ''wallie/setup-'' || $3, setup_pr_number = 5
        where workspace_id = $1 and github_repository_id = $2']
    loop
      begin
        execute statement using pg_temp.id(slot), pg_temp.id(slot * 100 + repository), next_status;
        get diagnostics affected = row_count;
        insert into attempts values (slot = 2, affected > 0, null);
      exception when others then
        insert into attempts values (slot = 2, false, sqlstate);
      end;
    end loop;
  end loop;
end;
$$;
reset role;

-- Fix: 6ad52846 (#561)
select ok(
  (select count(*) from attempts where deleting and sqlstate = 'P0010') > 0
  and not exists (select 1 from attempts where deleting and (wrote or sqlstate <> 'P0010'))
  and not exists (select 1 from attempts where not deleting and not wrote)
  and not exists ((select * from before_rows except
      select * from public.repository_onboarding_status where workspace_id = pg_temp.id(2))
    union all (select * from public.repository_onboarding_status where workspace_id = pg_temp.id(2) except
      select * from before_rows)),
  'once deletion is requested, every service-role insert, upsert or update of setup state is refused and changes no row');

select * from finish();
rollback;
