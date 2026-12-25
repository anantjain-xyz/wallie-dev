-- Who can create a session: the server command runs for active members of the workspace, and no
-- browser can insert the row itself. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.scm_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('67ddb11b-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
-- Two workspaces, each with an active and a removed member of every role.
create temp table person as
select row_number() over ()::integer as slot, home, role, active from generate_series(1, 2) home,
  unnest(array['owner', 'admin', 'member']::public.member_role[]) role, unnest(array[true, false]) active;
insert into auth.users(id, email) select pg_temp.scm_id(1, slot), 'creation-membership-' || slot || '@example.test' from person;
insert into public.workspaces(id, slug, name) select pg_temp.scm_id(2, home), 'creation-membership-' || home, 'Creation' from generate_series(1, 2) home;
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
select pg_temp.scm_id(3, slot), pg_temp.scm_id(2, home), pg_temp.scm_id(1, slot), 'human', role, active from person;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.scm_id(4, home), pg_temp.scm_id(2, home), factory.id, 'Creation', true
from generate_series(1, 2) home join public.factories factory on factory.workspace_id = pg_temp.scm_id(2, home) and factory.is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.scm_id(5, home), pg_temp.scm_id(4, home), pg_temp.scm_id(2, home), 1, 'stage-1', 'Stage', 'Prompt' from generate_series(1, 2) home;

create temp table attempt(way text, home integer, role public.member_role, active boolean, target integer, refusal text, created bigint);
do $$
declare shape record; refusal text; made bigint;
begin
  for shape in select person.*, target, way from person, generate_series(1, 2) target, unnest(array['server', 'browser']) way loop
    refusal := null;
    begin
      -- The database roles that the creation route and a signed-in browser use.
      perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.scm_id(1, shape.slot), 'role',
        case shape.way when 'server' then 'service_role' else 'authenticated' end)::text, true);
      perform set_config('role', case shape.way when 'server' then 'service_role' else 'authenticated' end, true);
      if shape.way = 'server' then
        perform public.create_session_command_once(('67ddb11b-0002-4000-8000-' || lpad(shape.target::text, 12, '0'))::uuid,
          ('67ddb11b-0003-4000-8000-' || lpad(shape.slot::text, 12, '0'))::uuid, gen_random_uuid(), repeat('a', 64), '',
          'Generated', 'Generated', 'codex', 'gpt-5.5', '{}'::uuid[]);
      else
        insert into public.sessions(workspace_id, number, title, prompt_md, pipeline_id, current_stage_id, phase_status)
        values (('67ddb11b-0002-4000-8000-' || lpad(shape.target::text, 12, '0'))::uuid, 1000 + shape.slot, 'Generated', 'Generated',
          ('67ddb11b-0004-4000-8000-' || lpad(shape.target::text, 12, '0'))::uuid,
          ('67ddb11b-0005-4000-8000-' || lpad(shape.target::text, 12, '0'))::uuid, 'in_progress');
      end if;
    exception when others then refusal := sqlstate || ' ' || sqlerrm;
    end;
    perform set_config('role', 'postgres', true);
    select count(*) into made from public.sessions where workspace_id in (pg_temp.scm_id(2, 1), pg_temp.scm_id(2, 2));
    insert into attempt values (shape.way, shape.home, shape.role, shape.active, shape.target, refusal,
      made - (select coalesce(sum(created), 0) from attempt));
  end loop;
end;
$$;

-- Fix: 67ddb11b (#76)
select is_empty($$select * from attempt where way = 'server' and (refusal is null, created) is distinct from
    (active and home = target, (active and home = target)::integer::bigint)$$,
  'the server creates a session for every active member in their own workspace, and for no removed member or other workspace');
select is_empty($$select * from attempt where way = 'browser' and (refusal is null or created <> 0)$$,
  'no signed-in browser can insert a session itself, whatever its role and workspace');
select is((select count(*) from attempt), 48::bigint, 'every role, membership state, workspace pair and way of creating was tried');

select * from finish();
rollback;
