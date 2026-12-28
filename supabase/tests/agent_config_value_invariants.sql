-- Rules for the values workspace_agent_config stores. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
-- A model or provider id part of 1 to 12 characters that starts and ends with a letter or digit.
create function pg_temp.part(seed text) returns text language sql immutable as $$
  select substr('abcxyz0189', 1 + pg_temp.pick(seed || 'first', 10), 1)
    || case when pg_temp.pick(seed || 'single', 5) = 0 then '' else
      coalesce((select string_agg(substr('abcxyz0189._-', 1 + pg_temp.pick(seed || n, 13), 1), '' order by n)
        from generate_series(1, pg_temp.pick(seed || 'length', 11)) n), '')
      || substr('abcxyz0189', 1 + pg_temp.pick(seed || 'last', 10), 1) end
$$;

insert into public.workspaces(id, slug, name) values
  ('0cc10ef0-0000-4000-8000-000000000001', 'agent-config-value-invariants', 'Agent config values');
create temp table violation(rule text, example text, problem text);

-- Whether a real write of this value is stored.
create function pg_temp.stores(setting text, stored jsonb) returns boolean language plpgsql as $$
begin
  insert into public.workspace_agent_config(workspace_id, key, value_json)
  values ('0cc10ef0-0000-4000-8000-000000000001', setting, stored)
  on conflict (workspace_id, key) do update set value_json = excluded.value_json;
  return true;
exception when check_violation then return false;
end;
$$;

-- Fix: 0cc10ef0 (#53)
insert into violation
select 'value', shape.setting || ' = ' || shape.stored, 'stored: ' || pg_temp.stores(shape.setting, shape.stored)
from (
  select setting, to_jsonb(number) as stored, number between low and high as allowed
  from (values ('concurrency_limit', 1, 20), ('stall_timeout_ms', 30000, 1800000), ('max_retries', 0, 10))
      as limits(setting, low, high),
    lateral (select low + step as number from generate_series(-3, 3) step
      union select high + step from generate_series(-3, 3) step
      union select pg_temp.pick(setting || step, 4000000) - 2000000 from generate_series(1, 60) step) numbers
  union all
  select setting, to_jsonb(low + 0.5), false
  from (values ('concurrency_limit', 1), ('stall_timeout_ms', 30000), ('max_retries', 0)) as limits(setting, low)
  union all
  select setting, junk, false
  from unnest(array['concurrency_limit', 'stall_timeout_ms', 'max_retries', 'agent_provider', 'agent_model', 'agent_effort']) setting,
    unnest(array['null', 'true', '[]', '[1]', '{}', '{"a":1}', '""', '" "', '"4\n"', '"Codex"', '"-"']::jsonb[]) junk
  union all
  select 'agent_provider', to_jsonb(name), name in ('codex', 'claude-code', 'cursor', 'opencode', 'pi')
  from unnest(array['codex', 'claude-code', 'cursor', 'opencode', 'pi', 'claude_code', 'anthropic_api', 'constructor',
    'codex ', 'gpt-5']) name
  union all
  select 'agent_effort', to_jsonb(level), level in ('low', 'medium', 'high', 'xhigh', 'max')
  from unnest(array['low', 'medium', 'high', 'xhigh', 'max', 'HIGH', 'high ', 'extreme', 'xlow']) level
  union all
  select 'agent_model', to_jsonb(pg_temp.part('model' || n)), true from generate_series(1, 60) n
  union all
  select 'agent_model', to_jsonb(repeat('a', length)), length <= 100 from generate_series(98, 103) length
  union all
  select 'agent_model', to_jsonb(overlay(pg_temp.part('left' || n) || '#' || pg_temp.part('right' || n)
    placing (array['A', ' ', '$', E'\n', '"'])[1 + n % 5] from 1 + length(pg_temp.part('left' || n)) for 1)), false
  from generate_series(1, 60) n
  union all
  select 'agent_model', to_jsonb('~' || pg_temp.part('model' || n)), false from generate_series(1, 20) n
) shape
where pg_temp.stores(shape.setting, shape.stored) is distinct from shape.allowed;
select is_empty($$select * from violation where rule = 'value'$$,
  'the database stores a limit, provider, model or effort only when it is inside the documented range, list or syntax');

create temp table slashed as
select n, provider, marker, provider || '/' || marker || models as model
from (select n, pg_temp.part('provider' || n) as provider, (array['', '~'])[1 + n % 2] as marker,
    (select string_agg(pg_temp.part('segment' || n || ':' || segment), '/' order by segment)
      from generate_series(1, 1 + pg_temp.pick('segments' || n, 4)) segment) as models
  from generate_series(1, 400) n) generated;

-- Fix: 4e9ee92a (#969), a1cdbea3 (#395)
insert into violation
select 'provider', model, 'read as ' || coalesce(internal.open_code_model_provider(model), 'null') from slashed
where internal.open_code_model_provider(model) is distinct from provider;
select is_empty($$select * from violation where rule = 'provider'$$,
  'an OpenCode model id with any provider, any segments and an optional alias marker yields its provider');

-- Fix: 4e9ee92a (#969), a1cdbea3 (#395)
insert into violation select 'model', model, 'refused' from slashed
where not pg_temp.stores('agent_model', to_jsonb(model));
select is_empty($$select * from violation where rule = 'model'$$,
  'an OpenCode model id with any provider, any segments and an optional alias marker can be stored');

-- Fix: 4e9ee92a (#969)
insert into violation
select 'malformed', broken, 'accepted' from slashed, lateral unnest(array['~' || replace(model, '~', ''),
  provider || '/~~' || split_part(model, '/', 2), model || '/~a', model || '/', '/' || model, provider || '/~',
  model || '//a', upper('x') || model, model || 'X', provider || '/X' || split_part(model, '/', 2)]) broken
where internal.open_code_model_provider(broken) is not null or pg_temp.stores('agent_model', to_jsonb(broken));
select is_empty($$select * from violation where rule = 'malformed'$$,
  'a slashed model id with a misplaced or repeated alias marker, an uppercase letter or an empty segment has no provider and is not stored');

select * from finish();
rollback;
