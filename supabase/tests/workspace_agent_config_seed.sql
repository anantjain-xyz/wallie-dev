-- New workspaces start on OpenCode with no saved model.
-- Rows Wallie writes stay marked seeded until a person saves them.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.wac_id(slot integer) returns uuid language sql immutable as $$
  select ('5a6c0000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- ---------------------------------------------------------------- shape

select ok(
  exists (select 1 from pg_trigger
    where tgrelid = 'public.workspaces'::regclass
      and tgname = 'workspaces_seed_agent_config'
      and tgfoid = 'internal.seed_workspace_agent_config()'::regprocedure
      and not tgisinternal),
  'an insert trigger on workspaces seeds the agent config');
select ok(
  (select prosecdef and proconfig = array['search_path=""'] from pg_proc
   where oid = 'internal.seed_workspace_agent_config()'::regprocedure),
  'the seed is a SECURITY DEFINER function with an empty search_path');
select is(
  array(select role_name from unnest(array['anon', 'authenticated', 'service_role']) role_name
        where has_function_privilege(role_name, 'internal.seed_workspace_agent_config()', 'EXECUTE')
           or has_function_privilege(role_name, 'internal.clear_workspace_agent_config_seeded()', 'EXECUTE')),
  array[]::text[],
  'no API role can call the seed or the seeded-flag trigger directly');
select col_not_null('public', 'workspace_agent_config', 'seeded', 'seeded is never null');
select col_default_is('public', 'workspace_agent_config', 'seeded', 'false',
  'a row a person saves is not seeded');
select ok(
  exists (select 1 from pg_trigger
    where tgrelid = 'public.workspace_agent_config'::regclass
      and tgname = 'workspace_agent_config_clear_seeded'
      and tgfoid = 'internal.clear_workspace_agent_config_seeded()'::regprocedure
      and not tgisinternal),
  'an update trigger clears the seeded flag');

-- ---------------------------------------------------------------- trigger

insert into auth.users(id, email) values (pg_temp.wac_id(1), 'agent-config-seed@example.test');

set local role service_role;
select lives_ok(
  $$insert into public.workspaces(id, slug, name) values (pg_temp.wac_id(10), 'agent-config-direct', 'Direct insert')$$,
  'service_role can insert a workspace without EXECUTE on the seed function');
reset role;
select results_eq(
  $$select key, value_json, seeded from public.workspace_agent_config
    where workspace_id = pg_temp.wac_id(10) order by key$$,
  $$values ('agent_provider'::text, '"opencode"'::jsonb, true)$$,
  'a new workspace starts on a seeded OpenCode provider with no saved model');

create temp table created as
select * from public.create_workspace(pg_temp.wac_id(1), 'Agent config via RPC');
select results_eq(
  $$select key, value_json, seeded from public.workspace_agent_config
    where workspace_id = (select id from created) order by key$$,
  $$values ('agent_provider'::text, '"opencode"'::jsonb, true)$$,
  'create_workspace starts the workspace on a seeded OpenCode provider with no saved model');

-- ---------------------------------------------------------------- explicit saves

-- The agent-config API saves with an upsert; saving the seeded value again is
-- still a person's choice.
insert into public.workspace_agent_config(workspace_id, key, value_json)
values (pg_temp.wac_id(10), 'agent_provider', '"opencode"'), (pg_temp.wac_id(10), 'max_retries', '4')
on conflict (workspace_id, key) do update set value_json = excluded.value_json;
select results_eq(
  $$select key, value_json, seeded from public.workspace_agent_config
    where workspace_id = pg_temp.wac_id(10) order by key$$,
  $$values ('agent_provider'::text, '"opencode"'::jsonb, false),
           ('max_retries'::text, '4'::jsonb, false)$$,
  'an explicit save clears the seeded flag, even for an unchanged value');
update public.workspace_agent_config set seeded = true
where workspace_id = pg_temp.wac_id(10) and key = 'max_retries';
select is(
  (select seeded from public.workspace_agent_config
   where workspace_id = pg_temp.wac_id(10) and key = 'max_retries'),
  false, 'an update cannot mark a saved row as seeded');

select * from finish();
rollback;
