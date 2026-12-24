-- Workspace bot model (migration 20261224004100_workspace_bot_model,
-- docs/architecture/bots.md "Model"): the default model of a workspace's
-- bots. Members read it, owners and admins set it (only a listed model that
-- calls tools, the expected revision, clearing it, deleting workspaces), and
-- `begin_bot_turn` hands the runner both the bot's own model and the default.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0780000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- Signs in as fixture user n. Run `set local role authenticated` after it.
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;

-- W1 (101): 1 owner, 2 admin, 3 member, 5 deactivated admin.
-- W2 (102): 4 owner (its workspace is deleted later).
insert into auth.users(id, email)
select pg_temp.id(n), 'workspace-bot-model-' || n || '@example.test' from generate_series(1, 5) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'workspace-bot-model-one', 'Workspace bot model one'),
  (pg_temp.id(102), 'workspace-bot-model-two', 'Workspace bot model two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'admin', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'admin', false);

-- The catalog as a refresh left it (as in bot_model.sql).
delete from internal.provider_model_catalog;
insert into internal.provider_model_catalog(provider, model_id, name, supported_parameters, delisted_at) values
  ('openrouter', 'openrouter/acme/tools-large', 'Acme: Tools Large',
    array['max_tokens', 'temperature', 'tools', 'tool_choice'], null),
  ('openrouter', 'openrouter/acme/tools-small', 'Acme: Tools Small',
    array['tools', 'tool_choice', 'max_tokens'], null),
  ('openrouter', 'openrouter/acme/no-tool-choice', 'Acme: No tool choice', array['tools', 'max_tokens'], null),
  ('openrouter', 'openrouter/acme/retired', 'Acme: Retired', array['tools', 'tool_choice', 'max_tokens'], now());

-- ===========================================================================
-- Privileges
-- ===========================================================================
select ok(not has_table_privilege('authenticated', 'public.workspace_bot_default_models', 'SELECT')
    and not has_table_privilege('authenticated', 'public.workspace_bot_default_models', 'INSERT')
    and not has_table_privilege('authenticated', 'public.workspace_bot_default_models', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.workspace_bot_default_models', 'DELETE')
    and not has_table_privilege('anon', 'public.workspace_bot_default_models', 'SELECT'),
  'signed-in users and anon cannot read or write the table directly');
select ok(has_table_privilege('service_role', 'public.workspace_bot_default_models', 'SELECT')
    and not has_table_privilege('service_role', 'public.workspace_bot_default_models', 'INSERT')
    and not has_table_privilege('service_role', 'public.workspace_bot_default_models', 'UPDATE'),
  'the service role only reads it');
select ok((select relrowsecurity from pg_class where oid = 'public.workspace_bot_default_models'::regclass),
  'row level security is on');
select ok(bool_and(has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not has_function_privilege('service_role', signature, 'EXECUTE')),
  'the read and the write are executable by signed-in users only')
from unnest(array[
  'public.get_workspace_bot_model(uuid)',
  'public.set_workspace_bot_model(uuid,text,integer)'
]::regprocedure[]) signature;
select ok(bool_and(prosecdef and proconfig @> array['search_path=""']),
  'both are security definers with an empty search_path')
from pg_proc where oid in ('public.get_workspace_bot_model(uuid)'::regprocedure,
  'public.set_workspace_bot_model(uuid,text,integer)'::regprocedure);
select ok(not has_function_privilege('authenticated', 'internal.workspace_bot_model_of(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'internal.workspace_bot_model_of(uuid)', 'EXECUTE'),
  'the helper is not callable by API roles');

select pg_temp.login(3);
set local role authenticated;
select throws_ok($$select * from public.workspace_bot_default_models$$, '42501', null,
  'a member cannot select the table');
select throws_ok(format($$insert into public.workspace_bot_default_models(workspace_id, model, revision)
  values (%L, 'acme/tools-large', 1)$$, pg_temp.id(101)), '42501', null, 'a member cannot insert a default');
reset role;

-- ===========================================================================
-- get_workspace_bot_model
-- ===========================================================================
select pg_temp.login(3);
set local role authenticated;
select is(public.get_workspace_bot_model(pg_temp.id(101)),
  jsonb_build_object('model', null, 'revision', 0, 'updated_at', null, 'can_manage', false),
  'a member reads no default at revision 0, and cannot manage it');
reset role;
select pg_temp.login(2);
set local role authenticated;
select is(public.get_workspace_bot_model(pg_temp.id(101))->'can_manage', 'true'::jsonb,
  'an admin can manage it');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format($$select public.get_workspace_bot_model(%L)$$, pg_temp.id(101)), '42501',
  'Active human membership required.', 'a non-member cannot read it');
reset role;
select pg_temp.login(5);
set local role authenticated;
select throws_ok(format($$select public.get_workspace_bot_model(%L)$$, pg_temp.id(101)), '42501', null,
  'a deactivated member cannot read it');
reset role;

-- ===========================================================================
-- set_workspace_bot_model
-- ===========================================================================
select pg_temp.login(3);
set local role authenticated;
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-large', 0)$$, pg_temp.id(101)),
  '42501', 'Workspace owner or admin required.', 'a member cannot set it');
reset role;
select pg_temp.login(5);
set local role authenticated;
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-large', 0)$$, pg_temp.id(101)),
  '42501', null, 'a deactivated admin cannot set it');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-large', 0)$$, pg_temp.id(101)),
  '42501', null, 'another workspace''s owner cannot set it');
reset role;

select pg_temp.login(1);
set local role authenticated;
select is(public.set_workspace_bot_model(pg_temp.id(101), 'acme/tools-large', 0) - 'updated_at',
  jsonb_build_object('model', 'acme/tools-large', 'revision', 1, 'can_manage', true),
  'the owner sets a listed model that calls tools and gets revision 1');
select ok(public.get_workspace_bot_model(pg_temp.id(101))->>'updated_at' is not null, 'the save is timed');
select is(public.set_workspace_bot_model(pg_temp.id(101), 'acme/tools-large', 0)->'revision', '1'::jsonb,
  'saving the stored model again is a no-op that succeeds whatever revision it names');
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-small', 0)$$, pg_temp.id(101)),
  'PT409', 'The model changed since it was read. Reload before saving.',
  'a save naming an older revision is refused instead of overwriting');

select throws_ok(format($$select public.set_workspace_bot_model(%L, %L, 1)$$, pg_temp.id(101), cases.model),
  '22023', 'This model cannot run a bot. Choose an OpenRouter model that supports tool calling.',
  format('%s is refused', cases.model))
from (values ('acme/no-tool-choice'), ('acme/retired'), ('acme/unknown'), ('openrouter/acme/tools-large'), ('acme'))
  as cases(model);
reset role;

-- Each refusal carries the problem as its detail.
create function pg_temp.detail_of(p_model text) returns text language plpgsql as $$
declare detail text;
begin
  perform pg_temp.login(1);
  perform public.set_workspace_bot_model(pg_temp.id(101), p_model, 1);
  return null;
exception when sqlstate '22023' then
  get stacked diagnostics detail = pg_exception_detail;
  return detail;
end $$;
set local role authenticated;
select is(pg_temp.detail_of(cases.model), cases.problem, format('%s is refused as %s', cases.model, cases.problem))
from (values
  ('acme/no-tool-choice', 'no_tool_calling'),
  ('acme/retired', 'delisted'),
  ('acme/unknown', 'not_listed'),
  ('Not A Model', 'invalid_id')
) as cases(model, problem);
reset role;

select pg_temp.login(1);
set local role authenticated;
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/no-tool-choice', 0)$$, pg_temp.id(101)),
  '22023', null, 'an unusable model is refused before the revision is compared');
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-small', null)$$, pg_temp.id(101)),
  '22023', null, 'a missing revision is refused');
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-small', -1)$$, pg_temp.id(101)),
  '22023', null, 'a negative revision is refused');
reset role;
select is((select row(model, revision, updated_by_member_id)::text from public.workspace_bot_default_models
    where workspace_id = pg_temp.id(101)),
  row('acme/tools-large', 1, pg_temp.id(1))::text, 'refused saves store nothing');

select pg_temp.login(2);
set local role authenticated;
select is(public.set_workspace_bot_model(pg_temp.id(101), 'acme/tools-small', 1)->'revision', '2'::jsonb,
  'an admin changes it with the current revision');
select throws_ok(format($$select public.set_workspace_bot_model(%L, null, 1)$$, pg_temp.id(101)), 'PT409', null,
  'clearing it also needs the current revision');
select is(public.set_workspace_bot_model(pg_temp.id(101), null, 2) - 'updated_at',
  jsonb_build_object('model', null, 'revision', 3, 'can_manage', true),
  'null clears the default and still bumps the revision');
select is(public.set_workspace_bot_model(pg_temp.id(101), null, 0)->'revision', '3'::jsonb,
  'clearing a workspace without a default is a no-op');
reset role;
select is((select row(model, revision, updated_by_member_id)::text from public.workspace_bot_default_models
    where workspace_id = pg_temp.id(101)),
  row(null::text, 3, pg_temp.id(2))::text, 'clearing keeps the row, so the revision never goes back');

-- The stored model can be saved again after the catalog drops it, but not chosen anew.
select pg_temp.login(1);
set local role authenticated;
select is(public.set_workspace_bot_model(pg_temp.id(101), 'acme/tools-large', 3)->'revision', '4'::jsonb,
  'fixture: the owner sets a default again');
reset role;
update internal.provider_model_catalog set delisted_at = now() where model_id = 'openrouter/acme/tools-large';
select pg_temp.login(1);
set local role authenticated;
select is(public.set_workspace_bot_model(pg_temp.id(101), 'acme/tools-large', 4)->'revision', '4'::jsonb,
  'saving the stored model again succeeds after OpenRouter dropped it');
reset role;
update internal.provider_model_catalog set delisted_at = null where model_id = 'openrouter/acme/tools-large';

update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(102);
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format($$select public.set_workspace_bot_model(%L, 'acme/tools-large', 0)$$, pg_temp.id(102)),
  'P0010', null, 'the default cannot change in a workspace being deleted');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(102);

-- ===========================================================================
-- begin_bot_turn hands the runner the default
-- ===========================================================================
create temp table bot_ids(member_id uuid primary key, bot_id uuid not null);
grant select on bot_ids to authenticated, service_role;
create function pg_temp.bot_of(member_n integer) returns uuid language sql stable as $$
  select bot_id from bot_ids where member_id = pg_temp.id(member_n)
$$;
do $$
begin
  for n in 1..4 loop
    continue when n = 2;
    perform pg_temp.login(n);
    insert into bot_ids select pg_temp.id(n), (public.ensure_my_bot(pg_temp.id(case when n = 4 then 102 else 101 end))).id;
  end loop;
end $$;

create temp table claims(label text primary key, turn_id uuid, attempt_id uuid, lease_id uuid);
grant all on claims to authenticated, service_role;
create function pg_temp.turn(label text, member_n integer, bot uuid) returns jsonb language plpgsql as $$
declare c claims; context jsonb;
begin
  perform pg_temp.login(member_n);
  perform public.post_bot_message(bot, 'Which model are you?', gen_random_uuid());
  perform pg_temp.as_service();
  insert into claims select label, claimed.turn_id, claimed.attempt_id, claimed.lease_id
  from public.claim_bot_turn() claimed;
  select * into strict c from claims where claims.label = turn.label;
  context := public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id);
  perform public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 1, 1, 0.001);
  return context;
end $$;

select is((select jsonb_build_object('model', context->'model', 'workspace_model', context->'workspace_model')
    from (select pg_temp.turn('follows', 3, pg_temp.bot_of(3)) as context) begun),
  jsonb_build_object('model', null, 'workspace_model', 'acme/tools-large'),
  'a bot with no model of its own begins with the workspace default beside it');

select pg_temp.login(1);
set local role authenticated;
select is(public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-small', 0)->>'model', 'acme/tools-small',
  'fixture: the owner chooses a model for their own bot');
reset role;
select is((select jsonb_build_object('model', context->'model', 'workspace_model', context->'workspace_model')
    from (select pg_temp.turn('own', 1, pg_temp.bot_of(1)) as context) begun),
  jsonb_build_object('model', 'acme/tools-small', 'workspace_model', 'acme/tools-large'),
  'a bot with its own model keeps it; the default comes beside it unchanged');
select is((select model from public.bots where id = pg_temp.bot_of(3)), null,
  'the default does not write the bot''s own model');

select is(pg_temp.turn('elsewhere', 4, pg_temp.bot_of(4))->'workspace_model', 'null'::jsonb,
  'a workspace without a default begins with workspace_model null: the worker''s default');

select * from finish();
rollback;
