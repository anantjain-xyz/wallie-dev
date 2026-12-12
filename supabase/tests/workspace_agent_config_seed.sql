-- New workspaces start on OpenCode with no saved model; existing workspaces
-- without a provider row are pinned to the Codex agent they already ran.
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
           or has_function_privilege(role_name, 'internal.backfill_workspace_agent_provider()', 'EXECUTE')),
  array[]::text[],
  'no API role can call the seed or the backfill directly');

-- ---------------------------------------------------------------- trigger

insert into auth.users(id, email) values (pg_temp.wac_id(1), 'agent-config-seed@example.test');

set local role service_role;
select lives_ok(
  $$insert into public.workspaces(id, slug, name) values (pg_temp.wac_id(10), 'agent-config-direct', 'Direct insert')$$,
  'service_role can insert a workspace without EXECUTE on the seed function');
reset role;
select results_eq(
  $$select key, value_json from public.workspace_agent_config
    where workspace_id = pg_temp.wac_id(10) order by key$$,
  $$values ('agent_provider'::text, '"opencode"'::jsonb)$$,
  'a new workspace starts on OpenCode with no saved model');

create temp table created as
select * from public.create_workspace(pg_temp.wac_id(1), 'Agent config via RPC');
select results_eq(
  $$select key, value_json from public.workspace_agent_config
    where workspace_id = (select id from created) order by key$$,
  $$values ('agent_provider'::text, '"opencode"'::jsonb)$$,
  'create_workspace starts the workspace on OpenCode with no saved model');

-- ---------------------------------------------------------------- backfill

-- Settle any rows outside this fixture first so the counts below are exact.
select internal.backfill_workspace_agent_provider();

-- Model three existing workspaces: one that never saved a provider, one that
-- saved only a model, and one that already chose Claude Code.
insert into public.workspaces(id, slug, name) values
  (pg_temp.wac_id(20), 'agent-config-unset', 'Never configured'),
  (pg_temp.wac_id(21), 'agent-config-model-only', 'Model only'),
  (pg_temp.wac_id(22), 'agent-config-claude', 'Claude Code');
delete from public.workspace_agent_config
where workspace_id in (pg_temp.wac_id(20), pg_temp.wac_id(21), pg_temp.wac_id(22));
insert into public.workspace_agent_config(workspace_id, key, value_json) values
  (pg_temp.wac_id(21), 'agent_model', '"gpt-5.5"'),
  (pg_temp.wac_id(22), 'agent_provider', '"claude-code"');

select is(internal.backfill_workspace_agent_provider(), 2,
  'the backfill writes a provider for each workspace without one');
select results_eq(
  $$select workspace_id, key, value_json from public.workspace_agent_config
    where workspace_id in (pg_temp.wac_id(20), pg_temp.wac_id(21), pg_temp.wac_id(22))
    order by workspace_id, key$$,
  $$values
    (pg_temp.wac_id(20), 'agent_provider'::text, '"codex"'::jsonb),
    (pg_temp.wac_id(21), 'agent_model'::text, '"gpt-5.5"'::jsonb),
    (pg_temp.wac_id(21), 'agent_provider'::text, '"codex"'::jsonb),
    (pg_temp.wac_id(22), 'agent_provider'::text, '"claude-code"'::jsonb)$$,
  'existing workspaces keep running Codex explicitly; saved choices are untouched');
select is(internal.backfill_workspace_agent_provider(), 0, 'the backfill is idempotent');
select is_empty(
  $$select workspace.id from public.workspaces workspace
    where not exists (select 1 from public.workspace_agent_config config
      where config.workspace_id = workspace.id and config.key = 'agent_provider')$$,
  'every workspace has an explicit agent provider');

select * from finish();
rollback;
