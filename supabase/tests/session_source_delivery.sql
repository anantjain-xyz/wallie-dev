begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role"='service_role';
set local storage.allow_delete_query='true';
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0) from public.sessions
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

create temp table source_fixture as select * from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
  'Source delivery fixture','Preserve source','codex','gpt-5.5',null,null,null,null);
update public.agent_jobs set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()), status='running',attempt_count=1 where id=(select job_id from source_fixture);
select public.start_session_job_attempt(f.job_id,1,s.current_stage_id,0,'codex','gpt-5.5','project','wallie/source-fixture')
from source_fixture f join public.sessions s on s.id=f.session_id;
select public.pin_session_job_git_input(f.job_id,1,f.run_id,
  (select id from public.github_repositories where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' limit 1),
  'trunk',repeat('a',40)) from source_fixture f;
update public.agent_runs set source_recovery_required=true where id=(select run_id from source_fixture);
create function pg_temp.prepare_source(path text default '',bundle text default encode('private source'::bytea,'base64'))
returns boolean language sql as $$
  select public.prepare_session_source_delivery(f.run_id,
    (select id from public.github_repositories where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' limit 1),
    'trunk',repeat('a',40),repeat('b',40),'Build','Artifact',path,
    encode(extensions.digest('private source'::bytea,'sha256'),'hex'),bundle)
  from source_fixture f;
$$;
create function pg_temp.source() returns public.session_source_deliveries language sql as $$
  select d.* from public.session_source_deliveries d join source_fixture f on f.run_id=d.run_id;
$$;

-- The durable source record.
select throws_ok($$select public.publish_session_job_with_source(job_id,1,run_id,0,'Artifact') from source_fixture$$,
  '23514','Source checkpoint is required before publication.','publication fails closed without a durable checkpoint');
select throws_ok($$select pg_temp.prepare_source('missing','')$$,'23514','Source checkpoint is not durable.',
  'a path without a stored object cannot satisfy the durability gate');
select throws_ok($$select pg_temp.prepare_source('','Y29ycnVwdA==')$$,'23514','Invalid source checkpoint.',
  'fallback bytes must match their recorded digest');
select is(pg_temp.prepare_source(),true,'a bounded DB fallback is durable before publication');
select is((select source_recovery_required from public.agent_runs where id=(select run_id from source_fixture)),false,
  'recording durable source clears retention in the same transaction');
select is(pg_temp.prepare_source(),true,'retrying preparation is idempotent');
select is((select count(*) from public.session_source_deliveries where run_id=(select run_id from source_fixture)),1::bigint,
  'one source record represents one exact run');
select ok((select d.status='superseded' and d.claim_id is null and d.lease_expires_at is null and d.delivery_attempt_count=0
    and d.delivered_at is null and d.delivered_ref is null and d.last_error_code is null
    and d.bundle_base64=encode('private source'::bytea,'base64') and d.base_sha=repeat('a',40) and d.head_sha=repeat('b',40)
    and d.branch_name='wallie/source-fixture' and d.base_branch='trunk'
  from pg_temp.source() d),'a new source record is never queued for per-attempt delivery');

create function pg_temp.expired_source_publication() returns boolean language plpgsql as $$
begin
  perform public.publish_session_job_with_source(job_id,1,run_id,0,'Artifact',clock_timestamp()-interval '1 second') from source_fixture;
  return false;
exception when query_canceled then return true;
end;
$$;
select throws_ok($$select pg_temp.expired_source_publication()$$,'23514','Exact retained remote checkpoint proof is required.',
  'private source durability does not bypass the remote checkpoint publication gate');
select is(public.prepare_session_checkpoint_publication((select run_id from source_fixture),0,'Artifact'),true,
  'source publication records the immutable full artifact intent');
create temp table source_publication_claim as select public.claim_session_checkpoint_publication((select run_id from source_fixture)) as claim_id;
-- Adopt without canonical PR enrollment, as for a session that predates it:
-- even then nothing queues a per-attempt pull request.
alter table public.session_git_heads disable trigger enqueue_session_pr_sync;
select is(public.adopt_session_checkpoint_publication((select run_id from source_fixture),(select claim_id from source_publication_claim),
  'refs/wallie/checkpoints/'||(select run_id::text from source_fixture)||'/'||repeat('b',40),repeat('b',40)),true,
  'verified remote checkpoint makes the artifact and source adoption atomic');
alter table public.session_git_heads enable trigger enqueue_session_pr_sync;
select ok((select d.status='superseded' and d.delivery_attempt_count=0 and d.bundle_base64 is not null
  from pg_temp.source() d),'adoption keeps the source record and its private fallback');

-- The retired queue RPCs keep their signatures for released workers but do nothing.
select is(public.claim_session_source_delivery(),null::uuid,'the retired claim never returns work, even for published source');
select is(public.assert_session_source_delivery_claim((select run_id from source_fixture),gen_random_uuid()),false,
  'no per-attempt delivery claim is ever valid');
select is(public.finish_session_source_delivery((select run_id from source_fixture),gen_random_uuid(),true),false,
  'the retired finish reports nothing finished');
select is(public.finish_session_source_delivery((select run_id from source_fixture),gen_random_uuid(),false),false,
  'the retired finish schedules no retry');
select is(public.finish_session_source_delivery_with_ref((select run_id from source_fixture),gen_random_uuid(),
  'refs/heads/wallie/source-fixture'),false,'the retired receipt records no delivered ref');
select ok((select d.status='superseded' and d.delivery_attempt_count=0 and d.next_attempt_at<=now()
    and d.delivered_at is null and d.delivered_ref is null and d.bundle_base64=encode('private source'::bytea,'base64')
  from pg_temp.source() d),'the retired RPCs leave the source record untouched');
select ok(has_function_privilege('service_role',signature,'EXECUTE')
    and not has_function_privilege('authenticated',signature,'EXECUTE')
    and not has_function_privilege('anon',signature,'EXECUTE'),
  'released workers may still call '||signature)
from (values ('public.claim_session_source_delivery()'),('public.assert_session_source_delivery_claim(uuid,uuid)'),
  ('public.finish_session_source_delivery(uuid,uuid,boolean)'),
  ('public.finish_session_source_delivery_with_ref(uuid,uuid,text)')) api(signature);
select hasnt_function('internal','source_delivery_is_eligible',array['public.session_source_deliveries'],
  'per-attempt delivery eligibility is gone');
select hasnt_function('internal','settle_superseded_source_deliveries',array['integer'],'queue settlement is gone');
select hasnt_function('internal','finish_session_source_delivery_with_ref',array['uuid','uuid','text'],
  'the privileged delivery receipt is gone');

-- No row can re-enter the queue, so dependents need not wait for it.
select throws_ok($$update public.session_source_deliveries set status=state
  from (values ('pending'),('claimed')) states(state) where run_id=(select run_id from source_fixture)$$,
  '23514',null,'a source record cannot become pending or claimed');
select throws_ok($$update public.session_source_deliveries set status='abandoned' where run_id=(select run_id from source_fixture)$$,
  '23514',null,'unknown statuses are still rejected');
select is((select count(*) from public.session_source_deliveries where status in ('pending','claimed')),0::bigint,
  'no source record is pending or claimed');
select is((select column_default from information_schema.columns where table_schema='public'
  and table_name='session_source_deliveries' and column_name='status'),'''superseded''::text','new source records default to superseded');
select hasnt_trigger('public','session_source_deliveries','source_delivery_workspace_admission',
  'the queue admission trigger is gone; preparation asserts admission itself');
select hasnt_index('public','session_source_deliveries','session_source_deliveries_ready_idx','the queue ready index is gone');
select hasnt_index('public','session_source_deliveries','session_source_deliveries_claim_idx','the queue claim index is gone');
select hasnt_index('public','session_source_deliveries','session_source_deliveries_delivered_ref_idx','the receipt index is gone');
select ok(pg_get_functiondef('public.finish_workspace_deletion(uuid)'::regprocedure) !~ 'session_source_deliveries',
  'workspace deletion no longer waits for source delivery leases');
select ok(pg_get_functiondef('internal.claim_session_pr_sync_before_release(uuid)'::regprocedure) !~ 'session_source_deliveries',
  'canonical PR claims no longer consult source delivery leases or attempts');
select ok(pg_get_functiondef('internal.checkpoint_cleanup_ref_is_protected(uuid,text,text,uuid)'::regprocedure) !~ 'delivered_ref',
  'checkpoint cleanup no longer protects legacy delivered refs');
select ok(pg_get_functiondef('internal.checkpoint_execution_input(uuid,uuid,uuid)'::regprocedure) !~ 'session_source_deliveries',
  'checkpoint execution input is fetched only from its verified publication');
select ok(pg_get_functiondef('internal.guard_accepted_git_delivery()'::regprocedure) !~ 'status',
  'the accepted source guard no longer reads delivery status');

-- An accepted source keeps its private fallback: only matching bytes may be re-supplied.
select throws_ok($$update public.session_source_deliveries set bundle_base64=null where run_id=(select run_id from source_fixture)$$,
  '23514','Accepted Git source identity is immutable.','accepted fallback bytes cannot be cleared');
select throws_ok($$update public.session_source_deliveries set status='delivered',bundle_base64=null
  where run_id=(select run_id from source_fixture)$$,
  '23514','Accepted Git source identity is immutable.','a delivered status no longer clears accepted fallback bytes');
select lives_ok($$update public.session_source_deliveries set bundle_base64=encode('private source'::bytea,'base64')
  where run_id=(select run_id from source_fixture)$$,'matching fallback bytes may be re-supplied');

select ok((select not public from storage.buckets where id='session-source-checkpoints'),'checkpoint bucket is private');
select ok(not has_table_privilege('authenticated','public.session_source_deliveries','SELECT'),
  'browser sessions cannot read source bundles or source metadata');
select ok(not has_function_privilege('authenticated','public.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text,text,text)','EXECUTE'),
  'browser sessions cannot record privileged source');

delete from public.github_repositories where id=(select repository_id from pg_temp.source());
select ok((select repository_id is null and bundle_base64 is not null from pg_temp.source()),
  'removing a repository connection preserves the sole durable fallback copy');

insert into public.workspaces(id,name,slug) values('de500000-0000-4000-8000-000000000001','Source deletion fixture','source-deletion-fixture');
insert into public.workspace_members(id,workspace_id,user_id,kind,role) values
('de500000-0000-4000-8000-000000000002','de500000-0000-4000-8000-000000000001','a1b2c3d4-0001-4000-8000-000000000001','human','owner');
insert into storage.objects(bucket_id,name) values('session-source-checkpoints','de500000-0000-4000-8000-000000000001/run.bundle');
select public.begin_workspace_deletion('de500000-0000-4000-8000-000000000001','de500000-0000-4000-8000-000000000002','Source deletion fixture');
select is(public.finish_workspace_deletion('de500000-0000-4000-8000-000000000001'),false,'checkpoint objects prevent premature workspace deletion');
select throws_ok($$insert into storage.objects(bucket_id,name) values('session-source-checkpoints','de500000-0000-4000-8000-000000000001/late.bundle')$$,
'P0010','Workspace deletion is in progress.','late checkpoint uploads cannot recreate a deleting workspace prefix');
delete from storage.objects where bucket_id='session-source-checkpoints' and name='de500000-0000-4000-8000-000000000001/run.bundle';
select is(public.finish_workspace_deletion('de500000-0000-4000-8000-000000000001'),true,'deletion can finish after checkpoint cleanup');
select * from finish();
rollback;
