-- Which workspace a stored GitHub connection belongs to, checked over generated updates of its row.
-- Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.goi_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('004940de-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
-- Workspaces 1 to 3 are connected, two of them to the same installation; 4 and 5 are not.
insert into public.workspaces(id, slug, name)
select pg_temp.goi_id(1, slot), 'installation-ownership-' || slot, 'Installation ownership' from generate_series(1, 5) slot;
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
select pg_temp.goi_id(2, slot), pg_temp.goi_id(1, slot), 49400 + (slot + 1) / 2, 'https://github.com/settings/installations/1', 1, 'Organization', 'Account', '{}'
from generate_series(1, 3) slot;

-- Any mix of a new or unchanged workspace, installation and account name, through either writer role.
create temp table change as
select step, pg_temp.goi_id(2, 1 + pg_temp.pick('row' || step, 3)) as id,
  case when pg_temp.pick('moves' || step, 2) = 0 then pg_temp.goi_id(1, 1 + pg_temp.pick('workspace' || step, 5)) end as workspace_id,
  case when pg_temp.pick('retargets' || step, 2) = 0 then 49400 + pg_temp.pick('installation' || step, 4) end as installation_id,
  'Account ' || step as target_name, (array['postgres', 'service_role'])[1 + step % 2] as writer,
  null::boolean as keeps_owner, null::text as problem
from generate_series(1, 200) step;
do $$
declare n integer; wanted change; before public.github_installations; after public.github_installations; refused text;
begin
  for n in 1..200 loop
    select * into strict wanted from change where change.step = n;
    select * into strict before from public.github_installations where id = wanted.id;
    refused := null;
    begin
      perform set_config('role', wanted.writer, true);
      update public.github_installations installation set workspace_id = coalesce(wanted.workspace_id, installation.workspace_id),
        installation_id = coalesce(wanted.installation_id, installation.installation_id), target_name = wanted.target_name
      where installation.id = wanted.id;
    exception when others then refused := sqlerrm;
    end;
    perform set_config('role', 'postgres', true);
    select * into strict after from public.github_installations where id = wanted.id;
    wanted.keeps_owner := coalesce(wanted.workspace_id, before.workspace_id) = before.workspace_id
      and coalesce(wanted.installation_id, before.installation_id) = before.installation_id;
    wanted.problem := case
      when after.workspace_id <> before.workspace_id then 'the connection moved to another workspace'
      when after.installation_id <> before.installation_id then 'the connection now names another installation'
      when wanted.keeps_owner and after.target_name <> wanted.target_name then 'an update that keeps the owner was refused: ' || refused end;
    update change set keeps_owner = wanted.keeps_owner, problem = wanted.problem where change.step = wanted.step;
  end loop;
end;
$$;

-- Fix: 004940de (#467)
select is_empty($$select step, writer, problem from change where problem is not null or keeps_owner is null$$,
  'no update of a stored GitHub connection changes its workspace or installation, and every other update is stored');
select ok((select count(*) filter (where keeps_owner) >= 30 and count(*) filter (where not keeps_owner and installation_id is null) >= 20
    and count(*) filter (where not keeps_owner and workspace_id is null) >= 20 from change), 'the updates include moves, new targets and neither');

select * from finish();
rollback;
