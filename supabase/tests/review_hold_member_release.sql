-- "Open for review now": a person allowed to approve the held stage can end an
-- active review-ready hold early. The release is recorded with the member and
-- a distinct outcome, serializes on the session lock, and refuses everyone the
-- approval rule refuses.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for member release tests');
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
  perform public.save_delivery_policy('b1b2c3d4-0001-4000-8000-000000000001',pipeline_id,
    'a1b2c3d4-0001-4000-8000-000000000001',0,jsonb_build_object('version',1,'deliveryMode','code',
    'requiredChecks',jsonb_build_array('CI'),'minimumApprovals',1,'requireCodeOwnerReview',false,
    'requireResolvedThreads',true,'requiredEvidence','[]'::jsonb,'freshnessSeconds',3600,
    'requireArtifactApprovalForDelivery',false));
  return pipeline_id;
end;
$$;

create function pg_temp.rr_start(target_job uuid)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; started uuid;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  update public.agent_jobs
    set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
        status='running', attempt_count=attempt_count+1
    where id=target_job;
  started:=public.start_session_job_attempt(target_job,(select attempt_count from public.agent_jobs where id=target_job),
    owner.current_stage_id,owner.current_artifact_version,'codex','gpt-5.5','project','wallie/cr-'||target_job::text);
  if started is null then raise exception 'Attempt start refused for %', target_job; end if;
  select * into selected from public.session_job_git_inputs where job_id=target_job;
  perform public.pin_session_job_git_input(target_job,(select attempt_count from public.agent_jobs where id=target_job),
    started,'12b2c3d4-0001-4000-8000-000000000001',
    coalesce(selected.base_branch,'main'),coalesce(selected.input_sha,repeat('a',40)));
  return started;
end;
$$;

create function pg_temp.rr_publish(target_job uuid, target_run uuid, output_sha text)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; claim uuid; retained text; adopted boolean;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  select * into strict selected from public.session_job_git_inputs where job_id=target_job;
  if not public.prepare_run_source_and_checkpoint_publication(target_run,selected.repository_id,
    selected.base_branch,selected.input_sha,output_sha,'',
    case when selected.input_sha<>output_sha then encode(extensions.digest(('cr-'||target_run::text)::bytea,'sha256'),'hex') else '' end,
    case when selected.input_sha<>output_sha then encode(('cr-'||target_run::text)::bytea,'base64') else '' end,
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

create function pg_temp.rr_fixture(label text, pipeline_id uuid, head text)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Open a held review early','codex','gpt-5.5',null,null,
    '12b2c3d4-0001-4000-8000-000000000001',pipeline_id);
  started:=pg_temp.rr_start(fixture.job_id);
  perform pg_temp.rr_publish(fixture.job_id,started,head);
  return fixture.session_id;
end;
$$;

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


create function pg_temp.rr_release(target_session uuid, member uuid)
returns text language sql as $$
  select public.release_session_review_hold(target_session,'b1b2c3d4-0001-4000-8000-000000000001',
    (select current_artifact_id from public.sessions where id=target_session),member);
$$;

-- Grants -------------------------------------------------------------------------------
select ok(not has_function_privilege('anon','public.release_session_review_hold(uuid,uuid,uuid,uuid)','EXECUTE')
  and not has_function_privilege('authenticated','public.release_session_review_hold(uuid,uuid,uuid,uuid)','EXECUTE')
  and has_function_privilege('service_role','public.release_session_review_hold(uuid,uuid,uuid,uuid)','EXECUTE'),
  'only the service role releases holds');
select ok((select relrowsecurity from pg_class where oid='public.session_review_hold_releases'::regclass)
  and has_table_privilege('authenticated','public.session_review_hold_releases','SELECT')
  and not has_table_privilege('authenticated','public.session_review_hold_releases','INSERT')
  and not has_table_privilege('service_role','public.session_review_hold_releases','INSERT'),
  'members read releases; only the definer RPC writes them');
select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.release_session_review_hold(uuid,uuid,uuid,uuid)'::regprocedure),
  'the release RPC is a definer with an empty search path');

select pg_temp.rr_pipeline('5e5e0000-0000-4000-8000-0000000000b1','Member release');
-- Owners and admins approve when no list is set and anyone-can-approve is off.
update public.pipeline_stages set anyone_can_approve=false
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000b1';
select public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000b1','a1b2c3d4-0001-4000-8000-000000000001',0,true,1800);

create temp table rr_main as select pg_temp.rr_fixture('Open held review',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('b',40)) as session_id;
select ok((select pg_temp.rr_sync(session_id,7301) from rr_main),'canonical PR synchronizes');
select ok((select sync.review_hold_started_at is not null and sync.review_hold_released_at is null
  from rr_main f join public.session_pr_sync sync on sync.session_id=f.session_id),'the review gate is held');

-- Authorization: no approver list means owners and admins only.
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0002-4000-8000-000000000002'),'forbidden',
  'a plain member cannot open the review when only owners and admins approve');
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0003-4000-8000-000000000003'),'forbidden',
  'an agent member can never open the review');
select is(pg_temp.rr_release((select session_id from rr_main),gen_random_uuid()),'forbidden',
  'an unknown member cannot open the review');
select is(public.release_session_review_hold((select session_id from rr_main),gen_random_uuid(),
  (select current_artifact_id from public.sessions where id=(select session_id from rr_main)),
  'c1b2c3d4-0001-4000-8000-000000000001'),'not_held','another workspace cannot reach the session');
select is(public.release_session_review_hold((select session_id from rr_main),'b1b2c3d4-0001-4000-8000-000000000001',
  gen_random_uuid(),'c1b2c3d4-0001-4000-8000-000000000001'),'not_held','another artifact is not held');
select ok((select sync.review_hold_released_at is null and s.phase_status='in_progress'
  and not exists(select 1 from public.session_review_hold_releases r where r.session_id=s.id)
  from rr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'refusals leave the hold untouched');
select is(pg_temp.rr_failure_state($$select public.release_session_review_hold(null,null,null,null)$$),'22023',
  'missing identities are rejected');

-- The owner may approve, so the owner may open the review now.
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0001-4000-8000-000000000001'),'released',
  'the owner opens the held review');
select ok((select s.phase_status='awaiting_review' and sync.review_hold_outcome='released_by_member'
    and sync.review_hold_released_at is not null and sync.pending_review_artifact_id is null
  from rr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'the hold closes with a distinct outcome and the gate is promoted');
select ok((select r.member_id='c1b2c3d4-0001-4000-8000-000000000001' and r.artifact_id=s.current_artifact_id
    and r.hold_started_at=sync.review_hold_started_at
  from rr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
  join public.session_review_hold_releases r on r.session_id=s.id),'the release records who opened the review');
select is((select count(*) from public.session_conversation_messages m join public.sessions s on s.id=m.session_id
  where m.session_id=(select session_id from rr_main) and m.kind='review_ready' and m.artifact_id=s.current_artifact_id),
  1::bigint,'the review-ready message is appended once');
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0001-4000-8000-000000000001'),'not_held',
  'a second release is a no-op');
select is(public.settle_session_review_hold((select session_id from rr_main),
  (select current_artifact_id from public.sessions where id=(select session_id from rr_main)),'review_ready','[]'::jsonb,null),
  'not_held','a late reconciler settle finds no hold');
select is(pg_temp.rr_failure_state($$update public.session_review_hold_releases set member_id=member_id$$),'23514',
  'releases are immutable');

-- An explicit approver list is the rule: listed members may, owners not listed may not.
update public.pipeline_stages set approver_member_ids=array['c1b2c3d4-0002-4000-8000-000000000002'::uuid]
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000b1';
create temp table rr_listed as select pg_temp.rr_fixture('Open held review by approver',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('c',40)) as session_id;
select ok((select pg_temp.rr_sync(session_id,7302) from rr_listed),'listed: canonical PR synchronizes');
select is(pg_temp.rr_release((select session_id from rr_listed),'c1b2c3d4-0001-4000-8000-000000000001'),'forbidden',
  'an owner outside the approver list cannot open the review');
select is(pg_temp.rr_release((select session_id from rr_listed),'c1b2c3d4-0002-4000-8000-000000000002'),'released',
  'a listed approver opens the review');

-- Anyone-can-approve stages let any active human member open the review.
update public.pipeline_stages set approver_member_ids='{}', anyone_can_approve=true
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000b1';
create temp table rr_anyone as select pg_temp.rr_fixture('Open held review by anyone',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('d',40)) as session_id;
select ok((select pg_temp.rr_sync(session_id,7303) from rr_anyone),'anyone: canonical PR synchronizes');
update public.workspace_members set is_active=false where id='c1b2c3d4-0002-4000-8000-000000000002';
select is(pg_temp.rr_release((select session_id from rr_anyone),'c1b2c3d4-0002-4000-8000-000000000002'),'forbidden',
  'an inactive member cannot open the review');
update public.workspace_members set is_active=true where id='c1b2c3d4-0002-4000-8000-000000000002';
select is(pg_temp.rr_release((select session_id from rr_anyone),'c1b2c3d4-0002-4000-8000-000000000002'),'released',
  'any active human member opens the review when anyone can approve');

-- The release record is session scoped: a member reads it only with access to
-- the session's factory, not through workspace membership alone.
create function pg_temp.rr_member_rows(target regclass, target_session uuid, member uuid)
returns bigint language plpgsql as $$
declare visible bigint;
begin
  perform set_config('request.jwt.claim.sub',
    (select user_id::text from public.workspace_members where id=member),true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  execute format('select count(id) from %s where session_id=$1',target) into visible using target_session;
  reset role;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claim.role','service_role',true);
  return visible;
end;
$$;
select is(pg_temp.rr_member_rows('public.session_review_hold_releases',(select session_id from rr_anyone),
  'c1b2c3d4-0002-4000-8000-000000000002'),1::bigint,'a member with access to the session''s factory reads its release');

-- Approval also requires a live grant on the session's factory; so does release.
create temp table rr_unscoped as select pg_temp.rr_fixture('Open held review without factory access',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('f',40)) as session_id;
select ok((select pg_temp.rr_sync(session_id,7305) from rr_unscoped),'unscoped: canonical PR synchronizes');
update public.factory_members set revoked_at=now()
  where member_id='c1b2c3d4-0002-4000-8000-000000000002'
    and factory_id=(select factory_id from public.sessions where id=(select session_id from rr_unscoped));
select is(pg_temp.rr_release((select session_id from rr_unscoped),'c1b2c3d4-0002-4000-8000-000000000002'),'forbidden',
  'a member without access to the session''s factory cannot open the review');
select ok((select sync.review_hold_released_at is null and not exists(select 1 from public.session_review_hold_releases r
    where r.session_id=sync.session_id)
  from public.session_pr_sync sync where sync.session_id=(select session_id from rr_unscoped)),
  'a refused release leaves the hold in place and records nothing');
select is(pg_temp.rr_member_rows('public.session_review_hold_releases',(select session_id from rr_anyone),
  'c1b2c3d4-0002-4000-8000-000000000002'),0::bigint,'a member without access to the session''s factory reads no release');
select is(pg_temp.rr_member_rows('public.session_review_hold_releases',(select session_id from rr_anyone),
  'c1b2c3d4-0001-4000-8000-000000000001'),1::bigint,'the workspace owner still reads the release');

-- A canceled session's hold cannot be released.
create temp table rr_canceled as select pg_temp.rr_fixture('Canceled held review',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('e',40)) as session_id;
select ok((select pg_temp.rr_sync(session_id,7304) from rr_canceled),'canceled: canonical PR synchronizes');
update public.sessions set archived_at=now() where id=(select session_id from rr_canceled);
select is(pg_temp.rr_release((select session_id from rr_canceled),'c1b2c3d4-0001-4000-8000-000000000001'),'not_held',
  'an archived session has no hold to release');

-- A release outlives the account of the member who made it.
create temp table rr_audit as select to_jsonb(release) - 'member_id' as body from public.session_review_hold_releases release
  where release.member_id='c1b2c3d4-0002-4000-8000-000000000002';
select isnt_empty('select * from rr_audit','the approver has released a hold');
select lives_ok($$delete from auth.users where id=(select user_id from public.workspace_members
  where id='c1b2c3d4-0002-4000-8000-000000000002')$$,'an account that released a hold can be deleted');
select set_eq($$select to_jsonb(release) - 'member_id' from public.session_review_hold_releases release where release.member_id is null$$,
  'select body from rr_audit','its releases stay, without the member');
select is(pg_temp.rr_failure_state($$update public.session_review_hold_releases set member_id=null where member_id is not null$$),'23514',
  'a release of a present member keeps that member');

select * from finish();
rollback;
