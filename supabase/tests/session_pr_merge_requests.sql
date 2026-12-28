-- Merge on approval: approving the final selected stage of a code session
-- queues one squash merge of the reviewed head in the approval transaction.
-- Non-final approvals, opted-out pipelines, analysis policies and sessions
-- that include their factory's Linear landing stage queue nothing. The leased drain (claim → begin →
-- finish) retries GitHub refusals until the deadline, never reuses a lost
-- lease, and records a merge that really happened even after a reopening.
-- Fixtures reach review through the real start → publish → PR sync path.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for merge-on-approval tests');
  end if;
end;
$$;

-- The seeded default factory lands through a Linear `land` stage; these
-- fixtures use manual merge unless a test sets the landing stage again.
update public.factory_linear_stage_routing set land_stage_slug=null, land_stage_id=null
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' and factory_id='e1b2c3d4-0001-4000-8000-000000000001';

\ir fixtures/canonical_pr.psql
-- Synchronize the current canonical PR epoch through the real claim→observe→finish path.
create function pg_temp.mr_sync(target_session uuid,pr_number integer)
returns boolean language plpgsql as $$
declare op public.session_pr_operations; epoch public.session_pr_epochs; receipt uuid;
begin
  perform public.claim_session_pr_sync(target_session);
  select * into strict op from public.session_pr_operations
    where session_id=target_session and status='claimed' order by created_at desc limit 1;
  select * into strict epoch from public.session_pr_epochs where id=op.epoch_id;
  receipt:=public.begin_session_pr_sync_observation(op.id,op.claim_id,pr_number,
    'https://github.com/'||epoch.repository_full_name||'/pull/'||pr_number);
  if not public.finish_session_pr_sync(op.id,op.claim_id,op.desired_sha,op.desired_fence_sha,pr_number,
    'https://github.com/'||epoch.repository_full_name||'/pull/'||pr_number,'open',false,op.desired_sha,now(),receipt) then
    raise exception 'Canonical PR synchronization failed'; end if;
  return true;
end;
$$;
create function pg_temp.mr_approve(target_session uuid)
returns text language plpgsql as $$
declare owner public.sessions; result record;
begin
  select * into strict owner from public.sessions where id=target_session;
  select * into result from public.approve_session_stage(target_session,owner.workspace_id,owner.current_stage_id,
    owner.current_artifact_id,owner.current_artifact_version,'c1b2c3d4-0001-4000-8000-000000000001',
    'codex','gpt-5.5','project',owner.artifact_review_revision);
  return case when result.id is null then 'refused' else result.phase_status::text end;
end;
$$;
-- A plan → build session whose plan awaits review with its head synced to PR `pr_number`.
create function pg_temp.mr_plan_only(label text, pr_number integer,
  target_pipeline uuid default '60600000-0000-4000-8000-000000000001', stages uuid[] default null)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Merge the reviewed head','codex','gpt-5.5',null,null,'12b2c3d4-0001-4000-8000-000000000001',
    target_pipeline,stages);
  started:=pg_temp.pr_start(fixture.job_id);
  perform pg_temp.pr_publish(fixture.job_id,started,repeat('b',40));
  perform pg_temp.mr_sync(fixture.session_id,pr_number);
  return fixture.session_id;
end;
$$;
-- The same session with its plan approved, resting at its final build stage
-- with the build head synced to the same PR.
create function pg_temp.mr_final(label text, pr_number integer, build_sha text,
  target_pipeline uuid default '60600000-0000-4000-8000-000000000001', stages uuid[] default null)
returns uuid language plpgsql as $$
declare target_session uuid:=pg_temp.mr_plan_only(label,pr_number,target_pipeline,stages); started uuid; next_job public.agent_jobs;
begin
  if pg_temp.mr_approve(target_session) <> 'in_progress' then raise exception 'Plan approval failed'; end if;
  select * into strict next_job from public.agent_jobs job
    where job.session_id=target_session and job.status='queued' order by job.created_at desc limit 1;
  started:=pg_temp.pr_start(next_job.id);
  perform pg_temp.pr_publish(next_job.id,started,build_sha);
  perform pg_temp.mr_sync(target_session,pr_number);
  return target_session;
end;
$$;
create function pg_temp.mr_request(target_session uuid)
returns public.session_pr_merge_requests language sql as $$
  select * from public.session_pr_merge_requests where session_id=target_session order by created_at desc, id desc limit 1;
$$;
create function pg_temp.mr_open_pr(target_session uuid)
returns boolean language sql as $$
  select exists(select 1 from public.session_pr_sync sync
    join public.session_pr_epochs epoch on epoch.id=sync.current_epoch_id
    where sync.session_id=target_session and epoch.pr_number is not null and epoch.pr_state='open');
$$;
create function pg_temp.mr_claim(target_session uuid)
returns jsonb language sql as $$
  select public.claim_session_pr_merge_requests(5,target_session);
$$;

insert into public.pipelines(id,workspace_id,name)
values('60600000-0000-4000-8000-000000000001','b1b2c3d4-0001-4000-8000-000000000001','Merge on approval');
insert into public.pipeline_stages(id,pipeline_id,workspace_id,position,slug,name)
select gen_random_uuid(),'60600000-0000-4000-8000-000000000001','b1b2c3d4-0001-4000-8000-000000000001',position,slug,name
from (values (1,'plan','Plan'),(2,'build','Build')) stage(position,slug,name);

-- ------------------------------------------------------------------ enqueue

select pg_temp.mr_final('Merge enqueue',601,repeat('c',40));
select is((select count(*)::integer from public.session_pr_merge_requests r join public.sessions s on s.id=r.session_id
  where s.title='Merge enqueue'),0,'a non-final approval queues no merge');
select is((select phase_status::text from public.sessions where title='Merge enqueue'),'awaiting_review',
  'the build stage awaits review');
-- The session view's reader: members see whether approval merges, never as service code.
create function pg_temp.mr_status(target_session uuid)
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub','a1b2c3d4-0002-4000-8000-000000000002',true);
  result:=public.session_pr_merge_status(target_session);
  reset role;
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  return result;
end;
$$;
grant execute on function pg_temp.mr_status(uuid) to authenticated;
select is(pg_temp.mr_status((select id from public.sessions where title='Merge enqueue')),
  jsonb_build_object('mergesOnFinalApproval',true,'request',null),
  'a member sees that approving the final stage merges the open PR');
select is(pg_temp.mr_status(gen_random_uuid()),null,'an unknown session has no merge status');
select is((select pg_temp.mr_status(s.id) from (select pg_temp.mr_plan_only('Merge plan only',615) as id) s),
  jsonb_build_object('mergesOnFinalApproval',false,'request',null),
  'approving an earlier stage does not merge, even with an open PR');
select is((select pg_temp.mr_open_pr(id) and phase_status='awaiting_review' from public.sessions where title='Merge plan only'),
  true,'the earlier-stage session has an open PR and awaits review');
select is(pg_temp.mr_approve((select id from public.sessions where title='Merge enqueue')),'approved',
  'final approval succeeds');
select is((select pg_temp.mr_status(id)->'request'->>'status' from public.sessions where title='Merge enqueue'),
  'pending','a member reads the queued merge');
select is((select (r.status,r.pr_number,r.expected_head_sha,r.merge_method,r.attempt_count)::text
  from public.sessions s cross join lateral pg_temp.mr_request(s.id) r where s.title='Merge enqueue'),
  ('pending',601,repeat('c',40),'squash',0)::text,
  'final approval queues one squash merge bound to the reviewed head');
select is((select r.deadline_at - receipt.approved_at from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r
  join public.session_stage_approval_receipts receipt on receipt.id=r.approval_receipt_id
  where s.title='Merge enqueue'),interval '24 hours','the merge deadline is 24 hours after approval');
select is((select receipt.stage_id=s.current_stage_id from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r
  join public.session_stage_approval_receipts receipt on receipt.id=r.approval_receipt_id
  where s.title='Merge enqueue'),true,'the request is bound to the final-stage approval receipt');

-- ------------------------------------------------------------------ drain

create temporary table mr_claims(label text primary key, claim jsonb);
insert into mr_claims select 'first',pg_temp.mr_claim(id) from public.sessions where title='Merge enqueue';
select is((select jsonb_array_length(claim) from mr_claims where label='first'),1,'the drain claims the request');
select is((select (claim->0->>'expectedHeadSha',claim->0->>'prNumber',claim->0->>'mergeMethod',claim->0->>'attempt',
  claim->0->>'repositoryFullName' is not null,claim->0->>'branchName' is not null)::text from mr_claims where label='first'),
  (repeat('c',40),'601','squash','1',true,true)::text,'the claim carries the PR identity and the reviewed head');
select is((select status from public.session_pr_merge_requests where id=(select (claim->0->>'id')::uuid from mr_claims where label='first')),
  'claimed','the request is leased');
select is((select jsonb_array_length(pg_temp.mr_claim(id)) from public.sessions where title='Merge enqueue'),0,
  'a leased request is not claimed twice');
select is(public.begin_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='first'),gen_random_uuid()),
  false,'begin refuses another lease');
select is(public.begin_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='first'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='first')),true,'begin accepts the lease holder');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='first'),
  gen_random_uuid(),'merged',null,repeat('e',40)),false,'another lease cannot settle the request');
select throws_ok($$select public.finish_session_pr_merge(gen_random_uuid(),gen_random_uuid(),'blocked')$$,
  '22023',null,'a refusal needs an error code');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='first'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='first'),'blocked','required_checks_pending'),
  true,'a GitHub refusal is recorded');
select is((select (status,last_error_code,claim_token is null,settled_at is null,
  next_attempt_at between clock_timestamp() + interval '50 seconds' and clock_timestamp() + interval '70 seconds')::text
  from public.session_pr_merge_requests where id=(select (claim->0->>'id')::uuid from mr_claims where label='first')),
  ('blocked','required_checks_pending',true,true,true)::text,'a blocked merge retries after a backoff');
select is((select jsonb_array_length(pg_temp.mr_claim(id)) from public.sessions where title='Merge enqueue'),0,
  'a blocked merge waits for its backoff');

update public.session_pr_merge_requests set next_attempt_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='first');
insert into mr_claims select 'second',pg_temp.mr_claim(id) from public.sessions where title='Merge enqueue';
select is((select claim->0->>'attempt' from mr_claims where label='second'),'2','a due blocked merge is claimed again');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='second'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='second'),'released'),true,'a late drain releases its lease');
select is((select (status,attempt_count,claim_token is null)::text from public.session_pr_merge_requests
  where id=(select (claim->0->>'id')::uuid from mr_claims where label='second')),('blocked',1,true)::text,
  'a released lease does not spend an attempt');

-- An expired lease is claimed again: the earlier holder can no longer settle it.
insert into mr_claims select 'third',pg_temp.mr_claim(id) from public.sessions where title='Merge enqueue';
update public.session_pr_merge_requests set lease_expires_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='third');
select is(public.begin_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='third'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='third')),false,'begin refuses an expired lease');
insert into mr_claims select 'fourth',pg_temp.mr_claim(id) from public.sessions where title='Merge enqueue';
select is((select claim->0->>'attempt' from mr_claims where label='fourth'),'3','an expired lease is claimed again');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='third'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='third'),'merged',null,repeat('e',40)),false,
  'the expired holder cannot settle the request');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='fourth'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='fourth'),'merged',null,repeat('e',40)),true,
  'the current holder records the merge');
select is((select (status,merge_commit_sha,last_error_code is null,settled_at is not null,claim_token is null)::text
  from public.session_pr_merge_requests where id=(select (claim->0->>'id')::uuid from mr_claims where label='fourth')),
  ('merged',repeat('e',40),true,true,true)::text,'a merged request is settled with its merge commit');
select is((select phase_status::text from public.sessions where title='Merge enqueue'),'approved',
  'the session stays approved');
select is((select count(*)::integer from public.agent_jobs j join public.sessions s on s.id=j.session_id
  where s.title='Merge enqueue' and j.status in ('queued','started','running')),0,'merging creates no agent work');

select ok(exists(select 1 from pg_catalog.pg_publication_tables where pubname='supabase_realtime'
  and schemaname='public' and tablename='pipeline_merge_on_approval_settings'),
  'open session views hear merge-on-approval setting changes');

-- ------------------------------------------------------------------ backoff cap

-- A long-blocked merge keeps a 30-minute backoff instead of overflowing 2^n.
select pg_temp.mr_final('Merge backoff cap',699,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge backoff cap';
update public.session_pr_merge_requests r set attempt_count=40
from public.sessions s where s.id=r.session_id and s.title='Merge backoff cap';
insert into mr_claims select 'backoff cap',pg_temp.mr_claim(id) from public.sessions where title='Merge backoff cap';
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='backoff cap'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='backoff cap'),'blocked','required_checks_pending'),true,
  'a refusal after many attempts is recorded');
select is((select (status,next_attempt_at between clock_timestamp() + interval '29 minutes'
  and clock_timestamp() + interval '31 minutes')::text from public.session_pr_merge_requests
  where id=(select (claim->0->>'id')::uuid from mr_claims where label='backoff cap')),
  ('blocked',true)::text,'a long-blocked merge retries after at most 30 minutes');

-- ------------------------------------------------------------------ deadline

select pg_temp.mr_final('Merge deadline',602,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge deadline';
insert into mr_claims select 'deadline',pg_temp.mr_claim(id) from public.sessions where title='Merge deadline';
update public.session_pr_merge_requests set deadline_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='deadline');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='deadline'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='deadline'),'blocked','required_checks_pending'),true,
  'a refusal past the deadline is recorded');
select is((select (status,last_error_code,settled_at is not null)::text from public.session_pr_merge_requests
  where id=(select (claim->0->>'id')::uuid from mr_claims where label='deadline')),
  ('failed','required_checks_pending',true)::text,'a refusal past the deadline fails with its reason');

select pg_temp.mr_final('Merge expired',603,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge expired';
update public.session_pr_merge_requests r set attempt_count=4, status='blocked', last_error_code='branch_protection',
  next_attempt_at=clock_timestamp()-interval '1 second', deadline_at=clock_timestamp()-interval '1 second'
from public.sessions s where s.id=r.session_id and s.title='Merge expired';
select is((select jsonb_array_length(pg_temp.mr_claim(id)) from public.sessions where title='Merge expired'),0,
  'a tried request is not claimed past its deadline');
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge expired'),('failed','branch_protection')::text,'it fails with its last reason');

-- A merge that was sent but never answered before the deadline has an unknown
-- outcome, whatever an earlier attempt reported; a later observed merge settles it.
create function pg_temp.mr_observe_merged(target_session uuid, head_sha text)
returns boolean language plpgsql as $$
declare epoch public.session_pr_epochs; observation uuid;
begin
  select e.* into strict epoch from public.session_pr_epochs e
    join public.session_pr_sync sync on sync.current_epoch_id=e.id where sync.session_id=target_session;
  observation:=public.begin_session_pr_observation(epoch.workspace_id,epoch.repository_id,
    epoch.branch_name,epoch.pr_number);
  return public.finish_session_pr_observation(observation,epoch.pr_url,'merged',false,head_sha,
    clock_timestamp()+interval '1 second');
end;
$$;
select pg_temp.mr_final('Merge lost at deadline',616,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge lost at deadline';
insert into mr_claims select 'lost first',pg_temp.mr_claim(id) from public.sessions where title='Merge lost at deadline';
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='lost first'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='lost first'),'blocked','required_checks_pending'),
  true,'an earlier attempt is refused');
update public.session_pr_merge_requests set next_attempt_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='lost first');
insert into mr_claims select 'lost',pg_temp.mr_claim(id) from public.sessions where title='Merge lost at deadline';
select is(public.begin_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='lost'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='lost')),true,'the next attempt may send the merge');
-- The worker exits before it records the answer; its lease and the deadline pass.
update public.session_pr_merge_requests set lease_expires_at=clock_timestamp()-interval '2 seconds',
  deadline_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='lost');
select is((select jsonb_array_length(pg_temp.mr_claim(id)) from public.sessions where title='Merge lost at deadline'),0,
  'an unanswered merge is not sent again past its deadline');
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge lost at deadline'),('failed','merge_outcome_unknown')::text,
  'it fails with an unknown outcome instead of the earlier refusal');
select is(pg_temp.mr_observe_merged(id,repeat('d',40)),true,'the merged PR is observed')
from public.sessions where title='Merge lost at deadline';
select is((select (r.status,r.last_error_code is null,r.settled_at is not null)::text from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r where s.title='Merge lost at deadline'),('merged',true,true)::text,
  'the observed merge replaces the unknown outcome');

select pg_temp.mr_final('Merge unreadable at deadline',617,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge unreadable at deadline';
insert into mr_claims select 'unreadable',pg_temp.mr_claim(id) from public.sessions where title='Merge unreadable at deadline';
update public.session_pr_merge_requests set deadline_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='unreadable');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='unreadable'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='unreadable'),'retry','github_unavailable'),true,
  'an unreadable answer past the deadline is recorded');
select is(pg_temp.mr_observe_merged(id,repeat('d',40)),true,'its merged PR is observed')
from public.sessions where title='Merge unreadable at deadline';
select is((select (r.status,r.last_error_code is null)::text from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r where s.title='Merge unreadable at deadline'),('merged',true)::text,
  'the observed merge replaces the unreadable answer');

-- A merge Wallie did not send stays failed: another head, or a definitive refusal.
select pg_temp.mr_final('Merge other head',618,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge other head';
insert into mr_claims select 'other head',pg_temp.mr_claim(id) from public.sessions where title='Merge other head';
update public.session_pr_merge_requests set deadline_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='other head');
select public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='other head'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='other head'),'retry','github_unavailable');
select pg_temp.mr_observe_merged(id,repeat('7',40)) from public.sessions where title='Merge other head';
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge other head'),('failed','github_unavailable')::text,'a merge of another head does not settle it');
select pg_temp.mr_final('Merge unknown head',620,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge unknown head';
insert into mr_claims select 'unknown head',pg_temp.mr_claim(id) from public.sessions where title='Merge unknown head';
update public.session_pr_merge_requests set deadline_at=clock_timestamp()-interval '1 second'
where id=(select (claim->0->>'id')::uuid from mr_claims where label='unknown head');
select public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='unknown head'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='unknown head'),'retry','github_unavailable');
select is(pg_temp.mr_observe_merged(id,null),true,'a merge without a reported head is observed')
from public.sessions where title='Merge unknown head';
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge unknown head'),('failed','github_unavailable')::text,
  'a merge whose head GitHub no longer reports does not settle it');
select pg_temp.mr_final('Merge refused',619,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge refused';
insert into mr_claims select 'refused',pg_temp.mr_claim(id) from public.sessions where title='Merge refused';
select public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='refused'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='refused'),'failed','github_permission_denied');
select pg_temp.mr_observe_merged(id,repeat('d',40)) from public.sessions where title='Merge refused';
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge refused'),('failed','github_permission_denied')::text,
  'a definitive refusal stays failed when a person merges the PR');

-- ------------------------------------------------------------------ supersede

select pg_temp.mr_final('Merge reopened',604,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge reopened';
insert into mr_claims select 'reopened',pg_temp.mr_claim(id) from public.sessions where title='Merge reopened';
-- Linear Rework (or any reopening) moves the approved session back to work.
update public.sessions set phase_status='rejected' where title='Merge reopened';
select is((select (status,last_error_code,claim_token is not null)::text from public.session_pr_merge_requests
  where id=(select (claim->0->>'id')::uuid from mr_claims where label='reopened')),
  ('superseded','session_reopened',true)::text,'reopening supersedes the leased request');
select is(public.begin_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='reopened'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='reopened')),false,'begin refuses a reopened session');
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='reopened'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='reopened'),'merged',null,repeat('f',40)),true,
  'a merge that happened before the reopening is still recorded');
select is((select (status,merge_commit_sha,last_error_code is null)::text from public.session_pr_merge_requests
  where id=(select (claim->0->>'id')::uuid from mr_claims where label='reopened')),('merged',repeat('f',40),true)::text,
  'the request records the real merge');

select pg_temp.mr_final('Merge reopened late',605,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge reopened late';
insert into mr_claims select 'late',pg_temp.mr_claim(id) from public.sessions where title='Merge reopened late';
update public.sessions set phase_status='rejected' where title='Merge reopened late';
select is(public.finish_session_pr_merge((select (claim->0->>'id')::uuid from mr_claims where label='late'),
  (select (claim->0->>'claimToken')::uuid from mr_claims where label='late'),'blocked','required_checks_pending'),false,
  'a refusal after a reopening is dropped');
select is((select (status,last_error_code,claim_token is null)::text from public.session_pr_merge_requests
  where id=(select (claim->0->>'id')::uuid from mr_claims where label='late')),
  ('superseded','session_reopened',true)::text,'the superseded request stays superseded');

select pg_temp.mr_final('Merge pending reopened',606,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge pending reopened';
update public.sessions set phase_status='rejected' where title='Merge pending reopened';
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge pending reopened'),('superseded','session_reopened')::text,'reopening supersedes a pending request');

select pg_temp.mr_final('Merge closed',607,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge closed';
update public.session_pr_epochs e set pr_state='closed' from public.sessions s
where s.id=e.session_id and s.title='Merge closed';
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge closed'),('superseded','pr_closed')::text,'a closed PR supersedes the request');

select pg_temp.mr_final('Merge observed',608,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge observed';
update public.session_pr_epochs e set pr_state='merged' from public.sessions s
where s.id=e.session_id and s.title='Merge observed';
select is((select (r.status,r.settled_at is not null)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge observed'),('merged',true)::text,'an observed merge settles the request');

select pg_temp.mr_final('Merge head moved',609,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge head moved';
update public.session_pr_merge_requests r set expected_head_sha=repeat('9',40)
from public.sessions s where s.id=r.session_id and s.title='Merge head moved';
select is((select jsonb_array_length(pg_temp.mr_claim(id)) from public.sessions where title='Merge head moved'),0,
  'a request for another head is not claimed');
select is((select (r.status,r.last_error_code)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge head moved'),('superseded','head_changed')::text,'it is superseded');

select pg_temp.mr_final('Merge sync pending',610,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge sync pending';
update public.session_pr_epochs e set pr_head_sha=repeat('8',40) from public.sessions s
where s.id=e.session_id and s.title='Merge sync pending';
update public.session_pr_sync sync set status='pending' from public.sessions s
where s.id=sync.session_id and s.title='Merge sync pending';
select is((select jsonb_array_length(pg_temp.mr_claim(id)) from public.sessions where title='Merge sync pending'),0,
  'a PR still synchronizing to the reviewed head is not claimed');
select is((select (r.status,r.last_error_code,r.next_attempt_at > clock_timestamp())::text from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r where s.title='Merge sync pending'),
  ('blocked','pr_sync_pending',true)::text,'it waits for the synchronization');

-- Linear Rework through the real transition reopens an approved, linked
-- manual-merge session and supersedes its pending merge.
select pg_temp.mr_final('Merge Linear rework',615,repeat('d',40));
update public.sessions set linear_issue_id='MERGE-RW' where title='Merge Linear rework';
select is(pg_temp.mr_approve(id),'approved','a linked session approves') from public.sessions where title='Merge Linear rework';
select is((select (s.archived_at is null,r.status)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge Linear rework'),(true,'pending')::text,'a linked manual-merge session stays open with a pending merge');
select is((select t.outcome from public.sessions s cross join lateral public.apply_linear_session_transition(s.id,
  s.workspace_id,'MERGE-RW',s.updated_at,
  (select updated_at from public.workspace_linear_routing where workspace_id=s.workspace_id),
  'span-merge-rw',now()+interval '1 second','state-rework',now()+interval '1 second','Rework','codex','gpt-5.5','project') t
  where s.title='Merge Linear rework'),'routed','Linear Rework reroutes the approved session');
select is((select (s.phase_status::text,r.status,r.last_error_code)::text from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r where s.title='Merge Linear rework'),
  ('rejected','superseded','session_reopened')::text,'Linear Rework supersedes the pending merge');

-- ------------------------------------------------------------------ eligibility

select pg_temp.mr_final('Merge landing stage',611,repeat('d',40));
update public.factory_linear_stage_routing set land_stage_slug='build'
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' and factory_id='e1b2c3d4-0001-4000-8000-000000000001';
select is(pg_temp.mr_approve(id),'approved','a factory with a landing stage still approves')
from public.sessions where title='Merge landing stage';
select is((select count(*)::integer from public.session_pr_merge_requests r join public.sessions s on s.id=r.session_id
  where s.title='Merge landing stage'),0,'a factory with a landing stage keeps agent landing');
select is((select pg_temp.mr_open_pr(id) and phase_status='approved' from public.sessions where title='Merge landing stage'),true,
  'a factory with a landing stage skips a session that has an open PR and is approved');
update public.factory_linear_stage_routing set land_stage_slug=null
where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' and factory_id='e1b2c3d4-0001-4000-8000-000000000001';

-- The landing stage counts only for a session that includes it.
insert into public.pipelines(id,workspace_id,name)
values('60600000-0000-4000-8000-000000000002','b1b2c3d4-0001-4000-8000-000000000001','Merge with landing');
insert into public.pipeline_stages(id,pipeline_id,workspace_id,position,slug,name) values
  ('60600000-0002-4000-8000-000000000001','60600000-0000-4000-8000-000000000002','b1b2c3d4-0001-4000-8000-000000000001',1,'plan','Plan'),
  ('60600000-0002-4000-8000-000000000002','60600000-0000-4000-8000-000000000002','b1b2c3d4-0001-4000-8000-000000000001',2,'build','Build'),
  ('60600000-0002-4000-8000-000000000003','60600000-0000-4000-8000-000000000002','b1b2c3d4-0001-4000-8000-000000000001',3,'merge-pr','Merge PR');
create function pg_temp.mr_without_landing(label text, pr_number integer)
returns uuid language sql as $$
  select pg_temp.mr_final(label,pr_number,repeat('d',40),'60600000-0000-4000-8000-000000000002',
    array['60600000-0002-4000-8000-000000000001','60600000-0002-4000-8000-000000000002']::uuid[]);
$$;
create function pg_temp.mr_land_route(slug text, stage_id uuid)
returns void language sql as $$
  update public.factory_linear_stage_routing set land_stage_slug=slug, land_stage_id=stage_id
  where workspace_id='b1b2c3d4-0001-4000-8000-000000000001' and factory_id='e1b2c3d4-0001-4000-8000-000000000001';
$$;
create function pg_temp.mr_linear(target_session uuid, status_name text, span integer)
returns text language sql as $$
  select t.outcome from public.sessions s cross join lateral public.apply_linear_session_transition(s.id,
    s.workspace_id,s.linear_issue_id,s.updated_at,
    (select updated_at from public.workspace_linear_routing where workspace_id=s.workspace_id),
    'span-'||span,now()+span*interval '1 second','state-'||status_name,now()+span*interval '1 second',
    status_name,'codex','gpt-5.5','project') t
  where s.id=target_session;
$$;
select pg_temp.mr_land_route('merge-pr',null);

select pg_temp.mr_without_landing('Merge without landing',616);
update public.sessions set linear_issue_id='MERGE-NL' where title='Merge without landing';
select is((select pg_temp.mr_status(id)->'mergesOnFinalApproval' from public.sessions where title='Merge without landing'),
  'true'::jsonb,'a session that leaves out the landing stage shows that approval merges');
select is(pg_temp.mr_approve(id),'approved','a session without the landing stage approves')
from public.sessions where title='Merge without landing';
select is((select (r.status,r.pr_number)::text from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge without landing'),('pending',616)::text,'its approval queues the merge');
select is((select archived_at is null from public.sessions where title='Merge without landing'),true,
  'it stays open for Linear');
select is((select pg_temp.mr_linear(id,'Done',1) from public.sessions where title='Merge without landing'),'completed',
  'Linear Done closes it');
select is((select archived_at is not null from public.sessions where title='Merge without landing'),true,
  'the closed session is archived');

select pg_temp.mr_without_landing('Merge without landing rework',617);
update public.sessions set linear_issue_id='MERGE-NR' where title='Merge without landing rework';
select pg_temp.mr_approve(id) from public.sessions where title='Merge without landing rework';
select is((select pg_temp.mr_linear(id,'Rework',1) from public.sessions where title='Merge without landing rework'),
  'routed','Linear Rework reopens it');

select pg_temp.mr_final('Merge with landing',618,repeat('d',40),'60600000-0000-4000-8000-000000000002');
select is(pg_temp.mr_approve(id),'in_progress','a session with the landing stage continues to it')
from public.sessions where title='Merge with landing';
select is((select count(*)::integer from public.session_pr_merge_requests r join public.sessions s on s.id=r.session_id
  where s.title='Merge with landing'),0,'the landing stage lands that pull request');

-- A published route names the landing stage by ID. Linear Done then reports a
-- missing stage for a session without it, so approval still archives it.
select pg_temp.mr_land_route('merge-pr','60600000-0002-4000-8000-000000000003');
select pg_temp.mr_without_landing('Merge without published landing',619);
update public.sessions set linear_issue_id='MERGE-NP' where title='Merge without published landing';
select pg_temp.mr_approve(id) from public.sessions where title='Merge without published landing';
select is((select (r.status,s.archived_at is not null)::text from public.sessions s
  cross join lateral pg_temp.mr_request(s.id) r where s.title='Merge without published landing'),
  ('pending',true)::text,'a published landing stage left out of the session does not stop the merge');

select pg_temp.mr_land_route('build','60600000-0002-4000-8000-000000000002');
select pg_temp.mr_without_landing('Merge published landing',620);
update public.sessions set linear_issue_id='MERGE-PL' where title='Merge published landing';
select pg_temp.mr_approve(id) from public.sessions where title='Merge published landing';
select is((select (pg_temp.mr_request(id) is null,phase_status::text,archived_at is not null)::text
  from public.sessions where title='Merge published landing'),(true,'approved',true)::text,
  'the final stage being the published landing stage queues no merge and archives');

-- A route whose stage was renamed away cannot show that the session lacks it.
select pg_temp.mr_land_route('renamed-away',null);
select pg_temp.mr_without_landing('Merge unknown landing',621);
select pg_temp.mr_approve(id) from public.sessions where title='Merge unknown landing';
select is((select (pg_temp.mr_request(id) is null,phase_status::text)::text
  from public.sessions where title='Merge unknown landing'),(true,'approved')::text,
  'a landing route that names no stage queues no merge');
select pg_temp.mr_land_route(null,null);

select is((public.save_delivery_policy('b1b2c3d4-0001-4000-8000-000000000001','60600000-0000-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',0,jsonb_build_object('version',1,'deliveryMode','code',
  'requiredChecks','[]'::jsonb,'minimumApprovals',0,'requireCodeOwnerReview',false,
  'requireResolvedThreads',false,'requiredEvidence','[]'::jsonb,'freshnessSeconds',3600,
  'requireArtifactApprovalForDelivery',false))).revision,1::bigint,'a code delivery policy is saved');
select pg_temp.mr_final('Merge code policy',612,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge code policy';
select is((select r.status from public.sessions s cross join lateral pg_temp.mr_request(s.id) r
  where s.title='Merge code policy'),'pending','a code policy merges on approval');

-- Settings: signed-in managers only, optimistic revision, missing row = on.
select is(internal.pipeline_merges_on_approval('60600000-0000-4000-8000-000000000001'),true,'a missing setting means on');
select throws_ok($$select public.save_pipeline_merge_on_approval(
  'b1b2c3d4-0001-4000-8000-000000000001','60600000-0000-4000-8000-000000000001',0,false)$$,'42501','Active workspace manager required.',
  'saving needs a signed-in user');
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = 'a1b2c3d4-0002-4000-8000-000000000002';
select throws_ok($$select public.save_pipeline_merge_on_approval(
  'b1b2c3d4-0001-4000-8000-000000000001','60600000-0000-4000-8000-000000000001',0,false)$$,'42501','Active workspace manager required.',
  'a member who is not a manager cannot save');
select throws_ok($$select public.claim_session_pr_merge_requests(5,null)$$,'42501',null,
  'members cannot claim merges');
select is((select count(*)::integer from public.session_pr_merge_requests r join public.sessions s on s.id=r.session_id
  where s.title='Merge code policy'),1,'members read merge requests through RLS');
select throws_ok($$select claim_token from public.session_pr_merge_requests limit 1$$,'42501',null,
  'members cannot read the claim token');
set local request.jwt.claim.sub = 'a1b2c3d4-0001-4000-8000-000000000001';
select throws_ok($$select public.save_pipeline_merge_on_approval(
  'b1b2c3d4-0001-4000-8000-000000000001','60600000-0000-4000-8000-000000000001',3,false)$$,'PT409',null,
  'a stale revision conflicts');
select is(public.save_pipeline_merge_on_approval('b1b2c3d4-0001-4000-8000-000000000001',
  '60600000-0000-4000-8000-000000000001',0,false),1::bigint,'an owner turns merging off');
select is((select (merge_on_approval,revision,updated_by)::text from public.pipeline_merge_on_approval_settings
  where pipeline_id='60600000-0000-4000-8000-000000000001'),
  (false,1,'a1b2c3d4-0001-4000-8000-000000000001')::text,'the setting records the signed-in actor');
reset role;
set local request.jwt.claim.role='service_role';
set local request.jwt.claim.sub = '';
select pg_temp.mr_final('Merge opted out',613,repeat('d',40));
select is(pg_temp.mr_approve(id),'approved','an opted-out pipeline still approves')
from public.sessions where title='Merge opted out';
select is((select count(*)::integer from public.session_pr_merge_requests r join public.sessions s on s.id=r.session_id
  where s.title='Merge opted out'),0,'an opted-out pipeline queues no merge');
select is((select pg_temp.mr_open_pr(id) and phase_status='approved' from public.sessions where title='Merge opted out'),true,
  'an opted-out pipeline skips a session that has an open PR and is approved');
select is((select pg_temp.mr_status(id) from public.sessions where title='Merge opted out'),
  jsonb_build_object('mergesOnFinalApproval',false,'request',null),'an opted-out pipeline shows no merge');

select is((public.save_delivery_policy('b1b2c3d4-0001-4000-8000-000000000001','60600000-0000-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',1,jsonb_build_object('version',1,'deliveryMode','analysis',
  'requiredChecks','[]'::jsonb,'minimumApprovals',0,'requireCodeOwnerReview',false,
  'requireResolvedThreads',false,'requiredEvidence','[]'::jsonb,'freshnessSeconds',3600,
  'requireArtifactApprovalForDelivery',false))).revision,2::bigint,'an analysis policy is saved');
update public.pipeline_merge_on_approval_settings set merge_on_approval=true
where pipeline_id='60600000-0000-4000-8000-000000000001';
select pg_temp.mr_final('Merge analysis',614,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge analysis';
select is((select count(*)::integer from public.session_pr_merge_requests r join public.sessions s on s.id=r.session_id
  where s.title='Merge analysis'),0,'an analysis policy queues no merge');
select is((select pg_temp.mr_open_pr(id) and phase_status='approved' from public.sessions where title='Merge analysis'),true,
  'an analysis policy skips a session that has an open PR and is approved');

-- ------------------------------------------------------------------ rename

select public.save_delivery_policy('b1b2c3d4-0001-4000-8000-000000000001','60600000-0000-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',2,(select requirements from public.delivery_policy_revisions
    where pipeline_id='60600000-0000-4000-8000-000000000001' and revision=1));
select pg_temp.mr_final('Merge renamed',615,repeat('d',40));
select pg_temp.mr_approve(id) from public.sessions where title='Merge renamed';
update public.github_repositories set full_name='renamed-org/new-name' where id='12b2c3d4-0001-4000-8000-000000000001';
select is((select pg_temp.mr_claim(id)#>>'{0,repositoryFullName}' from public.sessions where title='Merge renamed'),
  'renamed-org/new-name','a queued merge of a renamed repository is claimed with its current name');

select * from finish();
rollback;
