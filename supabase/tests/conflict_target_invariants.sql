-- In PL/pgSQL a parameter or RETURNS TABLE column shadows an ON CONFLICT column of the same name,
-- and the statement fails only when it runs. This reads the source of every function.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp view conflict_target as
select procedure.oid::regprocedure as signature, procedure.proargnames as names, target.kind[1] as kind
from pg_catalog.pg_proc procedure
join pg_catalog.pg_language language on language.oid = procedure.prolang and language.lanname = 'plpgsql'
cross join lateral regexp_replace(procedure.prosrc, '--[^\n]*|/\*.*?\*/', ' ', 'g') source(body)
cross join lateral regexp_matches(source.body, '\mon\s+conflict\M\s*(\([^()]*\)|on\s+constraint|do\M)?', 'gi') target(kind)
where procedure.pronamespace in ('public'::regnamespace, 'internal'::regnamespace)
  and procedure.prosrc !~ '#variable_conflict\s+use_column'; -- there the column wins

-- Fix: 754e1603 (#415)
select is_empty($$
  select distinct signature, btrim(shadowed) as shadowed_column
  from conflict_target cross join lateral unnest(string_to_array(translate(lower(kind), '()', ''), ',')) shadowed
  where kind like '(%' and btrim(shadowed) = any(select lower(name) from unnest(names) name)
$$, 'no PL/pgSQL function names an ON CONFLICT column that one of its parameters or result columns shadows');
select is_empty($$select signature from conflict_target where kind is null
    or (kind like '(%' and kind !~ '^\(\s*[a-z_][a-z0-9_]*(\s*,\s*[a-z_][a-z0-9_]*)*\s*\)$')$$,
  'every ON CONFLICT target is a list of columns, a constraint name or absent, so the scan can read it');
select cmp_ok((select count(*) from conflict_target where kind like '(%' and names is not null), '>=', 50::bigint,
  'the scan reads the ON CONFLICT column lists');

select * from finish();
rollback;
