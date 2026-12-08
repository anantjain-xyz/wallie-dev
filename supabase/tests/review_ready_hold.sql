-- Review-ready hold: opt-in per pipeline, default off. A successful canonical PR
-- synchronization keeps an opted-in code session in progress with a recorded
-- hold until the evaluator settles it, a settle timeout expires, or any
-- fail-open path releases it. Promotion stays exactly-once under the session
-- lock, and cancel/archive clear the hold without resurrecting review.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for review-ready hold tests');
  end if;
end;
$$;

insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0)
from public.sessions where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

create function pg_temp.rr_failure_state(statement text)
returns text language plpgsql as $$
begin
  begin
    execute statement;
    raise exception 'Operation unexpectedly succeeded' using errcode='Z0001';
  exception when others then
    return case when sqlstate='Z0001' then '00000' else sqlstate end;
  end;
end;
$$;

create function pg_temp.rr_pipeline(pipeline_id uuid, label text)
returns uuid language plpgsql as $$
begin
  insert into public.pipelines(id,workspace_id,name)
    values(pipeline_id,'b1b2c3d4-0001-4000-8000-000000000001',label);
  insert into public.pipeline_stages(id,pipeline_id,workspace_id,position,slug,name) values
    (gen_random_uuid(),pipeline_id,'b1b2c3d4-0001-4000-8000-000000000001',1,'build','Build'),
    (gen_random_uuid(),pipeline_id,'b1b2c3d4-0001-4000-8000-000000000001',2,'land','Land');
  return pipeline_id;
end;
$$;

create function pg_temp.rr_code_policy(pipeline_id uuid)
returns bigint language sql as $$
  select (public.save_delivery_policy('b1b2c3d4-0001-4000-8000-000000000001',pipeline_id,
    'a1b2c3d4-0001-4000-8000-000000000001',0,jsonb_build_object('version',1,'deliveryMode','code',
    'requiredChecks',jsonb_build_array('CI'),'minimumApprovals',1,'requireCodeOwnerReview',false,
    'requireResolvedThreads',true,'requiredEvidence','[]'::jsonb,'freshnessSeconds',3600,
    'requireArtifactApprovalForDelivery',false))).revision;
$$;

create function pg_temp.rr_start(target_job uuid)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; started uuid;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  update public.agent_jobs
    set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
        status='running', attempt_count=1
    where id=target_job;
  started:=public.start_session_job_attempt(target_job,1,owner.current_stage_id,owner.current_artifact_version,
    'codex','gpt-5.5','project','wallie/rr-hold-'||target_job::text);
  select * into selected from public.session_job_git_inputs where job_id=target_job;
  perform public.pin_session_job_git_input(target_job,1,started,'12b2c3d4-0001-4000-8000-000000000001',
    coalesce(selected.base_branch,'main'),coalesce(selected.input_sha,repeat('a',40)));
  return started;
end;
$$;

-- Adoption runs as service_role so the runtime pending-review gate activates
-- exactly as it does through the Supabase API.
create function pg_temp.rr_publish(target_job uuid, target_run uuid, output_sha text)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; claim uuid; retained text; adopted boolean;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  select * into strict selected from public.session_job_git_inputs where job_id=target_job;
  if not public.prepare_session_source_and_checkpoint_publication(target_run,selected.repository_id,
    selected.base_branch,selected.input_sha,output_sha,'Review-ready checkpoint','PR body','',
    case when selected.input_sha<>output_sha then encode(extensions.digest(('rr-'||target_run::text)::bytea,'sha256'),'hex') else '' end,
    case when selected.input_sha<>output_sha then encode(('rr-'||target_run::text)::bytea,'base64') else '' end,
    owner.current_artifact_version,'Review artifact for '||target_run::text) then
    raise exception 'Checkpoint preparation failed';
  end if;
  claim:=public.claim_session_checkpoint_publication(target_run);
  select retained_ref into retained from public.session_checkpoint_publications where run_id=target_run;
  set local role service_role;
  adopted:=public.adopt_session_checkpoint_publication(target_run,claim,retained,
    case when retained is not null then output_sha end);
  reset role;
  if claim is null or not adopted then raise exception 'Checkpoint adoption failed'; end if;
  return target_run;
end;
$$;

create function pg_temp.rr_fixture(label text, pipeline_id uuid)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Hold review until the PR is review-ready','codex','gpt-5.5',null,null,
    '12b2c3d4-0001-4000-8000-000000000001',pipeline_id);
  started:=pg_temp.rr_start(fixture.job_id);
  perform pg_temp.rr_publish(fixture.job_id,started,repeat('b',40));
  return fixture.session_id;
end;
$$;

-- Synchronize the canonical PR through the real claim -> observe -> finish path
-- with a non-draft open PR whose head is the accepted checkpoint.
create function pg_temp.rr_sync(target_session uuid, pr_number integer)
returns boolean language plpgsql as $$
declare claim uuid; op public.session_pr_operations; epoch public.session_pr_epochs; receipt uuid; url text;
begin
  claim:=public.claim_session_pr_sync(target_session);
  if claim is null then raise exception 'Expected canonical PR claim for %', target_session; end if;
  select * into strict op from public.session_pr_operations where claim_id=claim;
  select * into strict epoch from public.session_pr_epochs where id=op.epoch_id;
  url:='https://github.com/'||epoch.repository_full_name||'/pull/'||pr_number;
  receipt:=public.begin_session_pr_sync_observation(op.id,op.claim_id,pr_number,url);
  return public.finish_session_pr_sync(op.id,op.claim_id,op.desired_sha,op.desired_fence_sha,pr_number,
    url,'open',false,op.desired_sha,clock_timestamp(),receipt);
end;
$$;

-- Complete one authoritative GitHub collection whose payload carries the
-- all-checks summary the evaluator consumes.
create function pg_temp.rr_refresh(target_session uuid, all_checks_outcome text)
returns uuid language plpgsql as $$
declare workspace uuid; claim jsonb; payload jsonb; observation uuid;
begin
  select workspace_id into strict workspace from public.sessions where id=target_session;
  if not public.enqueue_session_pr_refresh(workspace,target_session) then raise exception 'Refresh enqueue failed'; end if;
  claim:=public.claim_github_pr_refresh(workspace);
  if claim is null then raise exception 'Refresh claim unavailable'; end if;
  payload:=jsonb_build_object('version',1,'githubAccess','available','checks','passed','reviews','blocked',
    'threads','passed','mergeability','blocked','protection','verified',
    'blockers',jsonb_build_array(jsonb_build_object('code','github_approvals_required'),
      jsonb_build_object('code','github_merge_blocked')),
    'pr',jsonb_build_object('number',7101,'state','open','draft',false,'headSha',repeat('b',40),
      'baseSha',repeat('a',40),'updatedAt',now()),
    'allChecks',jsonb_build_object('version',1,'sha',repeat('b',40),'outcome',all_checks_outcome,'total',3,
      'pending','[]'::jsonb,'failed','[]'::jsonb,'truncated',false));
  if not public.finish_github_pr_refresh(target_session,(claim->>'claim_token')::uuid,repeat('b',40),repeat('a',40),payload) then
    raise exception 'GitHub refresh failed';
  end if;
  select last_observation_id into strict observation from public.session_pr_refresh_queue where session_id=target_session;
  return observation;
end;
$$;

create function pg_temp.rr_review_ready_messages(target_session uuid)
returns bigint language sql as $$
  select count(*) from public.session_conversation_messages m
  join public.sessions s on s.id=m.session_id
  where m.session_id=target_session and m.kind='review_ready' and m.artifact_id=s.current_artifact_id;
$$;

create function pg_temp.rr_settle(target_session uuid, decision text, blockers jsonb, observation uuid default null)
returns text language sql as $$
  select public.settle_session_review_hold(target_session,
    (select current_artifact_id from public.sessions where id=target_session),decision,blockers,observation);
$$;

-- Grants, RLS, and authorization ------------------------------------------------
select ok((select relrowsecurity from pg_class where oid='public.pipeline_review_ready_settings'::regclass),
  'pipeline review-ready settings enforce RLS');
select ok(has_table_privilege('authenticated','public.pipeline_review_ready_settings','SELECT')
  and not has_table_privilege('authenticated','public.pipeline_review_ready_settings','INSERT')
  and not has_table_privilege('authenticated','public.pipeline_review_ready_settings','UPDATE')
  and not has_table_privilege('anon','public.pipeline_review_ready_settings','SELECT'),
  'members only read review-ready settings; writes go through the service RPC');
select ok(not has_function_privilege(role_name, signature, 'EXECUTE'), role_name || ' cannot execute ' || signature)
from (values ('anon'), ('authenticated')) roles(role_name)
cross join (values
  ('public.settle_session_review_hold(uuid,uuid,text,jsonb,uuid)'),
  ('public.save_pipeline_review_ready_hold(uuid,uuid,uuid,bigint,boolean,integer)'),
  ('public.release_expired_pending_pr_reviews()')
) api(signature);
select ok(has_function_privilege('service_role','public.settle_session_review_hold(uuid,uuid,text,jsonb,uuid)','EXECUTE')
  and has_function_privilege('service_role','public.save_pipeline_review_ready_hold(uuid,uuid,uuid,bigint,boolean,integer)','EXECUTE'),
  'service role can settle holds and save the setting');
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','internal')
    and p.proname in ('settle_session_review_hold','save_pipeline_review_ready_hold','hold_session_pending_review',
      'promote_session_pending_review_now','session_review_hold_settle_seconds','track_session_review_hold')
    and not coalesce(p.proconfig @> array['search_path=""'],false)),
  'review-ready hold functions pin an empty search_path');

select is(pg_temp.rr_pipeline('5e5e0000-0000-4000-8000-000000000001','Review-ready hold on'),
  '5e5e0000-0000-4000-8000-000000000001'::uuid,'opted-in pipeline created');
select is(pg_temp.rr_pipeline('5e5e0000-0000-4000-8000-000000000002','Review-ready hold off'),
  '5e5e0000-0000-4000-8000-000000000002'::uuid,'default-off pipeline created');
select is(pg_temp.rr_pipeline('5e5e0000-0000-4000-8000-000000000003','Review-ready hold without policy'),
  '5e5e0000-0000-4000-8000-000000000003'::uuid,'policy-less pipeline created');
select is(pg_temp.rr_code_policy('5e5e0000-0000-4000-8000-000000000001'),1::bigint,'opted-in pipeline has a code policy');
select is(pg_temp.rr_code_policy('5e5e0000-0000-4000-8000-000000000002'),1::bigint,'default-off pipeline has a code policy');

select is(pg_temp.rr_failure_state($$select public.save_pipeline_review_ready_hold(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-000000000001',
  'a1b2c3d4-0002-4000-8000-000000000002',0,true,1800)$$),'42501','a non-manager member cannot enable the hold');
select is(pg_temp.rr_failure_state($$select public.save_pipeline_review_ready_hold(
  'b1b2c3d4-0001-4000-8000-000000000001','d1b2c3d4-0001-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',0,true,60)$$),'22023','a settle timeout below five minutes is rejected');
select is(pg_temp.rr_failure_state($$select public.save_pipeline_review_ready_hold(
  'b1b2c3d4-0001-4000-8000-000000000001','d1b2c3d4-0001-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',0,true,14401)$$),'22023','a settle timeout above four hours is rejected');
select is(pg_temp.rr_failure_state($$select public.save_pipeline_review_ready_hold(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',3,true,1800)$$),'PT409','a stale expected revision is a semantic conflict');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-000000000001','a1b2c3d4-0001-4000-8000-000000000001',0,true,1800),1::bigint,
  'a manager enables the hold for one pipeline');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-000000000002','a1b2c3d4-0001-4000-8000-000000000001',0,false,1800),1::bigint,
  'an explicitly disabled row stays off');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-000000000003','a1b2c3d4-0001-4000-8000-000000000001',0,true,1800),1::bigint,
  'a pipeline without a delivery policy can store the setting');

-- Default off --------------------------------------------------------------------
create temp table rr_off as select pg_temp.rr_fixture('Review-ready off',
  '5e5e0000-0000-4000-8000-000000000002') as session_id;
select ok((select pg_temp.rr_sync(session_id,7001) from rr_off),'off: canonical PR synchronizes');
select ok((
  select s.phase_status='awaiting_review' and sync.pending_review_artifact_id is null
    and sync.review_hold_started_at is null and pg_temp.rr_review_ready_messages(s.id)=1
  from rr_off f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'disabled setting: PR creation promotes immediately, exactly as before');

create temp table rr_no_policy as select pg_temp.rr_fixture('Review-ready without policy',
  '5e5e0000-0000-4000-8000-000000000003') as session_id;
select ok((select pg_temp.rr_sync(session_id,7002) from rr_no_policy),'no policy: canonical PR synchronizes');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_started_at is null
  from rr_no_policy f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'an opted-in pipeline without a code delivery policy is unaffected');

create temp table rr_default as select pg_temp.rr_fixture('Review-ready default pipeline', null) as session_id;
select ok((select pg_temp.rr_sync(session_id,7003) from rr_default),'default pipeline: canonical PR synchronizes');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_started_at is null
  from rr_default f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'a pipeline with no setting row keeps immediate promotion');

-- Hold starts on PR synchronization ------------------------------------------------
create temp table rr_ready as select pg_temp.rr_fixture('Review-ready reaches green',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((
  select s.phase_status='in_progress' and sync.status='pending' and sync.review_hold_started_at is null
  from rr_ready f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'before PR synchronization the base pending gate applies without a hold');
select ok((select pg_temp.rr_sync(session_id,7101) from rr_ready),'opted-in: canonical PR synchronizes');
select ok((
  select s.phase_status='in_progress' and sync.status='synced'
    and sync.pending_review_artifact_id=s.current_artifact_id
    and sync.review_hold_artifact_id=s.current_artifact_id
    and sync.review_hold_started_at is not null and sync.review_hold_released_at is null
    and sync.review_hold_outcome is null and sync.review_hold_blockers='[]'::jsonb
    and sync.review_hold_deadline_at-sync.review_hold_started_at=interval '30 minutes'
    and pg_temp.rr_review_ready_messages(s.id)=0
    and exists(select 1 from public.session_pull_requests pr where pr.session_id=s.id and pr.pull_request_number=7101)
  from rr_ready f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'opted-in: PR creation keeps the session in progress with a 30-minute hold and no review notice');

create temp table rr_ready_hold as select review_hold_started_at,review_hold_deadline_at
from public.session_pr_sync where session_id=(select session_id from rr_ready);
select is((select internal.promote_session_pending_review(session_id) from rr_ready),false,
  'a repeated successful synchronization keeps holding');
select ok((
  select sync.review_hold_started_at=h.review_hold_started_at and sync.review_hold_deadline_at=h.review_hold_deadline_at
  from public.session_pr_sync sync cross join rr_ready_hold h where sync.session_id=(select session_id from rr_ready)
),'re-synchronization keeps the original deadline');

-- The grace window of the base gate does not release an active hold.
update public.session_pr_sync set pending_review_since=clock_timestamp()-interval '20 minutes'
  where session_id=(select session_id from rr_ready);
select public.release_expired_pending_pr_reviews();
select is((select phase_status::text from public.sessions where id=(select session_id from rr_ready)),'in_progress',
  'the five-minute PR grace sweep leaves an unexpired hold in place');

-- Settle validation ------------------------------------------------------------------
select is(pg_temp.rr_failure_state($$select pg_temp.rr_settle((select session_id from rr_ready),'approve','[]'::jsonb)$$),
  '22023','an unknown decision is rejected');
select is(pg_temp.rr_failure_state($$select pg_temp.rr_settle((select session_id from rr_ready),'hold',
  '[{"code":"github_check_pending","class":"soon"}]'::jsonb)$$),'22023','an unknown blocker class is rejected');
select is(pg_temp.rr_failure_state($$select pg_temp.rr_settle((select session_id from rr_ready),'hold',
  '[{"code":"Bad Code","class":"wait"}]'::jsonb)$$),'22023','a free-text blocker code is rejected');
select is(pg_temp.rr_failure_state($$select pg_temp.rr_settle((select session_id from rr_ready),'hold',
  '[{"code":"github_check_pending","class":"wait","detail":"x"}]'::jsonb)$$),'22023','unknown blocker fields are rejected');
select is(pg_temp.rr_failure_state($$select pg_temp.rr_settle((select session_id from rr_ready),'hold','{}'::jsonb)$$),
  '22023','blockers must be an array');
select is(pg_temp.rr_failure_state($$select pg_temp.rr_settle((select session_id from rr_ready),'review_ready',
  '[{"code":"github_check_pending","class":"wait"}]'::jsonb)$$),'22023','a review-ready release cannot carry blockers');

-- Wait blockers keep the hold and become the visible reason.
select is(pg_temp.rr_settle((select session_id from rr_ready),'hold',
  '[{"code":"github_check_pending","requirement":"Database tests","class":"wait"}]'::jsonb),'held',
  'wait blockers keep the hold');
select ok((
  select s.phase_status='in_progress' and sync.review_hold_observed_at is not null
    and sync.review_hold_blockers='[{"code":"github_check_pending","requirement":"Database tests","class":"wait"}]'::jsonb
  from rr_ready f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'the hold records its classified reason');

-- Review-ready must be bound to the queue's latest completed observation.
select is(pg_temp.rr_settle((select session_id from rr_ready),'review_ready','[]'::jsonb,gen_random_uuid()),'stale',
  'a review-ready decision without the current observation is stale');
create temp table rr_ready_pending_observation as
  select pg_temp.rr_refresh((select session_id from rr_ready),'checking') as observation_id;
select is(pg_temp.rr_settle((select session_id from rr_ready),'review_ready','[]'::jsonb,
  (select observation_id from rr_ready_pending_observation)),'stale',
  'the storage guard refuses review-ready while the observed checks are not all green');
create temp table rr_ready_green_observation as
  select pg_temp.rr_refresh((select session_id from rr_ready),'passed') as observation_id;
select is(pg_temp.rr_settle((select session_id from rr_ready),'review_ready','[]'::jsonb,
  (select observation_id from rr_ready_pending_observation)),'stale',
  'an evaluation of a superseded observation is stale after a newer refresh');
select is(pg_temp.rr_settle((select session_id from rr_ready),'review_ready','[]'::jsonb,
  (select observation_id from rr_ready_green_observation)),'released',
  'a review-ready decision bound to the latest green observation releases the hold');
select ok((
  select s.phase_status='awaiting_review' and sync.pending_review_artifact_id is null
    and sync.review_hold_outcome='review_ready' and sync.review_hold_released_at is not null
    and sync.review_hold_blockers='[]'::jsonb and sync.review_hold_artifact_id=s.current_artifact_id
    and pg_temp.rr_review_ready_messages(s.id)=1
  from rr_ready f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'review-ready promotes once with the normal review notice and keeps the release record');

-- Exactly once: every other release path is now a no-op.
select is(pg_temp.rr_settle((select session_id from rr_ready),'review_ready','[]'::jsonb,
  (select observation_id from rr_ready_green_observation)),'not_held','a repeated release reports not_held');
select is(pg_temp.rr_settle((select session_id from rr_ready),'fail_open','[]'::jsonb),'not_held',
  'a concurrent fail-open after release is a no-op');
select is((select internal.promote_session_pending_review(session_id) from rr_ready),false,
  'a late PR receipt cannot promote again');
select public.release_expired_pending_pr_reviews();
select is((select pg_temp.rr_review_ready_messages(session_id) from rr_ready),1::bigint,
  'no release path double-notifies');

-- Not waiting: only non-wait blockers remain ------------------------------------------
create temp table rr_red as select pg_temp.rr_fixture('Review-ready red CI',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7102) from rr_red),'red: canonical PR synchronizes');
select is(pg_temp.rr_settle((select session_id from rr_red),'not_waiting',
  '[{"code":"github_check_failed","requirement":"Database tests","class":"repairable"},{"code":"github_pr_draft","class":"human_only"}]'::jsonb),
  'released','non-wait blockers release the hold');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='not_waiting'
    and jsonb_array_length(sync.review_hold_blockers)=2 and pg_temp.rr_review_ready_messages(s.id)=1
  from rr_red f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'the reviewer sees why the released PR is not green');

-- Fail open: evaluator error / missing policy / lost access -------------------------
create temp table rr_error as select pg_temp.rr_fixture('Review-ready evaluator error',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7103) from rr_error),'error: canonical PR synchronizes');
select is(pg_temp.rr_settle((select session_id from rr_error),'fail_open',
  '[{"code":"review_ready_evaluation_failed","class":"human_only"}]'::jsonb),'released',
  'an evaluator failure releases the hold');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='fail_open'
  from rr_error f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'fail-open releases are recorded');

-- Settle timeout ------------------------------------------------------------------------
create temp table rr_timeout as select pg_temp.rr_fixture('Review-ready timeout',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7104) from rr_timeout),'timeout: canonical PR synchronizes');
update public.session_pr_sync set review_hold_deadline_at=clock_timestamp()-interval '1 second'
  where session_id=(select session_id from rr_timeout);
select ok(public.release_expired_pending_pr_reviews()>=1,'the sweep releases an expired hold');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='timed_out' and pg_temp.rr_review_ready_messages(s.id)=1
  from rr_timeout f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'an expired hold is promoted and recorded as timed out');

create temp table rr_timeout_settle as select pg_temp.rr_fixture('Review-ready timeout during settle',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7105) from rr_timeout_settle),'late settle: canonical PR synchronizes');
update public.session_pr_sync set review_hold_deadline_at=clock_timestamp()-interval '1 second'
  where session_id=(select session_id from rr_timeout_settle);
select is(pg_temp.rr_settle((select session_id from rr_timeout_settle),'hold',
  '[{"code":"github_check_pending","class":"wait"}]'::jsonb),'released','a wait decision past the deadline releases');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='timed_out'
    and sync.review_hold_blockers='[{"code":"github_check_pending","class":"wait"}]'::jsonb
  from rr_timeout_settle f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'the timed-out release keeps the last wait reason');

-- Opting out releases active holds ------------------------------------------------------
create temp table rr_opt_out as select pg_temp.rr_fixture('Review-ready opt-out',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7106) from rr_opt_out),'opt-out: canonical PR synchronizes');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-000000000001','a1b2c3d4-0001-4000-8000-000000000001',1,false,1800),2::bigint,
  'a manager disables the hold');
select ok(public.release_expired_pending_pr_reviews()>=1,'the sweep releases holds after opt-out');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='fail_open'
  from rr_opt_out f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'opting out fails open to the human');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-000000000001','a1b2c3d4-0001-4000-8000-000000000001',2,true,600),3::bigint,
  'a manager re-enables the hold with a ten-minute window');

create temp table rr_short as select pg_temp.rr_fixture('Review-ready short window',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7107) from rr_short),'short: canonical PR synchronizes');
select is((select review_hold_deadline_at-review_hold_started_at from public.session_pr_sync
  where session_id=(select session_id from rr_short)),interval '10 minutes','the configured settle window applies');

-- Continuity pause releases every gate -----------------------------------------------
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  perform public.set_git_continuity_release(false, current_state.revision, 'Pause continuity to verify hold release');
end;
$$;
select ok(public.release_expired_pending_pr_reviews()>=1,'a continuity pause releases active holds');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='fail_open'
  from rr_short f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'continuity pause fails open');
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  perform public.set_git_continuity_release(true, current_state.revision, 'Re-enable continuity for remaining tests');
end;
$$;

-- Terminal or conflicting PR state fails open ------------------------------------------
create temp table rr_closed as select pg_temp.rr_fixture('Review-ready closed PR',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7108) from rr_closed),'closed: canonical PR synchronizes');
do $$
declare epoch public.session_pr_epochs; observation uuid;
begin
  select e.* into strict epoch from public.session_pr_sync sync join public.session_pr_epochs e on e.id=sync.current_epoch_id
    where sync.session_id=(select session_id from rr_closed);
  observation:=public.begin_session_pr_observation(epoch.workspace_id,epoch.repository_id,epoch.branch_name,epoch.pr_number);
  if observation is null then raise exception 'PR observation unavailable'; end if;
  if not public.finish_session_pr_observation(observation,epoch.pr_url,'closed',false,null,clock_timestamp()) then
    raise exception 'PR observation was not accepted';
  end if;
end;
$$;
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='fail_open' and pg_temp.rr_review_ready_messages(s.id)=1
  from rr_closed f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'a closed PR releases the hold immediately');

create temp table rr_conflict as select pg_temp.rr_fixture('Review-ready sync conflict',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7109) from rr_conflict),'conflict: canonical PR synchronizes');
update public.session_pr_sync set status='conflict' where session_id=(select session_id from rr_conflict);
select is((select internal.promote_session_pending_review(session_id) from rr_conflict),true,
  'a non-synchronized state promotes instead of holding');
select is((select review_hold_outcome from public.session_pr_sync where session_id=(select session_id from rr_conflict)),
  'fail_open','PR synchronization failures fail open');

-- Cancel and archive clear the hold and cannot be resurrected --------------------------
create temp table rr_cancel as select pg_temp.rr_fixture('Review-ready canceled',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7110) from rr_cancel),'cancel: canonical PR synchronizes');
create temp table rr_cancel_artifact as select current_artifact_id from public.sessions
  where id=(select session_id from rr_cancel);
do $$
declare sid uuid;
begin
  select session_id into strict sid from rr_cancel;
  set local role service_role;
  perform public.cancel_session_job_attempts(sid,'b1b2c3d4-0001-4000-8000-000000000001','User stopped session',null,true);
  reset role;
end;
$$;
select ok((
  select s.phase_status='rejected' and sync.pending_review_artifact_id is null
    and sync.review_hold_outcome='canceled' and pg_temp.rr_review_ready_messages(s.id)=0
  from rr_cancel f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'cancel clears the hold');
select is(public.settle_session_review_hold((select session_id from rr_cancel),
  (select current_artifact_id from rr_cancel_artifact),'not_waiting','[]'::jsonb,null),'not_held',
  'a late evaluator release cannot resurrect a canceled session');
select public.release_expired_pending_pr_reviews();
select is((select phase_status::text from public.sessions where id=(select session_id from rr_cancel)),'rejected',
  'no sweep resurrects a canceled session');

create temp table rr_archive as select pg_temp.rr_fixture('Review-ready archived',
  '5e5e0000-0000-4000-8000-000000000001') as session_id;
select ok((select pg_temp.rr_sync(session_id,7111) from rr_archive),'archive: canonical PR synchronizes');
do $$
declare sid uuid;
begin
  select session_id into strict sid from rr_archive;
  set local role service_role;
  perform public.archive_session_job_attempts(sid,'b1b2c3d4-0001-4000-8000-000000000001','User archived session',false);
  reset role;
end;
$$;
select ok((
  select s.archived_at is not null and sync.pending_review_artifact_id is null
    and sync.review_hold_outcome='canceled' and pg_temp.rr_review_ready_messages(s.id)=0
  from rr_archive f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'archive clears the hold');

-- A newer gate starts without the previous release record ---------------------------
create temp table rr_next as
  select r.job_id from public.sessions s
  cross join lateral public.reject_session_stage(
    s.id, s.workspace_id, s.current_artifact_version, 'Fix the failing database tests',
    'codex', 'gpt-5.5', s.current_stage_id, s.current_artifact_id, 'project',
    'c1b2c3d4-0001-4000-8000-000000000001'
  ) r
  where s.id = (select session_id from rr_red);
do $$
declare next_job uuid; started uuid;
begin
  select job_id into strict next_job from rr_next;
  started := pg_temp.rr_start(next_job);
  perform pg_temp.rr_publish(next_job, started, repeat('c',40));
end;
$$;
select ok((
  select s.phase_status='in_progress' and sync.pending_review_artifact_id=s.current_artifact_id
    and sync.review_hold_started_at is null and sync.review_hold_outcome is null
    and sync.review_hold_blockers='[]'::jsonb
  from rr_red f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'a newer accepted checkpoint resets the previous hold record');

select is(pg_temp.rr_failure_state($$update public.session_pr_sync set review_hold_artifact_id=gen_random_uuid(),
  review_hold_started_at=clock_timestamp(),review_hold_deadline_at=clock_timestamp()+interval '1 hour'
  where session_id=(select session_id from rr_red)$$),'23514','an active hold must belong to the pending artifact');

select * from finish();
rollback;
