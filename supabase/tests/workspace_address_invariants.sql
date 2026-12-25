-- The address a new workspace gets, alone or in a race. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- A competitor takes the address between the check and the insert, a given number of times in a row, or
-- the insert breaks another unique key. Created first: a later table lock could deadlock with other tests.
create temp sequence create_attempts;
create function pg_temp.lose_race() returns trigger language plpgsql as $$
declare attempt integer;
begin
  if new.name <> 'Race' then return new; end if;
  attempt := nextval('pg_temp.create_attempts');
  if attempt <= current_setting('test.losses')::integer then
    insert into public.workspaces(id, slug, name) values (case when current_setting('test.same_id') = 'yes' then new.id
      else gen_random_uuid() end, case when current_setting('test.same_id') = 'yes' then 'other-' || new.slug else new.slug end, 'Rival');
  end if;
  return new;
end;
$$;
create trigger lose_race before insert on public.workspaces for each row execute function pg_temp.lose_race();

set local request.jwt.claim.role = 'service_role';
insert into auth.users(id, email) values ('ad54f2a7-0000-4000-8000-000000000001', 'workspace-address@example.test');
set local request.jwt.claim.sub = 'ad54f2a7-0000-4000-8000-000000000001';

-- Takes some of base, base-1, ... base-3, then compares the preview with the address the next create gets, and undoes it.
create function pg_temp.next_address(base text, taken integer, out previewed text, out created text, out was_free boolean)
language plpgsql as $$
begin
  begin
    insert into public.workspaces(slug, name)
    select internal.next_available_workspace_slug(base), 'Taken' where taken & 1 = 1;
    insert into public.workspaces(slug, name)
    select rtrim(left(base, 61), '-') || '-' || suffix, 'Taken' from generate_series(1, 3) suffix where taken & (1 << suffix) > 0;
    previewed := public.preview_workspace_slug(base);
    was_free := not exists (select 1 from public.workspaces where slug = previewed);
    created := (public.create_workspace('ad54f2a7-0000-4000-8000-000000000001', 'Any name', base)).slug;
    raise exception 'undo' using errcode = 'P0777';
  exception when sqlstate 'P0777' then return; end;
end;
$$;

-- Fix: ad54f2a7 (#1251)
select is_empty($$
  select base, taken, previewed, created
  from unnest(array['invariant-address', 'invariant-address-1', 'x9-' || repeat('q', 60), 'x9-' || repeat('q', 57) || '-z',
    'x9-' || repeat('q', 56) || '-zz']) base
  cross join generate_series(0, 15) taken cross join lateral pg_temp.next_address(base, taken)
  where previewed is distinct from created or not was_free or (previewed = base) = (taken & 1 = 1)
$$, 'the previewed address is free and is the one the next created workspace gets, whatever is already taken');

create function pg_temp.race(losses integer, same_id text, out result text, out attempts integer) language plpgsql as $$
declare broken text; slugs text[] := '{}';
begin
  perform setval('pg_temp.create_attempts', 1, false), set_config('test.losses', losses::text, true),
    set_config('test.same_id', same_id, true);
  begin
    for made in 1..3 loop
      slugs := slugs || (public.create_workspace('ad54f2a7-0000-4000-8000-000000000001', 'Race', 'invariant-race')).slug;
    end loop;
    result := array_to_string(slugs, ' ');
    raise exception 'undo' using errcode = 'P0777';
  exception when sqlstate 'P0777' then null;
    when unique_violation then get stacked diagnostics broken = constraint_name; result := broken; end;
  attempts := currval('pg_temp.create_attempts');
end;
$$;

-- Fix: ad54f2a7 (#1251)
select is_empty($$
  select losses, same_id, result, attempts from generate_series(0, 6) losses cross join unnest(array['no', 'yes']) same_id
  cross join lateral pg_temp.race(losses, same_id)
  where (result, attempts) is distinct from (case
    when same_id = 'yes' and losses > 0 then row('workspaces_pkey'::text, 1)
    when losses >= 5 then row('workspaces_slug_key'::text, 5)
    else row('invariant-race invariant-race-1 invariant-race-2'::text, 3 + losses) end)
$$, 'workspaces with one name get distinct addresses even after four lost races, and only an address clash is retried');

select * from finish();
rollback;
