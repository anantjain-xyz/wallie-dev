begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role"='service_role';

-- Source preparation has only the eight-argument signature.
select has_function('internal','prepare_session_source_delivery',
  array['uuid','uuid','text','text','text','text','text','text'],'the eight-argument source preparation exists');
select is((select count(*) from pg_proc where proname='prepare_session_source_delivery'),1::bigint,
  'source preparation has exactly one overload in any schema');
select is((select count(*) from pg_proc where proname='prepare_run_source_and_checkpoint_publication'),1::bigint,
  'the publication RPC has no overload');

create temp table preparation_functions(signature regprocedure primary key);
insert into preparation_functions values
  ('internal.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text)'),
  ('public.prepare_run_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)');
select ok(not p.prosecdef and p.provolatile='v' and p.proconfig=array['search_path=""'] and p.proowner='postgres'::regrole,
  f.signature::text||' is a volatile SECURITY INVOKER function with an empty search_path, owned by postgres')
from preparation_functions f join pg_proc p on p.oid=f.signature;
select ok(not has_function_privilege(grantee,f.signature,'EXECUTE'),grantee||' cannot execute '||f.signature::text)
from preparation_functions f cross join unnest(array['anon','authenticated']) grantee;
select ok(not exists(select 1 from pg_proc p cross join lateral aclexplode(p.proacl) acl
  where p.oid=f.signature and acl.grantee=0),'PUBLIC cannot execute '||f.signature::text)
from preparation_functions f;
select ok(has_function_privilege('service_role',f.signature,'EXECUTE'),'service_role can execute '||f.signature::text)
from preparation_functions f;
select ok(pg_get_functiondef('public.prepare_run_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)'::regprocedure)
  ~ 'internal\.prepare_session_source_delivery\(','the publication RPC calls internal source preparation');

select * from finish();
rollback;
