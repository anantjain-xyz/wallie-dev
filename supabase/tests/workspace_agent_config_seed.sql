-- New workspaces start on OpenCode with no saved model; existing workspaces
-- without a provider row are pinned to the Codex agent they already ran, and
-- existing OpenCode/Pi workspaces without a model keep the Zen model they ran.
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
           or has_function_privilege(role_name, 'internal.backfill_workspace_agent_provider()', 'EXECUTE')
           or has_function_privilege(role_name, 'internal.backfill_workspace_opencode_model()', 'EXECUTE')
           or has_function_privilege(role_name, 'internal.clear_workspace_agent_config_seeded()', 'EXECUTE')),
  array[]::text[],
  'no API role can call the seed, the backfills or the seeded-flag trigger directly');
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
select is(
  (select array_agg(seeded order by workspace_id) from public.workspace_agent_config
   where workspace_id in (pg_temp.wac_id(20), pg_temp.wac_id(21)) and key = 'agent_provider'),
  array[true, true], 'backfilled providers are seeded, not saved');
select is(internal.backfill_workspace_agent_provider(), 0, 'the backfill is idempotent');
select is_empty(
  $$select workspace.id from public.workspaces workspace
    where not exists (select 1 from public.workspace_agent_config config
      where config.workspace_id = workspace.id and config.key = 'agent_provider')$$,
  'every workspace has an explicit agent provider');

-- ---------------------------------------------------------------- OpenCode model

-- Settle any rows outside this fixture first so the counts below are exact.
select internal.backfill_workspace_opencode_model();

-- Existing workspaces that chose OpenCode or Pi without a model ran
-- opencode/gpt-5.6-sol on a Zen key; one with a model and a Codex one are
-- untouched, and so is a workspace created now (seeded OpenCode).
insert into public.workspaces(id, slug, name) values
  (pg_temp.wac_id(30), 'agent-config-opencode', 'OpenCode, no model'),
  (pg_temp.wac_id(31), 'agent-config-pi', 'Pi, no model'),
  (pg_temp.wac_id(32), 'agent-config-opencode-model', 'OpenCode with model'),
  (pg_temp.wac_id(33), 'agent-config-codex', 'Codex, no model'),
  (pg_temp.wac_id(34), 'agent-config-new', 'Created after the migration');
delete from public.workspace_agent_config
where workspace_id in (pg_temp.wac_id(30), pg_temp.wac_id(31), pg_temp.wac_id(32), pg_temp.wac_id(33));
insert into public.workspace_agent_config(workspace_id, key, value_json) values
  (pg_temp.wac_id(30), 'agent_provider', '"opencode"'),
  (pg_temp.wac_id(31), 'agent_provider', '"pi"'),
  (pg_temp.wac_id(32), 'agent_provider', '"opencode"'),
  (pg_temp.wac_id(32), 'agent_model', '"opencode-go/glm-5.3"'),
  (pg_temp.wac_id(33), 'agent_provider', '"codex"');

select is(internal.backfill_workspace_opencode_model(), 2,
  'the model backfill pins each saved OpenCode or Pi workspace without a model');
select results_eq(
  $$select workspace_id, key, value_json, seeded from public.workspace_agent_config
    where workspace_id in (pg_temp.wac_id(30), pg_temp.wac_id(31), pg_temp.wac_id(32),
                           pg_temp.wac_id(33), pg_temp.wac_id(34))
    order by workspace_id, key$$,
  $$values
    (pg_temp.wac_id(30), 'agent_model'::text, '"opencode/gpt-5.6-sol"'::jsonb, true),
    (pg_temp.wac_id(30), 'agent_provider'::text, '"opencode"'::jsonb, false),
    (pg_temp.wac_id(31), 'agent_model'::text, '"opencode/gpt-5.6-sol"'::jsonb, true),
    (pg_temp.wac_id(31), 'agent_provider'::text, '"pi"'::jsonb, false),
    (pg_temp.wac_id(32), 'agent_model'::text, '"opencode-go/glm-5.3"'::jsonb, false),
    (pg_temp.wac_id(32), 'agent_provider'::text, '"opencode"'::jsonb, false),
    (pg_temp.wac_id(33), 'agent_provider'::text, '"codex"'::jsonb, false),
    (pg_temp.wac_id(34), 'agent_provider'::text, '"opencode"'::jsonb, true)$$,
  'existing OpenCode and Pi workspaces keep their Zen model; new workspaces follow the catalog');
select is(internal.backfill_workspace_opencode_model(), 0, 'the model backfill is idempotent');

select * from finish();
rollback;
