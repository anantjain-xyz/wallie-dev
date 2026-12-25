-- Rules for replacing a person's own API keys. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.pci_id(slot integer) returns uuid language sql immutable as $$
  select ('5cb4f7de-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) select pg_temp.pci_id(slot), 'credential-' || slot || '@example.test' from generate_series(1, 3) slot;

-- Every table that holds a person's own API key, found in the catalog, with a key for each person.
create temp table key_table as
select table_name::text as name, exists (select 1 from information_schema.columns provider
  where (provider.table_schema, provider.table_name, provider.column_name) = ('public', key.table_name, 'provider_id')) as by_provider
from information_schema.columns key where table_schema = 'public' and column_name = 'encrypted_api_key'
  and exists (select 1 from information_schema.columns owner where (owner.table_schema, owner.table_name, owner.column_name) = ('public', key.table_name, 'user_id'));
create temp table key_row as
select row_number() over (order by name, slot, provider) as id, name, pg_temp.pci_id(slot) as user_id,
  format('user_id = %L', pg_temp.pci_id(slot)) || case when by_provider then format(' and provider_id = %L', provider) else '' end as scope,
  case when by_provider then ', provider_id' else '' end as more_columns, case when by_provider then format(', %L', provider) else '' end as more_values
from key_table cross join generate_series(1, 3) slot cross join lateral unnest(case when by_provider then array['opencode-go', 'openrouter'] else array[null] end) provider;
create temp table seen(id bigint, step integer, writes_key boolean, generation uuid);

-- Cursor keys are written only by a finished sign-in.
create function pg_temp.finish_cursor_sign_in(person uuid, key text) returns boolean language plpgsql as $$
declare flow uuid;
begin
  insert into public.cursor_auth_flows(user_id, status, claimed_by) values (person, 'processing', 'worker') returning id into flow;
  return public.complete_cursor_auth_flow(flow, 'worker', key, now() + interval '1 day', now());
end;
$$;
-- Each step replaces the key in one of the ways a writer can, or changes something else on the row.
do $$
declare item record; step integer; way text; generation uuid; key text;
begin
  for item in select * from key_row loop
    if item.name = 'user_cursor_credentials' then perform pg_temp.finish_cursor_sign_in(item.user_id, 'key 0');
    else execute format('insert into public.%I(user_id, encrypted_api_key%s) values (%L, ''key 0''%s)', item.name, item.more_columns, item.user_id, item.more_values);
    end if;
    execute format('select credential_generation from public.%I where %s', item.name, item.scope) into strict generation;
    insert into seen values (item.id, 0, true, generation);
    for step in 1..12 loop
      way := (array['update', 'upsert', 'same key', 'stale generation', 'other column'])[1 + (step + item.id) % 5];
      key := case when way = 'same key' then 'key ' || step - 1 else 'key ' || step end;
      if way = 'other column' then execute format('update public.%I set updated_at = now() where %s', item.name, item.scope);
      elsif item.name = 'user_cursor_credentials' then perform pg_temp.finish_cursor_sign_in(item.user_id, key);
      elsif way = 'upsert' then execute format('insert into public.%I(user_id, encrypted_api_key%s) values (%L, %L%s) on conflict (user_id%s) do update set encrypted_api_key = excluded.encrypted_api_key',
        item.name, item.more_columns, item.user_id, key, item.more_values, item.more_columns);
      else execute format('update public.%I set encrypted_api_key = %L%s where %s', item.name, key,
        case when way = 'stale generation' then format(', credential_generation = %L', generation) else '' end, item.scope);
      end if;
      execute format('select credential_generation from public.%I where %s', item.name, item.scope) into strict generation;
      insert into seen values (item.id, step, way <> 'other column', generation);
    end loop;
  end loop;
end;
$$;
create temp table checked as
select name, writes_key, step, exists (select 1 from seen earlier where earlier.id = seen.id and earlier.step < seen.step and earlier.generation = seen.generation) as reused,
  generation = lag(generation) over (partition by id order by step) as unchanged
from seen join key_row using (id);
-- Fix: 5cb4f7de (#927)
select is((select format('%s replaced keys kept an old generation, such as in %s', count(*), min(name)) from checked where writes_key and reused having count(*) > 0), null,
  'replacing a personal API key always gives it a generation the row never had, so a request to remove the old key cannot remove the new one');
select is((select format('%s changes, such as in %s', count(*), min(name)) from checked where step > 0 and not writes_key and not unchanged having count(*) > 0), null,
  'a change that does not write the key keeps its generation');
select ok(count(distinct name) >= 4 and count(*) filter (where writes_key and step > 0) > 90 and count(*) filter (where not writes_key) > 20,
  'the writes cover every table of personal API keys') from checked;
select * from finish();
rollback;
