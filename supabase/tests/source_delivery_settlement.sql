begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role"='service_role';
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0) from public.sessions
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

-- Each fixture session runs one attempt through the production preparation
-- RPC, which records its source delivery row as `pending` with the run still
-- running. Adoption is the only way that run becomes successful.
create temp table settlement_fixture(label text primary key,session_id uuid,job_id uuid,run_id uuid);
create function pg_temp.prepared_attempt(p_label text) returns uuid language plpgsql as $$
declare f record; repository uuid;
begin
  select * into f from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    'Settlement '||p_label,'Preserve source','codex','gpt-5.5',null,null,null,null);
  update public.agent_jobs set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
    status='running',attempt_count=1 where id=f.job_id;
  perform public.start_session_job_attempt(f.job_id,1,s.current_stage_id,0,'codex','gpt-5.5','project','wallie/settlement-'||p_label)
    from public.sessions s where s.id=f.session_id;
  select id into repository from public.github_repositories where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' limit 1;
  perform public.pin_session_job_git_input(f.job_id,1,f.run_id,repository,'trunk',repeat('a',40));
  if not public.prepare_session_source_and_checkpoint_publication(f.run_id,repository,'trunk',repeat('a',40),repeat('b',40),
    'Build','Artifact','',encode(extensions.digest('private source'::bytea,'sha256'),'hex'),
    encode('private source'::bytea,'base64'),0,'Artifact') then
    raise exception 'fixture preparation failed';
  end if;
  insert into settlement_fixture values(p_label,f.session_id,f.job_id,f.run_id);
  return f.run_id;
end;
$$;
create function pg_temp.adopt(p_label text) returns boolean language plpgsql as $$
declare target uuid; claim uuid;
begin
  select run_id into target from settlement_fixture where label=p_label;
  claim:=public.claim_session_checkpoint_publication(target);
  return public.adopt_session_checkpoint_publication(target,claim,
    'refs/wallie/checkpoints/'||target::text||'/'||repeat('b',40),repeat('b',40));
end;
$$;
create function pg_temp.delivery(p_label text) returns public.session_source_deliveries language sql as $$
  select d.* from public.session_source_deliveries d join settlement_fixture f on f.run_id=d.run_id where f.label=p_label;
$$;

-- Keep fixtures independent of whatever other rows the local database holds.
create temp table preexisting as select run_id,status from public.session_source_deliveries;
update public.session_source_deliveries set status='delivered',claim_id=null,lease_expires_at=null,delivered_at=now(),bundle_base64=null
where status in ('pending','claimed');

select ok(pg_temp.prepared_attempt('legacy') is not null,'legacy fixture prepared');
select ok(pg_temp.prepared_attempt('managed') is not null,'managed fixture prepared');
select ok(pg_temp.prepared_attempt('delegated') is not null,'delegated fixture prepared');

select is(public.claim_session_source_delivery(),null::uuid,'running attempts are never claimed');
select is((select array_agg(d.status order by f.label) from settlement_fixture f join public.session_source_deliveries d on d.run_id=f.run_id),
  array['pending','pending','pending'],'running attempts in PR-capable sessions without canonical PR state stay pending');

-- Production path: adoption inserts the checkpoint, head and session_pr_sync
-- in the same transaction that makes the run successful.
select is(pg_temp.adopt('managed'),true,'managed attempt adopts through the production path');
select ok(exists(select 1 from public.session_pr_sync s join settlement_fixture f on f.session_id=s.session_id where f.label='managed'),
  'adoption enqueues the canonical PR for the managed session');
select is((select status from public.agent_runs where id=(select run_id from settlement_fixture where label='managed')),
  'success'::public.agent_run_status,'the managed run succeeded');
select is(internal.source_delivery_is_eligible(pg_temp.delivery('managed')),false,
  'the canonical PR row makes the per-attempt delivery permanently ineligible');

-- A delegated child may never publish a pull request. The marker's own
-- admission triggers need a complete workflow; only its existence matters here.
set local session_replication_role=replica;
insert into internal.factory_workflow_delegations(child_session_id,workspace_id,factory_id,root_session_id,parent_session_id,
  target_occurrence_id,source_transition_id,source_checkpoint_run_id,child_definition_revision_id,child_definition_digest,
  child_job_id,child_run_id,title_sha256,prompt_sha256,recorded_generation,repository_id,repository_full_name,base_branch,
  initial_base_sha,input_sha,source_branch_slot_id)
select f.session_id,'b1b2c3d4-0001-4000-8000-000000000001',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
  gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),repeat('c',64),f.job_id,f.run_id,
  repeat('d',64),repeat('e',64),1,gen_random_uuid(),'acme-corp/webapp','trunk',repeat('a',40),repeat('a',40),gen_random_uuid()
from settlement_fixture f where f.label='delegated';
set local session_replication_role=origin;
select is(internal.workflow_session_can_publish_pull_request((select session_id from settlement_fixture where label='delegated')),false,
  'the delegated child may not publish a pull request');

-- Legacy session: no canonical PR state, as for sessions predating it.
alter table public.session_git_heads disable trigger enqueue_session_pr_sync;
select is(pg_temp.adopt('legacy'),true,'legacy attempt adopts without canonical PR state');
alter table public.session_git_heads enable trigger enqueue_session_pr_sync;
select is(internal.source_delivery_is_eligible(pg_temp.delivery('legacy')),true,'the legacy delivery is genuinely deliverable');

-- The first idle poll settles superseded rows and still claims the deliverable one.
create temp table first_claim as select public.claim_session_source_delivery() as claim_id;
select is((select claim_id from first_claim),(pg_temp.delivery('legacy')).claim_id,'the deliverable row is claimed');
select is((select (d.status,d.delivery_attempt_count,d.lease_expires_at) from pg_temp.delivery('legacy') d),
  ('claimed'::text,1,now()+interval '2 minutes')::record,'claim lease and attempt accounting are unchanged');
select is((pg_temp.delivery('managed')).status,'superseded','a row superseded by canonical PR state is settled');
select is((pg_temp.delivery('delegated')).status,'superseded','a row of a session that may not publish a PR is settled');
select ok((select d.bundle_base64 is not null and d.bundle_sha256 is not null and d.delivery_attempt_count=0
    and d.claim_id is null and d.lease_expires_at is null and d.delivered_at is null and d.last_error_code is null
  from pg_temp.delivery('managed') d),'settlement keeps the source record and fabricates no delivery');
select is((pg_temp.delivery('delegated')).delivery_attempt_count,0,'settlement does not count a delivery attempt');

-- Lease and retry behavior of the deliverable row is unchanged.
select is(public.claim_session_source_delivery(),null::uuid,'an unexpired lease is not claimed again');
select is((pg_temp.delivery('legacy')).status,'claimed','a live lease is never settled');
update public.session_source_deliveries set lease_expires_at=now()-interval '1 second'
where run_id=(select run_id from settlement_fixture where label='legacy');
create temp table second_claim as select public.claim_session_source_delivery() as claim_id;
select ok((select claim_id from second_claim) is not null and (select claim_id from second_claim)<>(select claim_id from first_claim),
  'an expired lease of a deliverable row is reclaimed');
select is(public.finish_session_source_delivery((select run_id from settlement_fixture where label='legacy'),
  (select claim_id from first_claim),true),false,'the old lease cannot finish the replacement');
select is(public.finish_session_source_delivery((select run_id from settlement_fixture where label='legacy'),
  (select claim_id from second_claim),false),true,'a failed delivery is rescheduled');
select is((select (d.status,d.delivery_attempt_count,d.last_error_code,d.next_attempt_at) from pg_temp.delivery('legacy') d),
  ('pending'::text,2,'delivery_failed'::text,now()+interval '60 seconds')::record,'retry backoff is unchanged');
select is(public.claim_session_source_delivery(),null::uuid,'a backed-off retry is not claimed early');
select is((pg_temp.delivery('legacy')).status,'pending','a backed-off deliverable retry stays pending');
update public.session_source_deliveries set next_attempt_at=now() where run_id=(select run_id from settlement_fixture where label='legacy');
create temp table third_claim as select public.claim_session_source_delivery() as claim_id;
select is((select claim_id from third_claim),(pg_temp.delivery('legacy')).claim_id,'a due retry is claimed');

-- Canonical PR state appearing under a live legacy lease waits for that lease.
insert into public.session_pr_sync(session_id,workspace_id,desired_checkpoint_run_id,status)
select session_id,'b1b2c3d4-0001-4000-8000-000000000001',run_id,'pending' from settlement_fixture where label='legacy';
select is(public.claim_session_source_delivery(),null::uuid,'a managed session is never claimed for per-attempt delivery');
select is((pg_temp.delivery('legacy')).status,'claimed','a live lease is left for canonical quiescence');
update public.session_source_deliveries set lease_expires_at=now()-interval '1 second'
where run_id=(select run_id from settlement_fixture where label='legacy');
select is(public.claim_session_source_delivery(),null::uuid,'an expired lease in a managed session is not reclaimed');
select is((select (d.status,d.claim_id,d.lease_expires_at,d.delivery_attempt_count,d.last_error_code) from pg_temp.delivery('legacy') d),
  ('superseded'::text,null::uuid,null::timestamptz,3,'delivery_failed'::text)::record,
  'an expired lease in a managed session is settled with its attempt history');
select is(public.finish_session_source_delivery((select run_id from settlement_fixture where label='legacy'),
  (select claim_id from third_claim),true),false,'the expired worker cannot finish a settled row');

-- One-time settlement (as run by the migration) touches only superseded,
-- unleased rows and is idempotent.
update public.session_source_deliveries set status='pending' where run_id=(select run_id from settlement_fixture where label='managed');
update public.session_source_deliveries set status='claimed',claim_id=gen_random_uuid(),lease_expires_at=now()-interval '1 second',
  delivery_attempt_count=1 where run_id=(select run_id from settlement_fixture where label='delegated');
create temp table delivered_before as select run_id,status,delivered_at from public.session_source_deliveries where status='delivered';
select is(internal.settle_superseded_source_deliveries(1),1,'settlement is bounded by its limit');
select is(internal.settle_superseded_source_deliveries(1000),1,'the remaining superseded row is settled');
select is(internal.settle_superseded_source_deliveries(1000),0,'settlement is idempotent');
select is((select array_agg(d.status order by f.label) from settlement_fixture f join public.session_source_deliveries d on d.run_id=f.run_id),
  array['superseded','superseded','superseded'],'only superseded rows were settled');
select set_eq($$select run_id,status,delivered_at from public.session_source_deliveries where status='delivered'$$,
  $$select run_id,status,delivered_at from delivered_before$$,'delivered rows are untouched');

-- A deliverable pending row and a live lease in a superseded session survive settlement.
update public.session_source_deliveries set status='pending' where run_id=(select run_id from settlement_fixture where label='managed');
update public.session_source_deliveries set status='claimed',claim_id=gen_random_uuid(),lease_expires_at=now()+interval '2 minutes'
where run_id=(select run_id from settlement_fixture where label='delegated');
select is(internal.settle_superseded_source_deliveries(1000),1,'only the superseded pending row is settled');
select is((pg_temp.delivery('delegated')).status,'claimed','a live lease survives settlement');

select throws_ok($$update public.session_source_deliveries set status='abandoned'
  where run_id=(select run_id from settlement_fixture where label='managed')$$,'23514',null,
  'unknown delivery statuses are still rejected');
select ok(not has_function_privilege('authenticated','internal.settle_superseded_source_deliveries(integer)','EXECUTE'),
  'browser sessions cannot settle deliveries');
select ok(has_function_privilege('service_role','public.claim_session_source_delivery()','EXECUTE'),
  'the worker can still claim deliveries');
select * from finish();
rollback;
