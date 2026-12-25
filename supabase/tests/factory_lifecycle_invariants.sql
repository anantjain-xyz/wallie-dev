-- Rules for archiving and restoring factories. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.fli_id(slot integer) returns uuid language sql immutable as $$
  select ('762d57cd-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
-- People 1 to 4: workspace owner, workspace admin, manager of every factory, member of every factory.
insert into auth.users(id, email) select pg_temp.fli_id(slot), 'factory-lifecycle-' || slot || '@example.test' from generate_series(1, 4) slot;
insert into public.workspaces(id, slug, name) select pg_temp.fli_id(10 + slot), 'factory-lifecycle-' || slot, 'Lifecycle ' || slot from generate_series(1, 8) slot;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.fli_id(100 + slot * 10 + person), pg_temp.fli_id(10 + slot), pg_temp.fli_id(person), 'human', (array['owner', 'admin', 'member', 'member'])[person]::public.member_role
from generate_series(1, 8) slot cross join generate_series(1, 4) person;
create temp table scope as
select slot, pg_temp.fli_id(10 + slot) as workspace_id, factory.id as factory_id, factory.is_default
from generate_series(1, 8) slot cross join lateral (
  select id, is_default from public.factories where workspace_id = pg_temp.fli_id(10 + slot) and is_default
  union all select (public.create_factory(pg_temp.fli_id(10 + slot), pg_temp.fli_id(1), 'Extra ' || number, 'extra-' || number)).id, false from generate_series(1, 2) number
) factory;
insert into public.factory_members(workspace_id, factory_id, member_id, role)
select workspace_id, factory_id, pg_temp.fli_id(100 + slot * 10 + person), case person when 3 then 'manager' else 'member' end
from scope cross join generate_series(3, 4) person
on conflict (factory_id, member_id) where revoked_at is null do update set role = excluded.role;

-- Archive and restore commands in any order, by any of these people, on any factory of their workspace.
create temp table command_log as
select slot, step, 1 + pg_temp.pick(slot || 'person' || step, 4) as person, factory_id, is_default,
  case pg_temp.pick(slot || 'action' || step, 5) when 0 then 'restore' when 1 then 'restore' else 'archive' end as action,
  null::text as was, null::text as became, null::boolean as only_this_one, 'done' as result
from scope join generate_series(1, 40) step on true where factory_id = (
  select other.factory_id from scope other where other.slot = scope.slot order by md5(other.slot || 'factory' || other.is_default || step || other.factory_id) limit 1);
do $$
declare item record; statuses jsonb; later jsonb; code text;
begin
  for item in select * from command_log join scope using (slot, factory_id, is_default) order by slot, step loop
    select jsonb_object_agg(id, status) into statuses from public.factories where workspace_id = item.workspace_id;
    code := 'done';
    begin
      if item.action = 'archive' then perform public.archive_additional_factory(item.workspace_id, item.factory_id, pg_temp.fli_id(item.person), 'Reason');
      else perform public.restore_factory(item.workspace_id, item.factory_id, pg_temp.fli_id(item.person));
      end if;
    exception when others then code := sqlstate;
    end;
    select jsonb_object_agg(id, status) into later from public.factories where workspace_id = item.workspace_id;
    update command_log set was = statuses->>item.factory_id::text, became = later->>item.factory_id::text,
      only_this_one = statuses - item.factory_id::text = later - item.factory_id::text, result = code where slot = item.slot and step = item.step;
  end loop;
end;
$$;
create temp table judged as
select *, case when person = 4 then '42501' when action = 'archive' and is_default then '23514'
  when was = case action when 'archive' then 'archived' else 'active' end then 'PT409' else 'done' end as wanted from command_log;
-- Fix: 762d57cd (#890)
select is((select format('%s commands, such as %s', count(*), min(format('%s of a %s factory that was %s: %s and now %s', action, case when is_default then 'default' else 'additional' end, was, result, became)))
  from judged where result <> wanted or not only_this_one or (is_default and became <> 'active')
    or became <> case when result <> 'done' then was when action = 'archive' then 'archived' else 'active' end having count(*) > 0), null,
  'any order of archive and restore commands leaves the workspace default factory active and changes other factories only for their managers');
select ok(count(distinct (is_default, action, person)) = 16 and count(distinct wanted) = 4 and count(*) filter (where wanted = 'done') > 40,
  'the commands cover every person, action and kind of factory') from judged;
select * from finish();
rollback;
