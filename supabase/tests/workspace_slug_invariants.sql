-- Rules for the workspace addresses the database allocates. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;

create temp table violation(example text, problem text);

-- Fix: ad54f2a7 (#1251)
do $$
declare n integer; repeat_no integer; name text; candidate text;
begin
  for n in 1..60 loop
    -- Lengths sit on both sides of 63, and separators can land on any position, the cut included.
    select string_agg(substr('abcdefgh019  -_É', 1 + pg_temp.pick(n || 'c' || position, 16), 1), '' order by position)
    into name from generate_series(1, case when n % 4 = 0 then 1 + pg_temp.pick('short' || n, 20)
      else 55 + pg_temp.pick('long' || n, 26) end) position;
    if n % 5 = 0 then name := repeat(chr(97 + n % 26), 62 + n % 3) || ' z'; end if;
    if btrim(name) = '' then name := 'x'; end if;
    for repeat_no in 1..12 loop
      candidate := internal.next_available_workspace_slug(name);
      if candidate !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then insert into violation values (name, 'malformed ' || candidate); end if;
      if length(candidate) > 63 then insert into violation values (name, length(candidate) || ' characters: ' || candidate); end if;
      if exists (select 1 from public.workspaces workspace where workspace.slug = candidate) then
        insert into violation values (name, 'already taken ' || candidate);
      end if;
      insert into public.workspaces(slug, name) values (candidate, 'Slug invariants');
    end loop;
  end loop;
end;
$$;
select is_empty('select * from violation',
  'every allocated workspace address is well formed, free and at most 63 characters, collision suffix included');

select * from finish();
rollback;
