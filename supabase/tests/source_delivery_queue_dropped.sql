begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role"='service_role';
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0) from public.sessions
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

-- The retired per-attempt delivery queue is gone.
select hasnt_function('public','claim_session_source_delivery',array[]::text[],'the retired delivery claim stub is gone');
select hasnt_function('public','assert_session_source_delivery_claim',array['uuid','uuid'],
  'the retired claim assertion stub is gone');
select hasnt_function('public','finish_session_source_delivery',array['uuid','uuid','boolean'],
  'the retired finish stub is gone');
select hasnt_function('public','finish_session_source_delivery_with_ref',array['uuid','uuid','text'],
  'the retired receipt stub is gone');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','internal') and p.proname in ('claim_session_source_delivery','assert_session_source_delivery_claim',
    'finish_session_source_delivery','finish_session_source_delivery_with_ref','source_delivery_is_eligible',
    'settle_superseded_source_deliveries')),0::bigint,'no overload of a queue function remains in any schema');
select hasnt_trigger('public','session_source_deliveries','guard_delivered_git_ref','the delivered ref guard trigger is gone');
select hasnt_function('internal','guard_delivered_git_ref',array[]::text[],'the delivered ref guard function is gone');

select hasnt_column('public','session_source_deliveries',column_name,'the inert queue column '||column_name||' is gone')
from unnest(array['status','delivery_attempt_count','next_attempt_at','claim_id','lease_expires_at','last_error_code',
  'delivered_at','delivered_ref']) column_name;
select hasnt_index('public','session_source_deliveries','session_source_deliveries_ready_idx','no queue index remains');
select is((select count(*) from pg_constraint where conrelid='public.session_source_deliveries'::regclass
  and conname in ('session_source_deliveries_status_check','session_source_deliveries_delivered_ref_check')),0::bigint,
  'the queue status and receipt checks are gone');
select is((select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.session_source_deliveries'::regclass
  and conname='session_source_deliveries_check'),
  'CHECK (((base_sha = head_sha) OR ((bundle_sha256 IS NOT NULL) AND ((checkpoint_path IS NOT NULL) OR (bundle_base64 IS NOT NULL)))))',
  'a changed source must keep its digest and its checkpoint object or fallback bytes');
select ok((select convalidated from pg_constraint where conrelid='public.session_source_deliveries'::regclass
  and conname='session_source_deliveries_check'),'the source durability check is validated');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','internal') and p.prokind='f'
    and pg_get_functiondef(p.oid) ~ '\m(delivery_attempt_count|delivered_ref|delivered_at)\M'
    and pg_get_functiondef(p.oid) ~ 'session_source_deliveries'),0::bigint,
  'no function body names a dropped source delivery column');

-- Source preparation is internal: the Data API exposes only the publication RPC.
select hasnt_function('public','prepare_session_source_delivery',
  array['uuid','uuid','text','text','text','text','text','text','text','text'],
  'source preparation is no longer a public RPC');
select has_function('internal','prepare_session_source_delivery',
  array['uuid','uuid','text','text','text','text','text','text','text','text'],'source preparation lives in internal');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where p.proname='prepare_session_source_delivery' and n.nspname not in ('internal')),
  'no exposed schema has a source preparation function');
select ok(not prosecdef and proconfig=array['search_path=""'] and proowner='postgres'::regrole,
  'source preparation keeps SECURITY INVOKER, its empty search_path and its owner')
from pg_proc where oid='internal.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text,text,text)'::regprocedure;
select ok(not has_function_privilege(grantee,
    'internal.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text,text,text)','EXECUTE'),
  grantee||' cannot execute source preparation')
from unnest(array['anon','authenticated']) grantee;
select ok(not exists(select 1 from pg_proc p cross join lateral aclexplode(p.proacl) acl
  where p.oid='internal.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text,text,text)'::regprocedure
    and acl.grantee=0),'PUBLIC cannot execute source preparation');
select ok(has_function_privilege('service_role',
    'internal.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text,text,text)','EXECUTE')
  and has_function_privilege('service_role','public.prepare_session_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)','EXECUTE'),
  'the invoker publication RPC can still run source preparation for service_role');
select ok(pg_get_functiondef('public.prepare_session_source_and_checkpoint_publication(uuid,uuid,text,text,text,text,text,text,text,text,integer,text,timestamp with time zone,bigint,bigint)'::regprocedure)
  ~ 'internal\.prepare_session_source_delivery\(' ,'the publication RPC calls internal source preparation');

-- The publication RPC records a durable source end to end as service_role.
create temp table dropped_fixture as select * from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
  'Dropped source queue fixture','Preserve source','codex','gpt-5.5',null,null,null,null);
update public.sessions set github_repository_id='12b2c3d4-0001-4000-8000-000000000001'
where id=(select session_id from dropped_fixture);
update public.agent_jobs set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
  status='running',attempt_count=1 where id=(select job_id from dropped_fixture);
select public.start_session_job_attempt(f.job_id,1,s.current_stage_id,0,'codex','gpt-5.5','project','wallie/dropped-queue-fixture')
from dropped_fixture f join public.sessions s on s.id=f.session_id;
select public.pin_session_job_git_input(f.job_id,1,f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40))
from dropped_fixture f;
grant select on dropped_fixture to service_role;

set local role service_role;
select set_config('wallie.dropped_queue_prepared',(select public.prepare_session_source_and_checkpoint_publication(
  f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40),repeat('b',40),'Dropped queue','PR body','',
  encode(extensions.digest('private source'::bytea,'sha256'),'hex'),encode('private source'::bytea,'base64'),
  0,'Complete artifact',null,10,20) from dropped_fixture f)::text,true);
select set_config('wallie.dropped_queue_retried',(select public.prepare_session_source_and_checkpoint_publication(
  f.run_id,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40),repeat('b',40),'Dropped queue','PR body','',
  encode(extensions.digest('private source'::bytea,'sha256'),'hex'),encode('private source'::bytea,'base64'),
  0,'Complete artifact',null,10,20) from dropped_fixture f)::text,true);
reset role;
select is(current_setting('wallie.dropped_queue_prepared'),'true','service_role prepares source and publication intent');
select is(current_setting('wallie.dropped_queue_retried'),'true','service_role retries the publication RPC idempotently');
select ok((select d.repository_id='12b2c3d4-0001-4000-8000-000000000001' and d.base_branch='main'
    and d.base_sha=repeat('a',40) and d.head_sha=repeat('b',40) and d.branch_name='wallie/dropped-queue-fixture'
    and d.checkpoint_path is null and d.bundle_base64=encode('private source'::bytea,'base64')
    and d.bundle_sha256=encode(extensions.digest('private source'::bytea,'sha256'),'hex')
    and p.artifact_md='Complete artifact' and not r.source_recovery_required
  from dropped_fixture f join public.session_source_deliveries d on d.run_id=f.run_id
  join public.session_checkpoint_publications p on p.run_id=f.run_id join public.agent_runs r on r.id=f.run_id),
  'the source record and publication intent are saved together');
select is((select count(*) from public.session_source_deliveries where run_id=(select run_id from dropped_fixture)),1::bigint,
  'one source record represents one exact run');

-- The immutability guard that remains still protects an accepted source.
select throws_ok($$update public.session_source_deliveries set bundle_base64=null where run_id=(select run_id from dropped_fixture)$$,
  '23514','Accepted Git source identity is immutable.','accepted fallback bytes cannot be cleared');
select throws_ok($$update public.session_source_deliveries set head_sha=repeat('c',40) where run_id=(select run_id from dropped_fixture)$$,
  '23514','Accepted Git source identity is immutable.','accepted source identity cannot change');
select lives_ok($$update public.session_source_deliveries set bundle_base64=encode('private source'::bytea,'base64')
  where run_id=(select run_id from dropped_fixture)$$,'matching fallback bytes may be re-supplied');

-- With row guards bypassed, the check alone still refuses a changed source without durable bytes.
set local session_replication_role=replica;
select throws_ok($$update public.session_source_deliveries set bundle_base64=null where run_id=(select run_id from dropped_fixture)$$,
  '23514','new row for relation "session_source_deliveries" violates check constraint "session_source_deliveries_check"',
  'a changed source cannot lose both its checkpoint object and its fallback bytes');
select lives_ok($$update public.session_source_deliveries set bundle_base64=null,head_sha=base_sha
  where run_id=(select run_id from dropped_fixture)$$,'an unchanged source needs no bytes');
set local session_replication_role=origin;

select ok(not has_table_privilege('authenticated','public.session_source_deliveries','SELECT')
    and not has_table_privilege('anon','public.session_source_deliveries','SELECT'),
  'browser roles still cannot read source records');
select * from finish();
rollback;
