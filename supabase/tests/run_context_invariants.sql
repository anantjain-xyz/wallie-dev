begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(2);

-- The shape packRunContext() writes: both limits at 128 KiB and a total split over the inputs.
create function pg_temp.manifest(version integer, total integer, parts integer) returns jsonb
language sql immutable as $$
  with input as (
    select part, case when part < parts then total / parts else total - (total / parts) * (parts - 1) end as bytes
    from generate_series(1, parts) part
  )
  select jsonb_build_object('version', version,
    'required', jsonb_agg(jsonb_build_object('key', 'predecessor/' || part,
      'sha256', encode(sha256(part::text::bytea), 'hex'), 'utf8Bytes', bytes)),
    'documents', '[]'::jsonb,
    'conversation', '{"throughSequence":0,"olderOmitted":0,"messages":[]}'::jsonb,
    'budget', jsonb_build_object('maxUtf8Bytes', 131072, 'maxEstimatedTokens', 131072,
      'usedUtf8Bytes', total, 'estimatedTokens', total))
    || case when version = 2 then '{"memories":[]}'::jsonb else '{}'::jsonb end
  from input;
$$;

create temp table context_case as
select version, total, parts,
  internal.is_factory_memory_run_context_manifest(pg_temp.manifest(version, total, parts)) as accepted
from generate_series(1, 2) version
cross join generate_series(1, 5) parts
cross join (
  select unnest(array[0, 1, 32767, 32768, 32769, 35175, 131071, 131072, 131073, 262144]) as total
  union
  select ('x' || substr(md5('context' || seed), 1, 7))::bit(28)::integer % 200000
  from generate_series(1, 60) seed
) size;

-- Fix: ab549b49 (#1031)
select is((select count(*) from context_case where total <= 131072 and accepted is not true), 0::bigint,
  'a manifest of either version whose required inputs total at most 128 KiB is accepted, whatever the split');
select is((select count(*) from context_case where total > 131072 and accepted is not false), 0::bigint,
  'a manifest of either version whose required inputs total more than 128 KiB is refused, whatever the split');

select * from finish();
rollback;
