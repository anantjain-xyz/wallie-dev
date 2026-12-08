-- Automatic CI repair during a review-ready hold. Opt-in per pipeline and only
-- meaningful with the hold. A held head whose checks all finished with a
-- failure starts one same-stage repair run atomically: fenced per head SHA,
-- reserved from the execution budget, attributed to Wallie, and never a human
-- rejection. Every refusal and race either leaves the hold untouched or fails
-- open to human review.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for automatic CI repair tests');
  end if;
end;
$$;

insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0)
from public.sessions where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

create function pg_temp.cr_failure_state(statement text)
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

create function pg_temp.cr_pipeline(pipeline_id uuid, label text)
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

create function pg_temp.cr_start(target_job uuid)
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

create function pg_temp.cr_publish(target_job uuid, target_run uuid, output_sha text)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; claim uuid; retained text; adopted boolean;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  select * into strict selected from public.session_job_git_inputs where job_id=target_job;
  if not public.prepare_session_source_and_checkpoint_publication(target_run,selected.repository_id,
    selected.base_branch,selected.input_sha,output_sha,'Automatic repair checkpoint','PR body','',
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

create function pg_temp.cr_fixture(label text, pipeline_id uuid, head text)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Repair failing CI automatically','codex','gpt-5.5',null,null,
    '12b2c3d4-0001-4000-8000-000000000001',pipeline_id);
  started:=pg_temp.cr_start(fixture.job_id);
  perform pg_temp.cr_publish(fixture.job_id,started,head);
  return fixture.session_id;
end;
$$;

create function pg_temp.cr_sync(target_session uuid, pr_number integer)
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

-- One authoritative GitHub collection of `head` with the given failed and
-- pending check names. Other sessions' due refreshes are parked as failed so
-- the claim reaches the target.
create function pg_temp.cr_refresh(target_session uuid, head text, failed text[], pending text[] default '{}')
returns uuid language plpgsql as $$
declare workspace uuid; claim jsonb; payload jsonb; observation uuid; attempts integer := 0;
  failed_items jsonb; pending_items jsonb;
begin
  select workspace_id into strict workspace from public.sessions where id=target_session;
  if not public.enqueue_session_pr_refresh(workspace,target_session) then raise exception 'Refresh enqueue failed'; end if;
  loop
    attempts := attempts + 1;
    if attempts > 50 then raise exception 'Refresh claim for % unavailable', target_session; end if;
    claim:=public.claim_github_pr_refresh(workspace);
    if claim is null then raise exception 'Refresh claim unavailable'; end if;
    exit when (claim->>'session_id')::uuid = target_session;
    perform public.finish_github_pr_refresh((claim->>'session_id')::uuid,(claim->>'claim_token')::uuid,
      null,null,null,'github_refresh_failed');
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('kind','check_run','name',name,'conclusion','failure')),'[]'::jsonb)
    into failed_items from unnest(failed) name;
  select coalesce(jsonb_agg(jsonb_build_object('kind','check_run','name',name)),'[]'::jsonb)
    into pending_items from unnest(pending) name;
  payload:=jsonb_build_object('version',1,'githubAccess','available','checks','blocked','reviews','blocked',
    'threads','passed','mergeability','blocked','protection','verified',
    'blockers',jsonb_build_array(jsonb_build_object('code','github_approvals_required')),
    'pr',jsonb_build_object('number',1,'state','open','draft',false,'headSha',head,
      'baseSha',repeat('a',40),'updatedAt',now()),
    'allChecks',jsonb_build_object('version',1,'sha',head,
      'outcome',case when cardinality(failed)>0 then 'blocked' when cardinality(pending)>0 then 'checking' else 'passed' end,
      'total',cardinality(failed)+cardinality(pending),'pending',pending_items,'failed',failed_items,'truncated',false));
  if not public.finish_github_pr_refresh(target_session,(claim->>'claim_token')::uuid,head,repeat('a',40),payload) then
    raise exception 'GitHub refresh failed';
  end if;
  select last_observation_id into strict observation from public.session_pr_refresh_queue where session_id=target_session;
  return observation;
end;
$$;

create function pg_temp.cr_messages(target_session uuid)
returns bigint language sql as $$
  select count(*) from public.session_conversation_messages m
  join public.sessions s on s.id=m.session_id
  where m.session_id=target_session and m.kind='review_ready' and m.artifact_id=s.current_artifact_id;
$$;

create function pg_temp.cr_repair(target_session uuid, head text, observation uuid)
returns jsonb language sql as $$
  select public.start_session_review_repair(target_session,
    (select current_artifact_id from public.sessions where id=target_session),'ci_failure',head,observation,
    '[{"code":"github_check_failed","requirement":"Unit tests","class":"repairable"}]'::jsonb,
    '[{"kind":"check_run","name":"Unit tests","conclusion":"failure"}]'::jsonb,
    jsonb_build_object('version',1,'reason','ci_failure','headSha',head,'checks','[]'::jsonb),
    'Check "Unit tests" failed on commit '||head||E'.\nexpected 2, received 3','codex','gpt-5.5','project');
$$;

create function pg_temp.cr_enable(pipeline_id uuid, auto boolean)
returns bigint language sql as $$
  select public.save_pipeline_review_ready_settings('b1b2c3d4-0001-4000-8000-000000000001',pipeline_id,
    'a1b2c3d4-0001-4000-8000-000000000001',
    coalesce((select revision from public.pipeline_review_ready_settings where pipeline_id=$1),0),true,1800,auto);
$$;

-- Grants, RLS, and authorization ------------------------------------------------
select ok((select relrowsecurity from pg_class where oid='public.session_review_repairs'::regclass),
  'automatic repair records enforce RLS');
select ok(has_column_privilege('authenticated','public.session_review_repairs','failed_checks','SELECT')
  and has_column_privilege('authenticated','public.session_review_repairs','outcome','SELECT')
  and has_table_privilege('service_role','public.session_review_repairs','SELECT')
  and not has_table_privilege('authenticated','public.session_review_repairs','INSERT')
  and not has_table_privilege('service_role','public.session_review_repairs','INSERT')
  and not has_table_privilege('service_role','public.session_review_repairs','UPDATE')
  and not has_table_privilege('anon','public.session_review_repairs','SELECT'),
  'members read automatic repairs; only the definer RPCs write them');
select ok(not has_column_privilege('authenticated','public.session_review_repairs','evidence','SELECT')
  and not has_column_privilege('authenticated','public.session_review_repairs','rendered_feedback_text','SELECT')
  and not has_table_privilege('authenticated','public.session_review_repairs','SELECT'),
  'members never read the untrusted evidence or the rendered repair prompt text');
select ok(not has_function_privilege(role_name, signature, 'EXECUTE'), role_name || ' cannot execute ' || signature)
from (values ('anon'), ('authenticated')) roles(role_name)
cross join (values
  ('public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,jsonb)'),
  ('public.settle_session_review_repairs(integer)'),
  ('public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean)')
) api(signature);
select ok(has_function_privilege('service_role',
  'public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,jsonb)','EXECUTE')
  and has_function_privilege('service_role','public.settle_session_review_repairs(integer)','EXECUTE')
  and has_function_privilege('service_role',
    'public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean)','EXECUTE'),
  'the service role starts and settles repairs and saves the setting');
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','internal')
    and p.proname in ('start_session_review_repair','settle_session_review_repairs','save_pipeline_review_ready_settings',
      'guard_session_review_repair','assert_review_hold_blockers','release_review_hold_without_repair',
      'session_review_repair_limit')
    and not coalesce(p.proconfig @> array['search_path=""'],false)),
  'automatic repair functions pin an empty search_path');

-- Setting ---------------------------------------------------------------------------
select is(pg_temp.cr_pipeline('5e5e0000-0000-4000-8000-0000000000a1','Automatic repair on'),
  '5e5e0000-0000-4000-8000-0000000000a1'::uuid,'repairing pipeline created');
select is(pg_temp.cr_pipeline('5e5e0000-0000-4000-8000-0000000000a2','Hold without repair'),
  '5e5e0000-0000-4000-8000-0000000000a2'::uuid,'hold-only pipeline created');
select is(pg_temp.cr_failure_state($$select public.save_pipeline_review_ready_settings(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-0000000000a1',
  'a1b2c3d4-0001-4000-8000-000000000001',0,false,1800,true)$$),'22023',
  'automatic repair cannot be enabled without the hold');
select is(pg_temp.cr_failure_state($$select public.save_pipeline_review_ready_settings(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-0000000000a1',
  'a1b2c3d4-0002-4000-8000-000000000002',0,true,1800,true)$$),'42501','a non-manager cannot enable automatic repair');
select is(pg_temp.cr_failure_state($$select public.save_pipeline_review_ready_settings(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-0000000000a1',
  'a1b2c3d4-0001-4000-8000-000000000001',4,true,1800,true)$$),'PT409','a stale revision conflicts');
select is(pg_temp.cr_enable('5e5e0000-0000-4000-8000-0000000000a1',true),1::bigint,
  'a manager enables the hold with automatic repair');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000a1','a1b2c3d4-0001-4000-8000-000000000001',1,true,1200),2::bigint,
  'the original hold save still works');
select ok((select auto_repair_ci and settle_timeout_seconds=1200 from public.pipeline_review_ready_settings
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000a1'),
  'the original hold save keeps automatic repair while the hold stays on');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000a1','a1b2c3d4-0001-4000-8000-000000000001',2,false,1800),3::bigint,
  'turning the hold off through the original save');
select ok((select not auto_repair_ci and not hold_until_review_ready from public.pipeline_review_ready_settings
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000a1'),'turning the hold off turns automatic repair off');
select is(pg_temp.cr_enable('5e5e0000-0000-4000-8000-0000000000a1',true),4::bigint,'automatic repair re-enabled');
select is(pg_temp.cr_enable('5e5e0000-0000-4000-8000-0000000000a2',false),1::bigint,'hold-only pipeline saved');
select is(pg_temp.cr_failure_state($$update public.pipeline_review_ready_settings set hold_until_review_ready=false
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000a1'$$),'23514','the table forbids repair without the hold');

-- Setting off: the hold behaves exactly as before ------------------------------------
create temp table cr_off as select pg_temp.cr_fixture('Hold without repair',
  '5e5e0000-0000-4000-8000-0000000000a2',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7201) from cr_off),'off: canonical PR synchronizes');
create temp table cr_off_observation as
  select pg_temp.cr_refresh((select session_id from cr_off),repeat('b',40),array['Unit tests']) as observation_id;
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_off_observation))->>'outcome'
  from cr_off),'disabled','with the flag off no repair starts');
select ok((
  select s.phase_status='in_progress' and sync.review_hold_released_at is null and sync.pending_review_artifact_id=s.current_artifact_id
    and not exists(select 1 from public.session_review_repairs r where r.session_id=s.id)
    and not exists(select 1 from public.agent_jobs j where j.session_id=s.id and j.status='queued')
  from cr_off f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'the refused repair leaves the hold, the gate, and the queue untouched');
select is(public.settle_session_review_hold((select session_id from cr_off),
  (select current_artifact_id from public.sessions where id=(select session_id from cr_off)),'not_waiting',
  '[{"code":"github_check_failed","requirement":"Unit tests","class":"repairable"}]'::jsonb,null),'released',
  'with the flag off failing checks release to the human as before');
select ok((select s.phase_status='awaiting_review' and sync.review_hold_outcome='not_waiting'
  from cr_off f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'not_waiting release unchanged');

-- Input validation ---------------------------------------------------------------------
create temp table cr_main as select pg_temp.cr_fixture('Automatic repair happy path',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7202) from cr_main),'main: canonical PR synchronizes');
select ok((select sync.review_hold_released_at is null and sync.review_hold_started_at is not null
  from cr_main f join public.session_pr_sync sync on sync.session_id=f.session_id),'main: the review gate is held');
select is(pg_temp.cr_failure_state($$select public.start_session_review_repair((select session_id from cr_main),
  (select current_artifact_id from public.sessions where id=(select session_id from cr_main)),'review_comments',
  repeat('b',40),gen_random_uuid(),'[]'::jsonb,'[{"kind":"check_run","name":"x"}]'::jsonb,
  '{"version":1,"reason":"review_comments","headSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}'::jsonb,'x','codex','gpt-5.5','code')$$),
  '22023','an unsupported repair reason is rejected');
select is(pg_temp.cr_failure_state($$select public.start_session_review_repair((select session_id from cr_main),
  (select current_artifact_id from public.sessions where id=(select session_id from cr_main)),'ci_failure',
  repeat('b',40),gen_random_uuid(),'[]'::jsonb,'[]'::jsonb,
  '{"version":1,"reason":"ci_failure","headSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}'::jsonb,'x','codex','gpt-5.5','code')$$),
  '22023','a repair needs at least one failed check');
select is(pg_temp.cr_failure_state($$select public.start_session_review_repair((select session_id from cr_main),
  (select current_artifact_id from public.sessions where id=(select session_id from cr_main)),'ci_failure',
  repeat('b',40),gen_random_uuid(),'[]'::jsonb,'[{"kind":"check_run","name":"x"}]'::jsonb,
  '{"version":1,"reason":"ci_failure","headSha":"cccccccccccccccccccccccccccccccccccccccc"}'::jsonb,'x','codex','gpt-5.5','code')$$),
  '22023','evidence must name the same head');
select is(pg_temp.cr_failure_state($$select public.start_session_review_repair((select session_id from cr_main),
  (select current_artifact_id from public.sessions where id=(select session_id from cr_main)),'ci_failure',
  repeat('b',40),gen_random_uuid(),'[{"code":"Bad","class":"wait"}]'::jsonb,'[{"kind":"check_run","name":"x"}]'::jsonb,
  '{"version":1,"reason":"ci_failure","headSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}'::jsonb,'x','codex','gpt-5.5','code')$$),
  '22023','blockers use the hold blocker shape');

-- Partial information never repairs --------------------------------------------------
create temp table cr_main_pending as
  select pg_temp.cr_refresh((select session_id from cr_main),repeat('b',40),array['Unit tests'],array['Lint']) as observation_id;
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_main_pending))->>'outcome'
  from cr_main),'stale','a failure while another check is still running does not repair');
create temp table cr_main_other_head as
  select pg_temp.cr_refresh((select session_id from cr_main),repeat('d',40),array['Unit tests']) as observation_id;
select is((select pg_temp.cr_repair(session_id,repeat('d',40),(select observation_id from cr_main_other_head))->>'outcome'
  from cr_main),'stale','an observation of another head never repairs');
create temp table cr_main_failed as
  select pg_temp.cr_refresh((select session_id from cr_main),repeat('b',40),array['Unit tests']) as observation_id;
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_main_pending))->>'outcome'
  from cr_main),'stale','a superseded observation never repairs');
select ok((select sync.review_hold_released_at is null and s.phase_status='in_progress'
  and not exists(select 1 from public.session_review_repairs r where r.session_id=s.id)
  from cr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'stale decisions leave the hold in place');

-- Start ----------------------------------------------------------------------------------
create temp table cr_main_before as select rejection_count,execution_repair_attempts,current_artifact_id
  from public.sessions where id=(select session_id from cr_main);
create temp table cr_main_started as
  select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_main_failed)) as result from cr_main;
select is((select result->>'outcome' from cr_main_started),'started','settled failing checks start a repair');
select ok((
  select j.status='queued' and j.trigger_type='comment_retry' and j.is_repair and j.requested_by_member_id is null
    and j.stage_id=s.current_stage_id and r.status='queued' and r.triggered_by_member_id is null
    and r.agent_job_id=j.id and r.stage_id=s.current_stage_id
  from cr_main_started c join cr_main f on true join public.sessions s on s.id=f.session_id
  join public.agent_jobs j on j.id=(c.result->>'jobId')::uuid join public.agent_runs r on r.id=(c.result->>'runId')::uuid
),'the repair queues one same-stage repair job and run attributed to no member');
select ok((
  select s.phase_status='in_progress' and s.rejection_count=b.rejection_count
    and s.current_artifact_id=b.current_artifact_id and pg_temp.cr_messages(s.id)=0
    and not exists(select 1 from public.artifact_feedback_batches batch where batch.session_id=s.id)
  from cr_main f join public.sessions s on s.id=f.session_id cross join cr_main_before b
),'an automatic repair is not a human rejection: no rejection count, feedback batch, or review notice');
select ok((
  select sync.review_hold_outcome='repair_started' and sync.review_hold_released_at is not null
    and sync.pending_review_artifact_id is null and sync.pending_review_run_id is null
    and sync.review_hold_blockers='[{"code":"github_check_failed","requirement":"Unit tests","class":"repairable"}]'::jsonb
  from cr_main f join public.session_pr_sync sync on sync.session_id=f.session_id
),'the hold closes as repair_started and the pending gate clears in the same update');
select ok((
  select r.outcome='started' and r.reason='ci_failure' and r.actor_kind='system' and r.head_sha=repeat('b',40)
    and r.artifact_id=b.current_artifact_id and r.repair_number=1 and r.job_id=(c.result->>'jobId')::uuid
    and r.observation_id=(select observation_id from cr_main_failed)
    and r.rendered_feedback_text like 'Check "Unit tests" failed%' and r.finished_at is null
    and r.failed_checks='[{"kind":"check_run","name":"Unit tests","conclusion":"failure"}]'::jsonb
  from public.session_review_repairs r cross join cr_main_started c cross join cr_main_before b
  where r.id=(c.result->>'repairId')::uuid
),'the repair records its head, observation, checks, and the evidence the agent receives');
select ok((
  select i.source_checkpoint_run_id=r.checkpoint_run_id and c.output_sha=repeat('b',40)
  from public.session_review_repairs r cross join cr_main_started started
  join public.session_job_git_inputs i on i.job_id=(started.result->>'jobId')::uuid
  join public.session_git_checkpoints c on c.run_id=r.checkpoint_run_id
  where r.id=(started.result->>'repairId')::uuid
),'the repair run continues from the held checkpoint');

-- Races after start: everything else is a no-op -------------------------------------
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_main_failed))->>'outcome'
  from cr_main),'not_held','a second worker cannot start another repair');
select is(public.settle_session_review_hold((select session_id from cr_main),
  (select current_artifact_id from cr_main_before),'not_waiting','[]'::jsonb,null),'not_held',
  'a late settle cannot release review after the repair started');
select is((select internal.promote_session_pending_review(session_id) from cr_main),false,
  'a PR re-sync cannot promote the session while it repairs');
update public.session_pr_sync set review_hold_deadline_at=clock_timestamp()-interval '1 second'
  where session_id=(select session_id from cr_main);
select public.release_expired_pending_pr_reviews();
select is((select phase_status::text from public.sessions where id=(select session_id from cr_main)),'in_progress',
  'the deadline sweep cannot promote a repairing session');
select is(public.settle_session_review_repairs(),0,'a repair with active work is not settled');
select is(pg_temp.cr_failure_state($$update public.session_review_repairs set rendered_feedback_text='changed'
  where session_id=(select session_id from cr_main)$$),'23514','the recorded evidence is immutable');
select is(pg_temp.cr_failure_state($$delete from public.session_review_repairs
  where session_id=(select session_id from cr_main)$$),'23514','the audit record cannot be deleted');

-- The repair publishes: a new head gets a new hold and deadline --------------------
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from cr_main_started;
  started := pg_temp.cr_start(repair_job);
  perform pg_temp.cr_publish(repair_job, started, repeat('c',40));
end;
$$;
select ok((select pg_temp.cr_sync(session_id,7202) from cr_main),'main: the repaired head synchronizes');
select ok((
  select s.phase_status='in_progress' and s.current_artifact_id<>b.current_artifact_id
    and sync.review_hold_artifact_id=s.current_artifact_id and sync.review_hold_released_at is null
    and sync.review_hold_deadline_at>clock_timestamp()
  from cr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
  cross join cr_main_before b
),'the repaired head starts a fresh hold with its own deadline');
select is(public.settle_session_review_repairs(),1,'the finished repair settles');
select is((select outcome from public.session_review_repairs r cross join cr_main_started c
  where r.id=(c.result->>'repairId')::uuid),'completed','a repair whose run published is completed');

-- The same head again: the fence sends it to the human ---------------------------------
create temp table cr_main_second as select pg_temp.cr_refresh((select session_id from cr_main),repeat('c',40),
  array['Unit tests']) as observation_id;
create temp table cr_main_second_started as
  select pg_temp.cr_repair(session_id,repeat('c',40),(select observation_id from cr_main_second)) as result from cr_main;
select is((select result->>'outcome' from cr_main_second_started),'started','a new failing head may repair again');
select ok((select r.repair_number=2 from public.session_review_repairs r cross join cr_main_second_started c
  where r.id=(c.result->>'repairId')::uuid),'the second repair is numbered');
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from cr_main_second_started;
  started := pg_temp.cr_start(repair_job);
  -- The agent changed nothing: the checkpoint keeps the same head.
  perform pg_temp.cr_publish(repair_job, started, repeat('c',40));
end;
$$;
select ok((select pg_temp.cr_sync(session_id,7202) from cr_main),'main: the unchanged head synchronizes');
create temp table cr_main_third as select pg_temp.cr_refresh((select session_id from cr_main),repeat('c',40),
  array['Unit tests']) as observation_id;
select is((select pg_temp.cr_repair(session_id,repeat('c',40),(select observation_id from cr_main_third))->>'outcome'
  from cr_main),'skipped','at most one automatic repair per head');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='repair_skipped'
    and sync.review_hold_blockers @> '[{"code":"automatic_repair_already_attempted","class":"human_only"}]'::jsonb
    and pg_temp.cr_messages(s.id)=1
    and (select count(*) from public.session_review_repairs r where r.session_id=s.id and r.head_sha=repeat('c',40))=1
  from cr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
),'the fenced head opens human review once with the reason recorded');
select is(public.settle_session_review_repairs(),1,'the unchanged-head repair settles');
select is((select outcome from public.session_review_repairs r cross join cr_main_second_started c
  where r.id=(c.result->>'repairId')::uuid),'completed','a run that published the same head still completed');

-- A repair run that fails returns the held artifact to review -------------------------
create temp table cr_fail as select pg_temp.cr_fixture('Automatic repair fails',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7203) from cr_fail),'fail: canonical PR synchronizes');
create temp table cr_fail_started as select pg_temp.cr_repair(session_id,repeat('b',40),
  pg_temp.cr_refresh(session_id,repeat('b',40),array['Unit tests'])) as result from cr_fail;
select is((select result->>'outcome' from cr_fail_started),'started','fail: repair started');
do $$
declare repair_job uuid; started uuid; outcome text;
begin
  select (result->>'jobId')::uuid into strict repair_job from cr_fail_started;
  started := pg_temp.cr_start(repair_job);
  outcome := public.fail_session_job_attempt(repair_job,
    (select attempt_count from public.agent_jobs where id=repair_job),'Agent crashed',false,0,started);
  if outcome <> 'error' then raise exception 'Expected terminal failure, got %', outcome; end if;
end;
$$;
select is((select phase_status::text from public.sessions where id=(select session_id from cr_fail)),'rejected',
  'a failed repair run parks the session like any failed run');
select is(public.settle_session_review_repairs(),1,'the failed repair settles');
select ok((
  select s.phase_status='awaiting_review' and pg_temp.cr_messages(s.id)=1 and r.outcome='run_failed'
    and r.finished_at is not null and s.current_artifact_id=r.artifact_id
  from cr_fail f join public.sessions s on s.id=f.session_id
  join public.session_review_repairs r on r.session_id=s.id
),'a failed repair opens human review of the held artifact instead of stranding the session');
select is(public.settle_session_review_repairs(),0,'settling is exactly once');

-- A canceled repair run also returns to review ---------------------------------------
create temp table cr_cancel as select pg_temp.cr_fixture('Automatic repair canceled',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7204) from cr_cancel),'cancel: canonical PR synchronizes');
select is((select pg_temp.cr_repair(session_id,repeat('b',40),
  pg_temp.cr_refresh(session_id,repeat('b',40),array['Unit tests']))->>'outcome' from cr_cancel),'started',
  'cancel: repair started');
do $$
declare sid uuid;
begin
  select session_id into strict sid from cr_cancel;
  set local role service_role;
  perform public.cancel_session_job_attempts(sid,'b1b2c3d4-0001-4000-8000-000000000001','User stopped repair',null,true);
  reset role;
end;
$$;
select is(public.settle_session_review_repairs(),1,'the canceled repair settles');
select ok((
  select s.phase_status='awaiting_review' and r.outcome='run_canceled' and pg_temp.cr_messages(s.id)=1
  from cr_cancel f join public.sessions s on s.id=f.session_id join public.session_review_repairs r on r.session_id=s.id
),'a canceled repair opens human review');

-- Races before start ------------------------------------------------------------------
create temp table cr_human_cancel as select pg_temp.cr_fixture('Canceled during hold',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7205) from cr_human_cancel),'human cancel: canonical PR synchronizes');
create temp table cr_human_cancel_observation as select pg_temp.cr_refresh((select session_id from cr_human_cancel),
  repeat('b',40),array['Unit tests']) as observation_id;
create temp table cr_human_cancel_artifact as select current_artifact_id from public.sessions
  where id=(select session_id from cr_human_cancel);
do $$
declare sid uuid;
begin
  select session_id into strict sid from cr_human_cancel;
  set local role service_role;
  perform public.cancel_session_job_attempts(sid,'b1b2c3d4-0001-4000-8000-000000000001','User stopped session',null,true);
  reset role;
end;
$$;
select is((select public.start_session_review_repair(f.session_id,a.current_artifact_id,'ci_failure',repeat('b',40),
  o.observation_id,'[]'::jsonb,'[{"kind":"check_run","name":"Unit tests"}]'::jsonb,
  jsonb_build_object('version',1,'reason','ci_failure','headSha',repeat('b',40)),'x','codex','gpt-5.5','code')->>'outcome'
  from cr_human_cancel f cross join cr_human_cancel_artifact a cross join cr_human_cancel_observation o),'not_held',
  'a canceled session cannot be repaired');

create temp table cr_archive as select pg_temp.cr_fixture('Archived during hold',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7206) from cr_archive),'archive: canonical PR synchronizes');
create temp table cr_archive_observation as select pg_temp.cr_refresh((select session_id from cr_archive),
  repeat('b',40),array['Unit tests']) as observation_id;
create temp table cr_archive_artifact as select current_artifact_id from public.sessions
  where id=(select session_id from cr_archive);
do $$
declare sid uuid;
begin
  select session_id into strict sid from cr_archive;
  set local role service_role;
  perform public.archive_session_job_attempts(sid,'b1b2c3d4-0001-4000-8000-000000000001','User archived session',false);
  reset role;
end;
$$;
select is((select public.start_session_review_repair(f.session_id,a.current_artifact_id,'ci_failure',repeat('b',40),
  o.observation_id,'[]'::jsonb,'[{"kind":"check_run","name":"Unit tests"}]'::jsonb,
  jsonb_build_object('version',1,'reason','ci_failure','headSha',repeat('b',40)),'x','codex','gpt-5.5','code')->>'outcome'
  from cr_archive f cross join cr_archive_artifact a cross join cr_archive_observation o),'not_held',
  'an archived session cannot be repaired');

create temp table cr_expired as select pg_temp.cr_fixture('Deadline passed',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7207) from cr_expired),'deadline: canonical PR synchronizes');
create temp table cr_expired_observation as select pg_temp.cr_refresh((select session_id from cr_expired),
  repeat('b',40),array['Unit tests']) as observation_id;
update public.session_pr_sync set review_hold_deadline_at=clock_timestamp()-interval '1 second'
  where session_id=(select session_id from cr_expired);
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_expired_observation))->>'outcome'
  from cr_expired),'not_held','past the deadline the hold times out instead of repairing');
select ok(public.release_expired_pending_pr_reviews()>=1,'the sweep releases the expired hold');
select ok((select s.phase_status='awaiting_review' and sync.review_hold_outcome='timed_out'
  from cr_expired f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'the expired hold fails open as timed out');

create temp table cr_opt_out as select pg_temp.cr_fixture('Setting turned off mid-hold',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7208) from cr_opt_out),'opt-out: canonical PR synchronizes');
create temp table cr_opt_out_observation as select pg_temp.cr_refresh((select session_id from cr_opt_out),
  repeat('b',40),array['Unit tests']) as observation_id;
select ok(pg_temp.cr_enable('5e5e0000-0000-4000-8000-0000000000a1',false)>0,'a manager turns automatic repair off');
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_opt_out_observation))->>'outcome'
  from cr_opt_out),'disabled','turning the setting off mid-hold stops new repairs');
select ok((select sync.review_hold_released_at is null from public.session_pr_sync sync
  where sync.session_id=(select session_id from cr_opt_out)),'the hold continues under the hold-only rules');
select ok(pg_temp.cr_enable('5e5e0000-0000-4000-8000-0000000000a1',true)>0,'automatic repair turned back on');

-- Per-stage repair limit ----------------------------------------------------------------
create temp table cr_limit as select pg_temp.cr_fixture('Repair limit',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7209) from cr_limit),'limit: canonical PR synchronizes');
insert into public.session_review_repairs(workspace_id,session_id,reason,artifact_id,stage_id,artifact_version,
  source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,evidence,
  rendered_feedback_text,outcome,repair_number,job_id,run_id,finished_at)
select s.workspace_id,s.id,'ci_failure',s.current_artifact_id,s.current_stage_id,s.current_artifact_version,
  gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,repeat(digit,40),gen_random_uuid(),
  '[{"kind":"check_run","name":"Unit tests"}]'::jsonb,'{}'::jsonb,'earlier repair','completed',ordinality::integer,
  other.job_id,other.run_id,clock_timestamp()
from cr_limit f join public.sessions s on s.id=f.session_id
cross join lateral (select x.job_id,x.run_id,row_number() over (order by x.job_id) as ordinality
  from (select distinct on (j.id) j.id as job_id,r.id as run_id
    from public.agent_jobs j join public.agent_runs r on r.agent_job_id=j.id
    where j.session_id in (select session_id from cr_fail union all select session_id from cr_cancel
      union all select session_id from cr_off) and r.attempt_count is not null
      and not exists (select 1 from public.session_review_repairs used where used.job_id=j.id)
    order by j.id,r.id) x
  order by x.job_id limit 3) other
cross join lateral (select (array['1','2','3'])[other.ordinality::integer] as digit) d;
select is((select count(*) from public.session_review_repairs where session_id=(select session_id from cr_limit)),3::bigint,
  'three earlier automatic repairs on this stage');
select is((select pg_temp.cr_repair(session_id,repeat('b',40),
  pg_temp.cr_refresh(session_id,repeat('b',40),array['Unit tests']))->>'outcome' from cr_limit),'skipped',
  'the per-stage automatic repair limit sends the session to review');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='repair_skipped'
    and sync.review_hold_blockers @> '[{"code":"automatic_repair_limit_reached"}]'::jsonb
    and r.outcome='skipped' and r.skip_reason='repair_limit_reached' and r.repair_number=4 and r.job_id is null
    and not exists(select 1 from public.agent_jobs j where j.session_id=s.id and j.status='queued')
  from cr_limit f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
  join public.session_review_repairs r on r.session_id=s.id and r.head_sha=repeat('b',40)
),'the skipped repair is recorded and no job is queued');

-- Paused continuity never starts new work --------------------------------------------
create temp table cr_paused as select pg_temp.cr_fixture('Continuity paused during hold',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7211) from cr_paused),'paused: canonical PR synchronizes');
create temp table cr_paused_observation as select pg_temp.cr_refresh((select session_id from cr_paused),
  repeat('b',40),array['Unit tests']) as observation_id;
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  perform public.set_git_continuity_release(false, current_state.revision, 'Pause for automatic CI repair tests');
end;
$$;
select is((select pg_temp.cr_repair(session_id,repeat('b',40),(select observation_id from cr_paused_observation))->>'outcome'
  from cr_paused),'disabled','paused continuity starts no repair');
select ok((select sync.review_hold_released_at is null
    and not exists(select 1 from public.session_review_repairs r where r.session_id=sync.session_id)
    and not exists(select 1 from public.agent_jobs j where j.session_id=sync.session_id and j.status='queued')
  from public.session_pr_sync sync where sync.session_id=(select session_id from cr_paused)),
  'paused continuity leaves the hold for the sweep to release');
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  perform public.set_git_continuity_release(true, current_state.revision, 'Resume for automatic CI repair tests');
end;
$$;

-- A specification-stage artifact is never repaired by a same-stage rerun ----------
create temp table cr_spec as select pg_temp.cr_fixture('Specification stage held',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7212) from cr_spec),'spec: canonical PR synchronizes');
-- Specification stages exist only on pinned factory sessions; relax that
-- unrelated shape rule (rolled back) to exercise the start RPC's own refusal.
alter table public.sessions drop constraint specification_requires_pinned_definition;
update public.sessions set specification_stage_id=current_stage_id where id=(select session_id from cr_spec);
select is((select pg_temp.cr_repair(session_id,repeat('b',40),
  pg_temp.cr_refresh(session_id,repeat('b',40),array['Unit tests']))->>'outcome' from cr_spec),'skipped',
  'a specification-stage hold does not start a Markdown-only rerun');
select ok((
  select s.phase_status='awaiting_review' and sync.review_hold_outcome='repair_skipped'
    and sync.review_hold_blockers @> '[{"code":"automatic_repair_unsupported","class":"human_only"}]'::jsonb
    and r.skip_reason='repair_unsupported' and r.job_id is null and s.execution_repair_attempts=b.execution_repair_attempts
    and not exists(select 1 from public.agent_jobs j where j.session_id=s.id and j.status='queued')
  from cr_spec f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
  join public.session_review_repairs r on r.session_id=s.id
  cross join lateral (select 0 as execution_repair_attempts) b
),'the specification-stage hold opens human review with the reason and spends nothing');

-- Retrying a failed repair never replays already-addressed human feedback ----------
create temp table cr_retry as select pg_temp.cr_fixture('Retry after failed repair',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7213) from cr_retry),'retry: canonical PR synchronizes');
select is(public.settle_session_review_hold((select session_id from cr_retry),
  (select current_artifact_id from public.sessions where id=(select session_id from cr_retry)),'not_waiting',
  '[]'::jsonb,null),'released','retry: version one opens for review');
create temp table cr_retry_batch as select to_jsonb(receipt) as value from public.sessions s
  cross join lateral public.submit_artifact_feedback_batch(s.id,s.workspace_id,s.current_artifact_version,
    s.current_stage_id,s.current_artifact_id,s.artifact_review_revision,gen_random_uuid(),'{}'::uuid[],
    'Rename the helper.','codex','gpt-5.5','project','c1b2c3d4-0001-4000-8000-000000000001') receipt
  where s.id=(select session_id from cr_retry);
select ok((select (value->>'job_id') is not null from cr_retry_batch),'retry: a reviewer requests a revision of version one');
do $$
declare revision_job uuid; started uuid;
begin
  select (value->>'job_id')::uuid into strict revision_job from cr_retry_batch;
  started := pg_temp.cr_start(revision_job);
  perform pg_temp.cr_publish(revision_job, started, repeat('c',40));
end;
$$;
select ok((select pg_temp.cr_sync(session_id,7213) from cr_retry),'retry: the revision synchronizes and is held');
create temp table cr_retry_started as select pg_temp.cr_repair(session_id,repeat('c',40),
  pg_temp.cr_refresh(session_id,repeat('c',40),array['Unit tests'])) as result from cr_retry;
select is((select result->>'outcome' from cr_retry_started),'started','retry: CI on the revision starts a repair');
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from cr_retry_started;
  started := pg_temp.cr_start(repair_job);
  perform public.fail_session_job_attempt(repair_job,
    (select attempt_count from public.agent_jobs where id=repair_job),'Agent crashed',false,0,started);
end;
$$;
create temp table cr_retry_job as select receipt.job_id from public.sessions s
  cross join lateral public.enqueue_session_job_with_run(s.id,s.workspace_id,s.current_stage_id,
    'c1b2c3d4-0001-4000-8000-000000000001','manual_retry','codex','gpt-5.5','project') receipt
  where s.id=(select session_id from cr_retry);
select ok((select job_id is not null from cr_retry_job),'retry: a person retries the failed repair');
select ok(pg_temp.cr_start((select job_id from cr_retry_job)) is not null,'retry: the manual retry starts');
select is((select count(*) from public.artifact_feedback_batch_jobs where job_id=(select job_id from cr_retry_job)),0::bigint,
  'the retried repair does not replay the version-one feedback the revision already addressed');

-- An older repair that is still running never starves a finished one ------------
create temp table cr_starve as select pg_temp.cr_fixture('Finished behind a running repair',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select pg_temp.cr_sync(session_id,7214) from cr_starve),'starve: canonical PR synchronizes');
create temp table cr_starve_started as select pg_temp.cr_repair(session_id,repeat('b',40),
  pg_temp.cr_refresh(session_id,repeat('b',40),array['Unit tests'])) as result from cr_starve;
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from cr_starve_started;
  started := pg_temp.cr_start(repair_job);
  perform public.fail_session_job_attempt(repair_job,
    (select attempt_count from public.agent_jobs where id=repair_job),'Agent crashed',false,0,started);
end;
$$;
select ok((select r.outcome='started' and exists(select 1 from public.agent_jobs j where j.session_id=r.session_id
    and j.status in ('queued','started','running'))
  from public.session_review_repairs r cross join cr_retry_started c where r.id=(c.result->>'repairId')::uuid),
  'starve: the older repair session still has active work');
select is(public.settle_session_review_repairs(1),1,'a one-row settle batch reaches the finished repair');
select is((select outcome from public.session_review_repairs r cross join cr_starve_started c
  where r.id=(c.result->>'repairId')::uuid),'run_failed','the finished repair settled past the running one');

-- Budget exhaustion fails open instead of repairing -----------------------------------
create temp table cr_budget_policy as select * from public.save_execution_policy(
  'b1b2c3d4-0001-4000-8000-000000000001','a1b2c3d4-0001-4000-8000-000000000001',
  coalesce((select revision from public.execution_policies where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'),0),
  jsonb_build_object('version',1,'maxRepairAttempts',0,'maxExecutionMs',3600000,'maxTotalTokens',null,'maxCostUsd',null));
create temp table cr_budget as select pg_temp.cr_fixture('Repair budget exhausted',
  '5e5e0000-0000-4000-8000-0000000000a1',repeat('b',40)) as session_id;
select ok((select execution_policy_revision_id=(select id from cr_budget_policy) from public.sessions
  where id=(select session_id from cr_budget)),'budget: the session pins a zero-repair policy');
select ok((select pg_temp.cr_sync(session_id,7210) from cr_budget),'budget: canonical PR synchronizes');
select is((select pg_temp.cr_repair(session_id,repeat('b',40),
  pg_temp.cr_refresh(session_id,repeat('b',40),array['Unit tests']))->>'outcome' from cr_budget),'skipped',
  'an exhausted repair budget does not repair');
select ok((
  select s.phase_status='awaiting_review' and s.execution_exhaustion_code='repair_attempts'
    and s.execution_repair_attempts=0 and pg_temp.cr_messages(s.id)=1
    and sync.review_hold_outcome='repair_skipped'
    and sync.review_hold_blockers @> '[{"code":"automatic_repair_budget_exhausted","class":"human_only"}]'::jsonb
    and r.skip_reason='execution_budget_exhausted' and r.execution_exhaustion_code='repair_attempts'
    and not exists(select 1 from public.agent_jobs j where j.session_id=s.id and j.status='queued')
  from cr_budget f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
  join public.session_review_repairs r on r.session_id=s.id
),'budget exhaustion fails open to the human with the reason and no job');

-- The audit record is session scoped: a member reads it only with access to
-- the session's factory, not through workspace membership alone.
create function pg_temp.cr_member_rows(target regclass, target_session uuid, member uuid)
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
select is(pg_temp.cr_member_rows('public.session_review_repairs',(select session_id from cr_budget),
  'c1b2c3d4-0002-4000-8000-000000000002'),1::bigint,'a member with access to the session''s factory reads its repairs');
update public.factory_members set revoked_at=now()
  where member_id='c1b2c3d4-0002-4000-8000-000000000002'
    and factory_id=(select factory_id from public.sessions where id=(select session_id from cr_budget));
select is(pg_temp.cr_member_rows('public.session_review_repairs',(select session_id from cr_budget),
  'c1b2c3d4-0002-4000-8000-000000000002'),0::bigint,'a member without access to the session''s factory reads no repair');
select is(pg_temp.cr_member_rows('public.session_review_repairs',(select session_id from cr_budget),
  'c1b2c3d4-0001-4000-8000-000000000001'),1::bigint,'the workspace owner still reads the repairs');

select * from finish();
rollback;
