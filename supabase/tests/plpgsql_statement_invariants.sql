-- PL/pgSQL resolves a statement only when it runs, so a wrong name or type in a rare branch is found by the first
-- caller that reaches it. This resolves every statement of every function, for each table a trigger function serves.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists plpgsql_check with schema extensions;
select no_plan();

create temp table checked as
select procedure.oid::regprocedure as signature, coalesce(served.tgrelid, 0) as relation
from pg_catalog.pg_proc procedure
join pg_catalog.pg_language language on language.oid = procedure.prolang and language.lanname = 'plpgsql'
left join (select distinct tgfoid, tgrelid from pg_catalog.pg_trigger) served on served.tgfoid = procedure.oid
where procedure.pronamespace in ('public'::regnamespace, 'internal'::regnamespace)
  and (procedure.prorettype <> 'trigger'::regtype or served.tgrelid is not null);

select cmp_ok((select count(*) from checked), '>=', 500::bigint, 'the check reads the PL/pgSQL functions');
-- A column missing from NEW or OLD is not reported: a trigger function shared by tables reads each table's own columns.
select is_empty($$
  select signature, relation::regclass, found.lineno, found.sqlstate, found.message
  from checked cross join lateral extensions.plpgsql_check_function_tb(signature, relid => relation, fatal_errors => false,
    other_warnings => false, extra_warnings => false, performance_warnings => false) found
  where found.sqlstate in ('42804', '42P01')
$$, 'no PL/pgSQL statement names an unknown relation or writes a value of the wrong type');

select * from finish();
rollback;
