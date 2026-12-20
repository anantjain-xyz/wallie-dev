-- Bot model (migration 20261220204700_bot_model, docs/architecture/bots.md
-- "Model"): the owner's choice of OpenRouter model (owner only, only a listed
-- model that calls tools, the expected revision, clearing it, archived bots
-- and deleting workspaces), the model `begin_bot_turn` hands the runner, and
-- the catalog's `tool_calling` flag the picker filters on.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0770000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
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

-- Users 1-4. W1 (101): 1 owner, 2 member, 3 member (deactivated later).
-- W2 (102): 4 owner (its workspace is deleted later).
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-model-' || n || '@example.test' from generate_series(1, 4) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-model-one', 'Bot model one'),
  (pg_temp.id(102), 'bot-model-two', 'Bot model two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true);

create temp table bot_ids(member_id uuid primary key, bot_id uuid not null);
grant select on bot_ids to authenticated, service_role;
create function pg_temp.bot_of(member_n integer) returns uuid language sql stable as $$
  select bot_id from bot_ids where member_id = pg_temp.id(member_n)
$$;
do $$
begin
  for n in 1..4 loop
    perform pg_temp.login(n);
    insert into bot_ids select pg_temp.id(n), (public.ensure_my_bot(pg_temp.id(case when n = 4 then 102 else 101 end))).id;
  end loop;
end $$;

-- The catalog as a refresh left it: two models that call tools, one that
-- lacks tool_choice, one that takes no tools at all, and one OpenRouter
-- dropped.
delete from internal.provider_model_catalog;
insert into internal.provider_model_catalog(provider, model_id, name, supported_parameters, delisted_at) values
  ('openrouter', 'openrouter/acme/tools-large', 'Acme: Tools Large',
    array['max_tokens', 'temperature', 'tools', 'tool_choice'], null),
  ('openrouter', 'openrouter/acme/tools-small', 'Acme: Tools Small',
    array['tools', 'tool_choice', 'max_tokens'], null),
  ('openrouter', 'openrouter/acme/no-tool-choice', 'Acme: No tool choice', array['tools', 'max_tokens'], null),
  ('openrouter', 'openrouter/acme/chat-only', 'Acme: Chat only', array['max_tokens', 'temperature'], null),
  ('openrouter', 'openrouter/acme/retired', 'Acme: Retired', array['tools', 'tool_choice', 'max_tokens'], now());

-- ===========================================================================
-- Catalog
-- ===========================================================================
select ok(has_function_privilege('authenticated', 'public.set_bot_model(uuid,text,integer)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.set_bot_model(uuid,text,integer)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.set_bot_model(uuid,text,integer)', 'EXECUTE'),
  'set_bot_model is executable by signed-in members only');
select ok((select prosecdef and proconfig @> array['search_path=""']
    from pg_proc where oid = 'public.set_bot_model(uuid,text,integer)'::regprocedure),
  'set_bot_model is a security definer with an empty search_path');
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the model helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_model_required_parameters()',
  'internal.bot_model_problem(text)'
]::regprocedure[]) signature;
select ok(has_column_privilege('authenticated', 'public.bots', 'model', 'SELECT')
  and has_column_privilege('authenticated', 'public.bots', 'model_revision', 'SELECT')
  and not has_column_privilege('authenticated', 'public.bots', 'model', 'UPDATE')
  and not has_column_privilege('service_role', 'public.bots', 'model', 'UPDATE'),
  'the owner reads the model and its revision; no role writes them directly');
select is((select row(model, model_revision)::text from public.bots where id = pg_temp.bot_of(1)), '(,0)',
  'a new bot has no model of its own, at revision 0');
-- Mirrored by the bot request in src/lib/bots/openrouter.ts (tools, tool_choice, max_tokens).
select is(internal.bot_model_required_parameters(), array['tools', 'tool_choice', 'max_tokens']::text[],
  'the parameters a bot request requires are pinned');

select is(internal.bot_model_problem(model), problem, format('bot_model_problem(%L) is %L', model, problem))
from (values
  ('acme/tools-large', null),
  ('acme/tools-small', null),
  ('acme/no-tool-choice', 'no_tool_calling'),
  ('acme/chat-only', 'no_tool_calling'),
  ('acme/retired', 'delisted'),
  ('acme/unknown', 'not_listed'),
  ('openrouter/acme/tools-large', 'invalid_id'),
  ('acme', 'invalid_id'),
  ('Acme/Tools-Large', 'invalid_id'),
  ('acme/tools-large:free', 'invalid_id'),
  ('~acme/tools-latest', 'invalid_id'),
  ('', 'invalid_id'),
  (null, 'invalid_id'),
  ('acme/' || repeat('a', 160), 'invalid_id')
) as cases(model, problem);

select throws_ok($$update public.bots set model = 'Not A Model' where id = pg_temp.bot_of(1)$$, '23514', null,
  'the column refuses a value that is not an OpenRouter model id');
select throws_ok($$update public.bots set model_revision = -1 where id = pg_temp.bot_of(1)$$, '23514', null,
  'the column refuses a negative revision');

-- ===========================================================================
-- set_bot_model
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is(public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-large', 0),
  jsonb_build_object('model', 'acme/tools-large', 'model_revision', 1),
  'the owner chooses a listed model that calls tools and gets revision 1');
select is((select model from public.bots where id = pg_temp.bot_of(1)), 'acme/tools-large', 'the model is stored');
select is(public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-large', 0),
  jsonb_build_object('model', 'acme/tools-large', 'model_revision', 1),
  'choosing the stored model again is a no-op that succeeds whatever revision it names');
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-small', 0)$$, 'PT409',
  'The model changed since it was read. Reload before saving.',
  'a change naming an older revision is refused instead of overwriting');
select is(public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-small', 1)->'model_revision', '2'::jsonb,
  'a change naming the current revision bumps it');

select throws_ok(format($$select public.set_bot_model(pg_temp.bot_of(1), %L, 2)$$, model), '22023',
  'This model cannot run a bot. Choose an OpenRouter model that supports tool calling.',
  format('%s is refused', model))
from unnest(array['acme/no-tool-choice', 'acme/chat-only', 'acme/retired', 'acme/unknown',
  'openrouter/acme/tools-large', 'acme', '']) model;
-- An unusable model is refused whatever revision it names.
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(1), 'acme/chat-only', 0)$$, '22023', null,
  'a model that cannot call tools is refused before the revision is compared');
select is((select row(model, model_revision)::text from public.bots where id = pg_temp.bot_of(1)),
  '(acme/tools-small,2)', 'a refused change stores nothing');
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-large', null)$$, '22023', null,
  'a missing revision is refused');
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-large', -1)$$, '22023', null,
  'a negative revision is refused');

select throws_ok($$select public.set_bot_model(pg_temp.bot_of(1), null, 1)$$, 'PT409', null,
  'clearing the model also needs the current revision');
select is(public.set_bot_model(pg_temp.bot_of(1), null, 2), jsonb_build_object('model', null, 'model_revision', 3),
  'null clears the choice, so the bot follows the default again');
select is(public.set_bot_model(pg_temp.bot_of(1), null, 0), jsonb_build_object('model', null, 'model_revision', 3),
  'clearing a bot that has no model is a no-op');

select throws_ok($$select public.set_bot_model(pg_temp.bot_of(2), 'acme/tools-large', 0)$$, '42501',
  'Bot is unavailable.', 'a workspace owner cannot choose a member''s model');
select throws_ok($$select public.set_bot_model('b0770000-0000-4000-8000-000000009999', 'acme/tools-large', 0)$$,
  '42501', 'Bot is unavailable.', 'a missing bot reads as unavailable');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(1), 'acme/tools-large', 3)$$, '42501', null,
  'a caller without a user id is refused');
reset role;

-- A second bot of the same owner keeps its own model.
select pg_temp.login(2);
set local role authenticated;
create temp table second_bot as
  select (public.create_bot(pg_temp.id(101), 'Reviewer', '', pg_temp.id(701))).id as bot_id;
select is(public.set_bot_model((select bot_id from second_bot), 'acme/tools-small', 0)->>'model', 'acme/tools-small',
  'a member chooses a model for a bot they added');
select is((select model from public.bots where id = pg_temp.bot_of(2)), null,
  'and their default bot keeps following the default');
select is((select count(*) from public.bots where model is not null), 1::bigint,
  'a member reads only their own bots'' models');
reset role;

-- The stored model stays, and saving it again still succeeds, after the catalog drops it.
update internal.provider_model_catalog set delisted_at = now() where model_id = 'openrouter/acme/tools-small';
select pg_temp.login(2);
set local role authenticated;
select is(public.set_bot_model((select bot_id from second_bot), 'acme/tools-small', 1),
  jsonb_build_object('model', 'acme/tools-small', 'model_revision', 1),
  'saving the stored model again succeeds after OpenRouter dropped it');
select is(public.set_bot_model((select bot_id from second_bot), 'acme/tools-large', 1)->>'model', 'acme/tools-large',
  'and the owner can move off it');
select throws_ok($$select public.set_bot_model((select bot_id from second_bot), 'acme/tools-small', 2)$$, '22023', null,
  'but not back onto a dropped model');
reset role;
update internal.provider_model_catalog set delisted_at = null where model_id = 'openrouter/acme/tools-small';

update public.bots set status = 'archived' where id = (select bot_id from second_bot);
select pg_temp.login(2);
set local role authenticated;
select throws_ok($$select public.set_bot_model((select bot_id from second_bot), 'acme/tools-small', 2)$$, 'P0003',
  'Bot is archived.', 'an archived bot''s model cannot change');
reset role;
update public.bots set status = 'active' where id = (select bot_id from second_bot);

update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(102);
select pg_temp.login(4);
set local role authenticated;
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(4), 'acme/tools-large', 0)$$, 'P0010', null,
  'a model cannot change in a workspace being deleted');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(102);

update public.workspace_members set is_active = false where id = pg_temp.id(3);
select pg_temp.login(3);
set local role authenticated;
select throws_ok($$select public.set_bot_model(pg_temp.bot_of(3), 'acme/tools-large', 0)$$, '42501', null,
  'a deactivated owner cannot choose a model');
reset role;

-- ===========================================================================
-- begin_bot_turn hands the runner the model
-- ===========================================================================
create temp table claims(label text primary key, turn_id uuid, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz, attempt_count integer);
grant all on claims to authenticated, service_role;
create function pg_temp.turn(label text, member_n integer, bot uuid) returns jsonb language plpgsql as $$
declare c claims; context jsonb;
begin
  perform pg_temp.login(member_n);
  perform public.post_bot_message(bot, 'Which model are you?', gen_random_uuid());
  perform pg_temp.as_service();
  insert into claims select label, claimed.turn_id, claimed.attempt_id, claimed.lease_id,
    claimed.lease_expires_at, claimed.deadline_at, claimed.attempt_count
  from public.claim_bot_turn() claimed;
  select * into strict c from claims where claims.label = turn.label;
  context := public.begin_bot_turn(c.turn_id, c.attempt_id, c.lease_id);
  perform public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 1, 1, 0.001);
  return context;
end $$;

select is(pg_temp.turn('default', 1, pg_temp.bot_of(1))->'model', 'null'::jsonb,
  'a bot with no model of its own begins with model null: the worker''s default');
select is(pg_temp.turn('chosen', 2, (select bot_id from second_bot))->>'model', 'acme/tools-large',
  'a bot begins with the model its owner chose');

-- An attempt that began keeps its model in the ledger; the next attempt reads the new one.
select pg_temp.login(2);
select public.post_bot_message((select bot_id from second_bot), 'And now?', gen_random_uuid());
select pg_temp.as_service();
insert into claims select 'running', claimed.turn_id, claimed.attempt_id, claimed.lease_id,
  claimed.lease_expires_at, claimed.deadline_at, claimed.attempt_count
from public.claim_bot_turn() claimed;
select is((select public.begin_bot_turn(turn_id, attempt_id, lease_id)->>'model' from claims where label = 'running'),
  'acme/tools-large', 'fixture: the running attempt began on the chosen model');
select is((select public.begin_bot_model_call(turn_id, attempt_id, lease_id, 0, 'acme/tools-large')->>'status'
  from claims where label = 'running'), 'allowed', 'its first call is opened for that model');
select pg_temp.login(2);
set local role authenticated;
select is(public.set_bot_model((select bot_id from second_bot), 'acme/tools-small', 2)->>'model', 'acme/tools-small',
  'the owner changes the model while a turn runs');
reset role;
select pg_temp.as_service();
select throws_ok($$select public.begin_bot_model_call(turn_id, attempt_id, lease_id, 0, 'acme/tools-small')
  from claims where label = 'running'$$, 'P0005', null,
  'the ledger refuses a second model for a step already begun');
select is((select public.begin_bot_turn(turn_id, attempt_id, lease_id)->>'model' from claims where label = 'running'),
  'acme/tools-small', 'a later begin of the turn reads the new model');

-- ===========================================================================
-- list_provider_model_catalog: tool_calling
-- ===========================================================================
select pg_temp.login(2);
set local role authenticated;
select is((select jsonb_object_agg(entry->>'model_id', entry->'tool_calling')
    from jsonb_array_elements(public.list_provider_model_catalog()) entry),
  jsonb_build_object(
    'openrouter/acme/tools-large', true,
    'openrouter/acme/tools-small', true,
    'openrouter/acme/no-tool-choice', false,
    'openrouter/acme/chat-only', false,
    'openrouter/acme/retired', true),
  'the catalog marks the models that accept tools, tool_choice and max_tokens');
reset role;
select is((select jsonb_agg(entry->>'model_id' order by entry->>'model_id')
    from jsonb_array_elements(public.list_provider_model_catalog()) entry
    where (entry->>'tool_calling')::boolean and not (entry->>'delisted')::boolean
      and internal.bot_model_problem(substr(entry->>'model_id', length('openrouter/') + 1)) is null),
  '["openrouter/acme/tools-large", "openrouter/acme/tools-small"]'::jsonb,
  'set_bot_model accepts exactly the listed models the catalog marks');

select * from finish();
rollback;
