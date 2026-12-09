begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role"='service_role';
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0) from public.sessions
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

-- The unused columns and their checks are gone.
select hasnt_column('public','session_source_deliveries',column_name,'the unused column '||column_name||' is gone')
from unnest(array['title','body']) column_name;
select is((select count(*) from pg_constraint where conrelid='public.session_source_deliveries'::regclass
  and conname in ('session_source_deliveries_title_check','session_source_deliveries_body_check')),0::bigint,
  'the title and body length checks are gone');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','internal') and p.prokind='f'
    and pg_get_functiondef(p.oid) ~ 'session_source_deliveries'
    and pg_get_functiondef(p.oid) ~ '\m(p_title|p_body)\M'
    and p.oid<>'public.prepare_session_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)'::regprocedure),
  0::bigint,'no function that touches source deliveries takes a title or body, except the legacy wrapper');

-- Source preparation has only the eight-argument signature.
select hasnt_function('internal','prepare_session_source_delivery',
  array['uuid','uuid','text','text','text','text','text','text','text','text'],
  'the ten-argument source preparation is gone');
select has_function('internal','prepare_session_source_delivery',
  array['uuid','uuid','text','text','text','text','text','text'],'the eight-argument source preparation exists');
select is((select count(*) from pg_proc where proname='prepare_session_source_delivery'),1::bigint,
  'source preparation has exactly one overload in any schema');
select has_function('public','prepare_run_source_and_checkpoint_publication',
  array['uuid','uuid','text','text','text','text','text','text','integer','text','timestamp with time zone','bigint','bigint'],
  'the publication RPC without title and body exists');
select has_function('public','prepare_session_source_and_checkpoint_publication',
  array['uuid','uuid','text','text','text','text','text','text','text','text','integer','text','timestamp with time zone','bigint','bigint'],
  'the legacy publication RPC keeps its signature for older workers');
select is((select count(*) from pg_proc where proname in ('prepare_run_source_and_checkpoint_publication',
  'prepare_session_source_and_checkpoint_publication')),2::bigint,'neither publication RPC has an overload');

create temp table preparation_functions(signature regprocedure primary key);
insert into preparation_functions values
  ('internal.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text)'),
  ('public.prepare_run_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)'),
  ('public.prepare_session_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)');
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
select ok(pg_get_functiondef('public.prepare_session_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)'::regprocedure)
  ~ 'public\.prepare_run_source_and_checkpoint_publication\(','the legacy RPC delegates to the new publication RPC');

-- Two identical running attempts: one prepared through the new RPC, one
-- through the legacy RPC with the title and body an older worker sends.
create function pg_temp.title_body_fixture(label text) returns uuid language plpgsql as $$
declare f record;
begin
  select * into f from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Preserve source','codex','gpt-5.5',null,null,null,null);
  update public.sessions set github_repository_id='12b2c3d4-0001-4000-8000-000000000001' where id=f.session_id;
  update public.agent_jobs set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
    status='running',attempt_count=1 where id=f.job_id;
  perform public.start_session_job_attempt(f.job_id,1,(select current_stage_id from public.sessions where id=f.session_id),
    0,'codex','gpt-5.5','project','wallie/title-body-'||f.run_id::text);
  perform public.pin_session_job_git_input(f.job_id,1,f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40));
  update public.agent_runs set source_recovery_required=true where id=f.run_id;
  return f.run_id;
end;
$$;
create temp table title_body_fixtures(label text primary key,run_id uuid not null);
insert into title_body_fixtures values('current',pg_temp.title_body_fixture('Title body current')),
  ('legacy',pg_temp.title_body_fixture('Title body legacy'));
grant select on title_body_fixtures to service_role;

set local role service_role;
select set_config('wallie.title_body_current',(select public.prepare_run_source_and_checkpoint_publication(
  f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40),repeat('b',40),'',
  encode(extensions.digest('private source'::bytea,'sha256'),'hex'),encode('private source'::bytea,'base64'),
  0,'Complete artifact',null,10,20) from title_body_fixtures f where label='current')::text,true);
select set_config('wallie.title_body_legacy',(select public.prepare_session_source_and_checkpoint_publication(
  f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40),repeat('b',40),
  'Plan: '||repeat('t',300),'Complete artifact'||repeat(' body',20000),'',
  encode(extensions.digest('private source'::bytea,'sha256'),'hex'),encode('private source'::bytea,'base64'),
  0,'Complete artifact',null,10,20) from title_body_fixtures f where label='legacy')::text,true);
select set_config('wallie.title_body_legacy_retried',(select public.prepare_session_source_and_checkpoint_publication(
  f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40),repeat('b',40),'Plan: retry','Body','',
  encode(extensions.digest('private source'::bytea,'sha256'),'hex'),encode('private source'::bytea,'base64'),
  0,'Complete artifact') from title_body_fixtures f where label='legacy')::text,true);
reset role;

select is(current_setting('wallie.title_body_current'),'true','service_role prepares source through the new RPC');
select is(current_setting('wallie.title_body_legacy'),'true',
  'service_role prepares source through the legacy RPC, ignoring a title and body the dropped checks would refuse');
select is(current_setting('wallie.title_body_legacy_retried'),'true','the legacy RPC retries idempotently');
select is(
  (select to_jsonb(d)-array['run_id','session_id','job_id','branch_name','created_at'] from title_body_fixtures f
    join public.session_source_deliveries d using(run_id) where f.label='legacy'),
  (select to_jsonb(d)-array['run_id','session_id','job_id','branch_name','created_at'] from title_body_fixtures f
    join public.session_source_deliveries d using(run_id) where f.label='current'),
  'the legacy RPC records the same source row as the new RPC');
select ok((select d.repository_id='12b2c3d4-0001-4000-8000-000000000001' and d.base_branch='main'
    and d.base_sha=repeat('a',40) and d.head_sha=repeat('b',40) and d.attempt_count=1
    and d.branch_name='wallie/title-body-'||f.run_id::text and d.checkpoint_path is null
    and d.bundle_base64=encode('private source'::bytea,'base64')
    and d.bundle_sha256=encode(extensions.digest('private source'::bytea,'sha256'),'hex')
  from title_body_fixtures f join public.session_source_deliveries d using(run_id) where f.label='legacy'),
  'the legacy source row holds the exact source of its run');
select is(
  (select array_agg(jsonb_build_object('artifact_md',p.artifact_md,'expected_artifact_version',p.expected_artifact_version,
    'input_tokens',r.input_tokens,'output_tokens',r.output_tokens,'status',r.status,
    'source_recovery_required',r.source_recovery_required) order by f.label)
  from title_body_fixtures f join public.session_checkpoint_publications p using(run_id)
  join public.agent_runs r on r.id=f.run_id),
  array[
    '{"artifact_md":"Complete artifact","expected_artifact_version":0,"input_tokens":10,"output_tokens":20,"status":"running","source_recovery_required":false}'::jsonb,
    '{"artifact_md":"Complete artifact","expected_artifact_version":0,"input_tokens":10,"output_tokens":20,"status":"running","source_recovery_required":false}'::jsonb],
  'both RPCs record the same publication intent and token usage, and clear recovery retention');

select * from finish();
rollback;
