-- Automatic repair of automated-reviewer comments during a review-ready hold,
-- the trusted per-thread write-back, and per-row settling of repairs.
-- Opt-in per pipeline, only with the hold. Threads whose root comment a Bot
-- wrote start the same once-per-head, capped, budgeted repair as failed CI;
-- with both opt-ins one repair carries both kinds of evidence. The agent's
-- per-thread report is recorded once, and Wallie replies only for the exact
-- repaired head.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for comment repair tests');
  end if;
end;
$$;

insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0)
from public.sessions where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

create function pg_temp.rc_failure_state(statement text)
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

create function pg_temp.rc_pipeline(pipeline_id uuid, label text)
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
    'requireResolvedThreads',false,'requiredEvidence','[]'::jsonb,'freshnessSeconds',3600,
    'requireArtifactApprovalForDelivery',false));
  return pipeline_id;
end;
$$;

create function pg_temp.rc_start(target_job uuid)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; started uuid;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  update public.agent_jobs
    set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
        status='running', attempt_count=attempt_count+1
    where id=target_job;
  started:=public.start_session_job_attempt(target_job,(select attempt_count from public.agent_jobs where id=target_job),
    owner.current_stage_id,owner.current_artifact_version,'codex','gpt-5.5','project','wallie/rc-'||target_job::text);
  if started is null then raise exception 'Attempt start refused for %', target_job; end if;
  select * into selected from public.session_job_git_inputs where job_id=target_job;
  perform public.pin_session_job_git_input(target_job,(select attempt_count from public.agent_jobs where id=target_job),
    started,'12b2c3d4-0001-4000-8000-000000000001',
    coalesce(selected.base_branch,'main'),coalesce(selected.input_sha,repeat('a',40)));
  return started;
end;
$$;

create function pg_temp.rc_publish(target_job uuid, target_run uuid, output_sha text)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; claim uuid; retained text; adopted boolean;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  select * into strict selected from public.session_job_git_inputs where job_id=target_job;
  if not public.prepare_run_source_and_checkpoint_publication(target_run,selected.repository_id,
    selected.base_branch,selected.input_sha,output_sha,'',
    case when selected.input_sha<>output_sha then encode(extensions.digest(('rc-'||target_run::text)::bytea,'sha256'),'hex') else '' end,
    case when selected.input_sha<>output_sha then encode(('rc-'||target_run::text)::bytea,'base64') else '' end,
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

create function pg_temp.rc_fixture(label text, pipeline_id uuid, head text)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Address automated review comments','codex','gpt-5.5',null,null,
    '12b2c3d4-0001-4000-8000-000000000001',pipeline_id);
  started:=pg_temp.rc_start(fixture.job_id);
  perform pg_temp.rc_publish(fixture.job_id,started,head);
  return fixture.session_id;
end;
$$;

create function pg_temp.rc_sync(target_session uuid, pr_number integer)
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
-- pending checks and unresolved review threads (`threads` is the stored
-- `reviewEvidence.unresolvedThreads` list).
create function pg_temp.rc_refresh(target_session uuid, head text, failed text[], pending text[], threads jsonb)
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
  payload:=jsonb_build_object('version',1,'githubAccess','available',
    'checks',case when cardinality(failed)>0 then 'blocked' else 'passed' end,'reviews','blocked',
    'threads','passed','mergeability','blocked','protection','verified',
    'blockers',jsonb_build_array(jsonb_build_object('code','github_approvals_required')),
    'pr',jsonb_build_object('number',1,'state','open','draft',false,'headSha',head,
      'baseSha',repeat('a',40),'updatedAt',now()),
    'allChecks',jsonb_build_object('version',1,'sha',head,
      'outcome',case when cardinality(failed)>0 then 'blocked' when cardinality(pending)>0 then 'checking' else 'passed' end,
      'total',1+cardinality(failed)+cardinality(pending),'pending',pending_items,'failed',failed_items,'truncated',false),
    'reviewEvidence',jsonb_build_object('decision',null,'currentHeadApprovals',0,'latestReviews','[]'::jsonb,
      'unresolvedThreads',threads,'mergeStateStatus','BLOCKED'));
  if not public.finish_github_pr_refresh(target_session,(claim->>'claim_token')::uuid,head,repeat('a',40),payload) then
    raise exception 'GitHub refresh failed';
  end if;
  select last_observation_id into strict observation from public.session_pr_refresh_queue where session_id=target_session;
  return observation;
end;
$$;

-- A stored unresolved thread: root comment by `author_type` (`self` marks
-- Wallie's own App).
create function pg_temp.rc_thread(thread_id text, root_id bigint, author_type text, self boolean default false)
returns jsonb language sql as $$
  select jsonb_build_object('id',thread_id,'isResolved',false,'isOutdated',false,'path','src/app.ts','line',10,
    'root',jsonb_build_object('databaseId',root_id,'authorType',author_type,'authorLogin','reviewer','self',self,
      'createdAt',now()),'latest','[]'::jsonb,'commentCount',1);
$$;

-- A thread reference the repair receives.
create function pg_temp.rc_ref(key text, thread_id text, root_id bigint)
returns jsonb language sql as $$
  select jsonb_build_object('key',key,'threadId',thread_id,'rootCommentId',root_id,'lastCommentId',root_id,
    'path','src/app.ts','line',10,'outdated',false);
$$;

create function pg_temp.rc_repair(target_session uuid, head text, observation uuid, reason text,
  failed jsonb, threads jsonb)
returns jsonb language sql as $$
  select public.start_session_review_repair(target_session,
    (select current_artifact_id from public.sessions where id=target_session),reason,head,observation,
    '[{"code":"github_automated_review_thread_unaddressed","requirement":"src/app.ts:10","class":"repairable"}]'::jsonb,
    failed,
    jsonb_build_object('version',1,'reason',reason,'headSha',head,'checks','[]'::jsonb,
      'reviewComments',jsonb_build_object('version',1,'threads','[]'::jsonb)),
    'Automated review comments on commit '||head,'codex','gpt-5.5','project',threads);
$$;

create function pg_temp.rc_enable(pipeline_id uuid, ci boolean, comments boolean)
returns bigint language sql as $$
  select public.save_pipeline_review_ready_settings('b1b2c3d4-0001-4000-8000-000000000001',pipeline_id,
    'a1b2c3d4-0001-4000-8000-000000000001',
    coalesce((select revision from public.pipeline_review_ready_settings where pipeline_id=$1),0),true,1800,ci,comments);
$$;

create function pg_temp.rc_member_rows(target regclass, target_session uuid, member uuid)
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

-- Grants, RLS, and authorization ------------------------------------------------
select ok((select relrowsecurity from pg_class where oid='public.session_review_thread_dispositions'::regclass),
  'thread dispositions enforce RLS');
select ok(has_column_privilege('authenticated','public.session_review_thread_dispositions','disposition','SELECT')
  and has_column_privilege('authenticated','public.session_review_thread_dispositions','reason','SELECT')
  and has_column_privilege('authenticated','public.session_review_thread_dispositions','write_back_status','SELECT')
  and not has_column_privilege('authenticated','public.session_review_thread_dispositions','write_back_claim_token','SELECT')
  and not has_table_privilege('authenticated','public.session_review_thread_dispositions','INSERT')
  and not has_table_privilege('service_role','public.session_review_thread_dispositions','INSERT')
  and not has_table_privilege('service_role','public.session_review_thread_dispositions','UPDATE')
  and not has_table_privilege('anon','public.session_review_thread_dispositions','SELECT'),
  'members read dispositions and write-back state; only the definer RPCs write them');
select ok(has_column_privilege('authenticated','public.session_review_repairs','review_threads','SELECT')
  and not has_column_privilege('authenticated','public.session_review_repairs','evidence','SELECT')
  and not has_column_privilege('authenticated','public.session_review_repairs','rendered_feedback_text','SELECT'),
  'members read which threads a repair received, never the comment text');
select ok(not has_function_privilege(role_name, signature, 'EXECUTE'), role_name || ' cannot execute ' || signature)
from (values ('anon'), ('authenticated')) roles(role_name)
cross join (values
  ('public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,jsonb)'),
  ('public.record_session_review_repair_dispositions(uuid,uuid,jsonb)'),
  ('public.claim_session_review_thread_write_backs(integer)'),
  ('public.finish_session_review_thread_write_back(uuid,uuid,text,bigint,boolean,text)'),
  ('public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean,boolean)')
) api(signature);
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','internal')
    and p.proname in ('start_session_review_repair','record_session_review_repair_dispositions',
      'claim_session_review_thread_write_backs','finish_session_review_thread_write_back',
      'review_thread_write_back_attempt_limit','save_pipeline_review_ready_settings','settle_session_review_repairs')
    and not coalesce(p.proconfig @> array['search_path=""'],false)),
  'comment repair functions pin an empty search_path');
select is((select count(*) from pg_proc where proname='start_session_review_repair'),1::bigint,
  'exactly one start_session_review_repair overload remains');

-- Setting ---------------------------------------------------------------------------
select is(pg_temp.rc_pipeline('5e5e0000-0000-4000-8000-0000000000c1','Comment repair only'),
  '5e5e0000-0000-4000-8000-0000000000c1'::uuid,'comment-repair pipeline created');
select is(pg_temp.rc_pipeline('5e5e0000-0000-4000-8000-0000000000c2','CI repair only'),
  '5e5e0000-0000-4000-8000-0000000000c2'::uuid,'CI-repair pipeline created');
select is(pg_temp.rc_pipeline('5e5e0000-0000-4000-8000-0000000000c3','Both repairs'),
  '5e5e0000-0000-4000-8000-0000000000c3'::uuid,'combined pipeline created');
select is(pg_temp.rc_failure_state($$select public.save_pipeline_review_ready_settings(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-0000000000c1',
  'a1b2c3d4-0001-4000-8000-000000000001',0,false,1800,false,true)$$),'22023',
  'comment repair cannot be enabled without the hold');
select is(pg_temp.rc_failure_state($$select public.save_pipeline_review_ready_settings(
  'b1b2c3d4-0001-4000-8000-000000000001','5e5e0000-0000-4000-8000-0000000000c1',
  'a1b2c3d4-0001-4000-8000-000000000001',0,true,1800,false,null)$$),'22023',
  'the comment flag is required by the eight-argument save');
select is(pg_temp.rc_enable('5e5e0000-0000-4000-8000-0000000000c1',false,true),1::bigint,
  'a manager enables the hold with comment repair');
select is(public.save_pipeline_review_ready_settings('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000c1','a1b2c3d4-0001-4000-8000-000000000001',1,true,1200,false),2::bigint,
  'the seven-argument save still works');
select ok((select auto_repair_review_comments and not auto_repair_ci and settle_timeout_seconds=1200
  from public.pipeline_review_ready_settings where pipeline_id='5e5e0000-0000-4000-8000-0000000000c1'),
  'the seven-argument save keeps comment repair while the hold stays on');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000c1','a1b2c3d4-0001-4000-8000-000000000001',2,true,1800),3::bigint,
  'the original six-argument hold save still works');
select ok((select auto_repair_review_comments from public.pipeline_review_ready_settings
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000c1'),'the six-argument save keeps comment repair');
select is(public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000c1','a1b2c3d4-0001-4000-8000-000000000001',3,false,1800),4::bigint,
  'turning the hold off through the original save');
select ok((select not auto_repair_review_comments and not auto_repair_ci from public.pipeline_review_ready_settings
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000c1'),'turning the hold off turns comment repair off');
select is(pg_temp.rc_failure_state($$update public.pipeline_review_ready_settings
  set hold_until_review_ready=true, auto_repair_review_comments=true where pipeline_id='5e5e0000-0000-4000-8000-0000000000c1';
  update public.pipeline_review_ready_settings set hold_until_review_ready=false
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000c1'$$),'23514','the table forbids comment repair without the hold');
select is(pg_temp.rc_enable('5e5e0000-0000-4000-8000-0000000000c1',false,true),5::bigint,'comment repair re-enabled');
select is(pg_temp.rc_enable('5e5e0000-0000-4000-8000-0000000000c2',true,false),1::bigint,'CI-only pipeline saved');
select is(pg_temp.rc_enable('5e5e0000-0000-4000-8000-0000000000c3',true,true),1::bigint,'combined pipeline saved');

-- Comment repair: validation and refusals ---------------------------------------------
create temp table rc_main as select pg_temp.rc_fixture('Comment repair happy path',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7301) from rc_main),'main: canonical PR synchronizes');
create temp table rc_threads as select jsonb_build_array(
  pg_temp.rc_thread('PRRT_bot1',1001,'Bot'),pg_temp.rc_thread('PRRT_bot2',1002,'Bot'),
  pg_temp.rc_thread('PRRT_bot3',1003,'Bot'),pg_temp.rc_thread('PRRT_person',1004,'User'),
  pg_temp.rc_thread('PRRT_self',1005,'Bot',true)) as value;
create temp table rc_refs as select jsonb_build_array(pg_temp.rc_ref('t1','PRRT_bot1',1001),
  pg_temp.rc_ref('t2','PRRT_bot2',1002),pg_temp.rc_ref('t3','PRRT_bot3',1003)) as value;

select is(pg_temp.rc_failure_state($$select pg_temp.rc_repair((select session_id from rc_main),repeat('b',40),
  gen_random_uuid(),'review_comments','[]'::jsonb,'[]'::jsonb)$$),'22023','a comment repair needs at least one thread');
select is(pg_temp.rc_failure_state($$select pg_temp.rc_repair((select session_id from rc_main),repeat('b',40),
  gen_random_uuid(),'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_bot1',1001),pg_temp.rc_ref('t1','PRRT_bot2',1002)))$$),'22023',
  'thread keys are unique');
select is(pg_temp.rc_failure_state($$select pg_temp.rc_repair((select session_id from rc_main),repeat('b',40),
  gen_random_uuid(),'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT bad id',1001)))$$),'22023','thread ids are opaque GitHub ids');
select is(pg_temp.rc_failure_state($$select pg_temp.rc_repair((select session_id from rc_main),repeat('b',40),
  gen_random_uuid(),'review_comments','[{"kind":"check_run","name":"Unit tests"}]'::jsonb,
  (select value from rc_refs))$$),'22023','a repair with failed checks must be a ci_failure repair');
select is(pg_temp.rc_failure_state($$select public.start_session_review_repair((select session_id from rc_main),
  (select current_artifact_id from public.sessions where id=(select session_id from rc_main)),'review_comments',
  repeat('b',40),gen_random_uuid(),'[]'::jsonb,'[]'::jsonb,
  jsonb_build_object('version',1,'reason','review_comments','headSha',repeat('b',40)),'x','codex','gpt-5.5','code',
  (select value from rc_refs))$$),'22023','thread evidence must carry the collected comments');

create temp table rc_pending as select pg_temp.rc_refresh((select session_id from rc_main),repeat('b',40),
  '{}'::text[],array['Lint'],(select value from rc_threads)) as observation_id;
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_pending),
  'review_comments','[]'::jsonb,(select value from rc_refs))->>'outcome' from rc_main),'stale',
  'a comment repair waits until no check is running');
create temp table rc_settled as select pg_temp.rc_refresh((select session_id from rc_main),repeat('b',40),
  '{}'::text[],'{}'::text[],(select value from rc_threads)) as observation_id;
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_settled),
  'review_comments','[]'::jsonb,jsonb_build_array(pg_temp.rc_ref('t1','PRRT_person',1004)))->>'outcome' from rc_main),
  'stale','a thread a person opened is never repaired');
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_settled),
  'review_comments','[]'::jsonb,jsonb_build_array(pg_temp.rc_ref('t1','PRRT_self',1005)))->>'outcome' from rc_main),
  'stale','a thread Wallie''s own App opened is never repaired');
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_settled),
  'review_comments','[]'::jsonb,jsonb_build_array(pg_temp.rc_ref('t1','PRRT_unknown',1009)))->>'outcome' from rc_main),
  'stale','a thread the observation does not show is never repaired');
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_settled),
  'review_comments','[]'::jsonb,jsonb_build_array(pg_temp.rc_ref('t1','PRRT_bot1',9999)))->>'outcome' from rc_main),
  'stale','the root comment must match the observed thread');
select ok((select sync.review_hold_released_at is null and not exists(select 1 from public.session_review_repairs r
  where r.session_id=sync.session_id) from public.session_pr_sync sync where sync.session_id=(select session_id from rc_main)),
  'refused comment repairs leave the hold untouched');

-- Comment repair: start -----------------------------------------------------------------
create temp table rc_main_started as select pg_temp.rc_repair(session_id,repeat('b',40),
  (select observation_id from rc_settled),'review_comments','[]'::jsonb,(select value from rc_refs)) as result from rc_main;
select is((select result->>'outcome' from rc_main_started),'started','unaddressed bot threads start a repair');
select ok((
  select r.reason='review_comments' and r.failed_checks='[]'::jsonb and jsonb_array_length(r.review_threads)=3
    and r.repair_number=1 and r.outcome='started' and j.is_repair and j.trigger_type='comment_retry'
    and sync.review_hold_outcome='repair_started' and sync.pending_review_artifact_id is null
  from rc_main_started c join public.session_review_repairs r on r.id=(c.result->>'repairId')::uuid
  join public.agent_jobs j on j.id=r.job_id join public.session_pr_sync sync on sync.session_id=r.session_id
),'the comment repair is recorded like a CI repair and closes the hold');
select ok((
  select count(*)=3 and bool_and(d.disposition is null and d.write_back_status is null)
    and array_agg(d.thread_key order by d.thread_key)=array['t1','t2','t3']
  from public.session_review_thread_dispositions d cross join rc_main_started c
  where d.repair_id=(c.result->>'repairId')::uuid
),'every thread the run receives has a row without a disposition');

-- Dispositions --------------------------------------------------------------------------
select is(pg_temp.rc_failure_state($$select public.record_session_review_repair_dispositions(
  (select (result->>'repairId')::uuid from rc_main_started),(select (result->>'runId')::uuid from rc_main_started),
  '[{"key":"t2","disposition":"declined"}]'::jsonb)$$),'22023','a declined thread needs a reason');
select is(pg_temp.rc_failure_state($$select public.record_session_review_repair_dispositions(
  (select (result->>'repairId')::uuid from rc_main_started),(select (result->>'runId')::uuid from rc_main_started),
  '[{"key":"t1","disposition":"fixed","reason":"x"}]'::jsonb)$$),'22023','a fixed thread carries no reason');
select is(pg_temp.rc_failure_state($$select public.record_session_review_repair_dispositions(
  (select (result->>'repairId')::uuid from rc_main_started),(select (result->>'runId')::uuid from rc_main_started),
  '[{"key":"t1","disposition":"ignored"}]'::jsonb)$$),'22023','only fixed and declined are dispositions');
select is(public.record_session_review_repair_dispositions(
  (select (result->>'repairId')::uuid from rc_main_started),gen_random_uuid(),
  '[{"key":"t1","disposition":"fixed"}]'::jsonb),0,'only the repair''s own run reports dispositions');
select is(public.record_session_review_repair_dispositions(
  (select (result->>'repairId')::uuid from rc_main_started),(select (result->>'runId')::uuid from rc_main_started),
  '[{"key":"t1","disposition":"fixed"},{"key":"t2","disposition":"declined","reason":"The suggested API does not exist."},{"key":"t9","disposition":"fixed"}]'::jsonb),
  2,'known threads record their disposition; unknown keys are ignored');
select is(public.record_session_review_repair_dispositions(
  (select (result->>'repairId')::uuid from rc_main_started),(select (result->>'runId')::uuid from rc_main_started),
  '[{"key":"t1","disposition":"declined","reason":"changed my mind"}]'::jsonb),0,'a disposition is recorded once');
select ok((
  select bool_and(case d.thread_key
      when 't1' then d.disposition='fixed' and d.reason is null and d.write_back_status='pending'
      when 't2' then d.disposition='declined' and d.reason='The suggested API does not exist.' and d.write_back_status='pending'
      else d.disposition is null and d.write_back_status is null end)
  from public.session_review_thread_dispositions d cross join rc_main_started c
  where d.repair_id=(c.result->>'repairId')::uuid
),'the third thread stays unaddressed');
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,'no write-back while the repair is running');

-- Publication, then write-back only for the exact repaired head -----------------------
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from rc_main_started;
  select (result->>'runId')::uuid into strict started from rc_main_started;
  started := pg_temp.rc_start(repair_job);
  perform pg_temp.rc_publish(repair_job, started, repeat('c',40));
end;
$$;
select is(public.settle_session_review_repairs(),1,'the published comment repair settles');
select is((select outcome from public.session_review_repairs r cross join rc_main_started c
  where r.id=(c.result->>'repairId')::uuid),'completed','the comment repair completed');
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,
  'no write-back before the pull request shows the repaired commit');
select ok((select pg_temp.rc_sync(session_id,7301) from rc_main),'main: the repaired head synchronizes');
savepoint before_rename;
update public.github_repositories set full_name='renamed-org/new-name' where id='12b2c3d4-0001-4000-8000-000000000001';
select is(public.claim_session_review_thread_write_backs()#>>'{0,repositoryFullName}','renamed-org/new-name',
  'a write-back of a renamed repository is claimed with its current name');
rollback to savepoint before_rename;
create temp table rc_claims as select public.claim_session_review_thread_write_backs() as value;
select is((select jsonb_array_length(value) from rc_claims),2,'the fixed and declined threads are claimed');
select ok((select bool_and(item->>'commitSha'=repeat('c',40) and (item->>'prNumber')::integer=7301
    and item->>'threadId' in ('PRRT_bot1','PRRT_bot2') and (item->>'attempt')::integer=1
    and (item->>'lastCommentId')::bigint=(item->>'rootCommentId')::bigint)
  from rc_claims cross join jsonb_array_elements(value) item),'claims name the repaired commit, the pull request, and the watermark');
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,'a leased write-back is not claimed twice');
select is(public.finish_session_review_thread_write_back(
  (select (item->>'id')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot1'),
  gen_random_uuid(),'done',55,true,null),false,'only the lease holder settles a write-back');
select is(pg_temp.rc_failure_state($$select public.finish_session_review_thread_write_back(
  (select (item->>'id')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot2'),
  (select (item->>'claimToken')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot2'),
  'done',56,true,null)$$),'22023','a declined thread is never resolved');
select is(public.finish_session_review_thread_write_back(
  (select (item->>'id')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot1'),
  (select (item->>'claimToken')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot1'),
  'done',55,true,null),true,'the fixed thread is replied to and resolved');
select is(public.finish_session_review_thread_write_back(
  (select (item->>'id')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot2'),
  (select (item->>'claimToken')::uuid from rc_claims cross join jsonb_array_elements(value) item where item->>'threadId'='PRRT_bot2'),
  'retry',56,false,'github_unavailable'),true,'a failed resolve after a reply is retried');
select ok((
  select bool_and(case d.thread_key
      when 't1' then d.write_back_status='done' and d.reply_comment_id=55 and d.resolved_at is not null
        and d.addressed_sha=repeat('c',40)
      when 't2' then d.write_back_status='pending' and d.reply_comment_id=56 and d.resolved_at is null
        and d.write_back_error='github_unavailable' and d.write_back_next_at>clock_timestamp()
      else d.write_back_status is null end)
  from public.session_review_thread_dispositions d cross join rc_main_started c
  where d.repair_id=(c.result->>'repairId')::uuid
),'the reply is kept across a retry so it is never posted twice');
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,'a retry waits for its backoff');

-- A write-back that keeps failing ends as failed after the attempt limit.
do $$
declare claimed jsonb; i integer;
begin
  for i in 1..10 loop
    update public.session_review_thread_dispositions set write_back_next_at=null
      where thread_id='PRRT_bot2' and write_back_status='pending';
    claimed := public.claim_session_review_thread_write_backs();
    exit when jsonb_array_length(claimed)=0;
    perform public.finish_session_review_thread_write_back((claimed->0->>'id')::uuid,
      (claimed->0->>'claimToken')::uuid,'retry',null,false,'github_unavailable');
  end loop;
end;
$$;
select ok((select write_back_status='failed' and write_back_attempts=5 and reply_comment_id=56
  from public.session_review_thread_dispositions where thread_id='PRRT_bot2'),
  'a write-back that keeps failing stops at the attempt limit and is recorded as failed');

-- Combined CI and comment repair ---------------------------------------------------------
create temp table rc_both as select pg_temp.rc_fixture('Combined repair',
  '5e5e0000-0000-4000-8000-0000000000c3',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7302) from rc_both),'both: canonical PR synchronizes');
create temp table rc_both_observation as select pg_temp.rc_refresh((select session_id from rc_both),repeat('b',40),
  array['Unit tests'],'{}'::text[],jsonb_build_array(pg_temp.rc_thread('PRRT_both1',2001,'Bot'))) as observation_id;
create temp table rc_both_started as select pg_temp.rc_repair(session_id,repeat('b',40),
  (select observation_id from rc_both_observation),'ci_failure',
  '[{"kind":"check_run","name":"Unit tests","conclusion":"failure"}]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_both1',2001))) as result from rc_both;
select is((select result->>'outcome' from rc_both_started),'started','failed CI and a bot thread start one repair');
select ok((select r.reason='ci_failure' and jsonb_array_length(r.failed_checks)=1 and jsonb_array_length(r.review_threads)=1
    and (select count(*) from public.agent_jobs j where j.session_id=r.session_id and j.status='queued')=1
  from public.session_review_repairs r cross join rc_both_started c where r.id=(c.result->>'repairId')::uuid),
  'the one repair carries both kinds of evidence');

-- Each included kind needs its own opt-in.
create temp table rc_ci_only as select pg_temp.rc_fixture('CI-only pipeline with a bot thread',
  '5e5e0000-0000-4000-8000-0000000000c2',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7303) from rc_ci_only),'ci-only: canonical PR synchronizes');
create temp table rc_ci_only_observation as select pg_temp.rc_refresh((select session_id from rc_ci_only),repeat('b',40),
  array['Unit tests'],'{}'::text[],jsonb_build_array(pg_temp.rc_thread('PRRT_ci1',3001,'Bot'))) as observation_id;
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_ci_only_observation),
  'ci_failure','[{"kind":"check_run","name":"Unit tests"}]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_ci1',3001)))->>'outcome' from rc_ci_only),'disabled',
  'threads are never included without the comment opt-in');
select is((select pg_temp.rc_repair(session_id,repeat('b',40),(select observation_id from rc_ci_only_observation),
  'ci_failure','[{"kind":"check_run","name":"Unit tests"}]'::jsonb,'[]'::jsonb)->>'outcome' from rc_ci_only),'started',
  'the same head still repairs CI alone');

-- The fence and the per-stage limit are shared with CI repair ----------------------------
create temp table rc_fence as select pg_temp.rc_fixture('Comment repair fence',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7304) from rc_fence),'fence: canonical PR synchronizes');
create temp table rc_fence_started as select pg_temp.rc_repair(session_id,repeat('b',40),
  pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
    jsonb_build_array(pg_temp.rc_thread('PRRT_f1',4001,'Bot'))),'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_f1',4001))) as result from rc_fence;
select is((select result->>'outcome' from rc_fence_started),'started','fence: first comment repair started');
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from rc_fence_started;
  started := pg_temp.rc_start(repair_job);
  -- The agent changed nothing and reported nothing.
  perform pg_temp.rc_publish(repair_job, started, repeat('b',40));
end;
$$;
select ok((select pg_temp.rc_sync(session_id,7304) from rc_fence),'fence: the unchanged head synchronizes');
select is((select pg_temp.rc_repair(session_id,repeat('b',40),
  pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
    jsonb_build_array(pg_temp.rc_thread('PRRT_f1',4001,'Bot'))),'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_f1',4001)))->>'outcome' from rc_fence),'skipped',
  'a thread left unaddressed on an unchanged head goes to the human');
select ok((select s.phase_status='awaiting_review'
    and sync.review_hold_blockers @> '[{"code":"automatic_repair_already_attempted","class":"human_only"}]'::jsonb
  from rc_fence f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'the fenced head opens human review with the reason recorded');
select is(public.settle_session_review_repairs(),1,
  'the unchanged-head repair settles; repairs with queued runs wait');

-- Write-back never runs for a head that is no longer current ---------------------------
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from rc_both_started;
  started := (select (result->>'runId')::uuid from rc_both_started);
  started := pg_temp.rc_start(repair_job);
  perform public.record_session_review_repair_dispositions((select (result->>'repairId')::uuid from rc_both_started),
    started,'[{"key":"t1","disposition":"fixed"}]'::jsonb);
  perform pg_temp.rc_publish(repair_job, started, repeat('c',40));
end;
$$;
select is(public.settle_session_review_repairs(),1,'the combined repair settles');
-- A person approves nothing yet, but a newer run replaces the repaired head.
do $$
declare fixture_session uuid; batch record; started uuid;
begin
  select session_id into strict fixture_session from rc_both;
  select * into strict batch from public.sessions s
    cross join lateral public.enqueue_session_job_with_run(s.id,s.workspace_id,s.current_stage_id,
      'c1b2c3d4-0001-4000-8000-000000000001','manual_retry','codex','gpt-5.5','project') receipt
    where s.id=fixture_session;
  started := pg_temp.rc_start(batch.job_id);
  perform pg_temp.rc_publish(batch.job_id, started, repeat('e',40));
end;
$$;
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,'a superseded repaired head is never written back');
select ok((select d.write_back_status='skipped' and d.write_back_error='head_superseded'
  from public.session_review_thread_dispositions d where d.thread_id='PRRT_both1'),
  'the superseded write-back is recorded as skipped');

-- A repair whose run never published skips its write-backs -----------------------------
create temp table rc_fail as select pg_temp.rc_fixture('Comment repair fails',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7305) from rc_fail),'fail: canonical PR synchronizes');
create temp table rc_fail_started as select pg_temp.rc_repair(session_id,repeat('b',40),
  pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
    jsonb_build_array(pg_temp.rc_thread('PRRT_x1',5001,'Bot'))),'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_x1',5001))) as result from rc_fail;
do $$
declare repair_job uuid; started uuid;
begin
  select (result->>'jobId')::uuid into strict repair_job from rc_fail_started;
  started := pg_temp.rc_start(repair_job);
  perform public.record_session_review_repair_dispositions((select (result->>'repairId')::uuid from rc_fail_started),
    started,'[{"key":"t1","disposition":"fixed"}]'::jsonb);
  perform public.fail_session_job_attempt(repair_job,
    (select attempt_count from public.agent_jobs where id=repair_job),'Agent crashed',false,0,started);
end;
$$;
select is(public.settle_session_review_repairs(),1,'the failed comment repair settles');
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,'an unpublished fix is never written back');
select ok((select d.write_back_status='skipped' and d.write_back_error='repair_not_published'
  from public.session_review_thread_dispositions d where d.thread_id='PRRT_x1'),
  'the unpublished write-back is recorded as skipped');

-- A retried attempt of the repair's job reports for itself ----------------------------
create temp table rc_retry as select pg_temp.rc_fixture('Comment repair retries',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7312) from rc_retry),'retry: canonical PR synchronizes');
create temp table rc_retry_started as select pg_temp.rc_repair(session_id,repeat('b',40),
  pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
    jsonb_build_array(pg_temp.rc_thread('PRRT_r1',6001,'Bot'),pg_temp.rc_thread('PRRT_r2',6002,'Bot'))),
  'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_r1',6001),pg_temp.rc_ref('t2','PRRT_r2',6002))) as result from rc_retry;
create temp table rc_retry_runs(repair_id uuid, job_id uuid, first_run uuid, second_run uuid);
do $$
declare repair_job uuid; repair uuid; first_run uuid; second_run uuid;
begin
  select (result->>'jobId')::uuid,(result->>'repairId')::uuid into strict repair_job,repair from rc_retry_started;
  first_run := pg_temp.rc_start(repair_job);
  perform public.record_session_review_repair_dispositions(repair,first_run,
    '[{"key":"t1","disposition":"fixed"},{"key":"t2","disposition":"fixed"}]'::jsonb);
  perform public.fail_session_job_attempt(repair_job,
    (select attempt_count from public.agent_jobs where id=repair_job),'Provider unavailable',true,3,first_run);
  -- This file runs in one transaction, so the first attempt's report is moved
  -- to before the retry starts, where a real one always is.
  update public.session_review_thread_dispositions set recorded_at=recorded_at - interval '1 hour'
    where repair_id=repair;
  second_run := pg_temp.rc_start(repair_job);
  insert into rc_retry_runs values(repair,repair_job,first_run,second_run);
end;
$$;
select isnt((select second_run from rc_retry_runs),(select first_run from rc_retry_runs),
  'a retried attempt of the repair job has a new run');
select is((select run_id from public.session_review_repairs r join rc_retry_runs c on c.repair_id=r.id),
  (select first_run from rc_retry_runs),'the repair still names its first run');
select is((select public.record_session_review_repair_dispositions(repair_id,first_run,
  '[{"key":"t1","disposition":"declined","reason":"Too late."}]'::jsonb) from rc_retry_runs),0,
  'an attempt that lost the repair job no longer reports');
select is((select count(*) from public.session_review_thread_dispositions d join rc_retry_runs c on c.repair_id=d.repair_id
  where d.disposition='fixed'),2::bigint,'a refused report changes nothing');
select is((select public.record_session_review_repair_dispositions(repair_id,second_run,
  '[{"key":"t1","disposition":"declined","reason":"The suggestion breaks the public API."}]'::jsonb) from rc_retry_runs),1,
  'the retried attempt that owns the repair job reports');
select ok((select d.disposition='declined' and d.reason='The suggestion breaks the public API.'
    and d.write_back_status='pending'
  from public.session_review_thread_dispositions d join rc_retry_runs c on c.repair_id=d.repair_id where d.thread_key='t1'),
  'the retried attempt''s report replaces the earlier attempt''s');
select ok((select d.disposition is null and d.recorded_at is null and d.write_back_status is null
  from public.session_review_thread_dispositions d join rc_retry_runs c on c.repair_id=d.repair_id where d.thread_key='t2'),
  'a thread only the discarded attempt reported is unaddressed again');
select is((select public.record_session_review_repair_dispositions(repair_id,second_run,
  '[{"key":"t1","disposition":"fixed"},{"key":"t2","disposition":"fixed"}]'::jsonb) from rc_retry_runs),1,
  'the same attempt still records each thread once');
do $$
declare target record;
begin
  select * into strict target from rc_retry_runs;
  perform pg_temp.rc_publish(target.job_id,target.second_run,repeat('d',40));
end;
$$;
select is(public.settle_session_review_repairs(),1,'the retried comment repair settles');
select is((select outcome from public.session_review_repairs r join rc_retry_runs c on c.repair_id=r.id),
  'completed','the retried comment repair completed');

-- A discarded attempt's report is never written back --------------------------------
create temp table rc_stale as select pg_temp.rc_fixture('Comment repair retries without a report',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7313) from rc_stale),'stale: canonical PR synchronizes');
create temp table rc_stale_started as select pg_temp.rc_repair(session_id,repeat('b',40),
  pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
    jsonb_build_array(pg_temp.rc_thread('PRRT_q1',6101,'Bot'),pg_temp.rc_thread('PRRT_q2',6102,'Bot'))),
  'review_comments','[]'::jsonb,
  jsonb_build_array(pg_temp.rc_ref('t1','PRRT_q1',6101),pg_temp.rc_ref('t2','PRRT_q2',6102))) as result from rc_stale;
do $$
declare repair_job uuid; repair uuid; first_run uuid; second_run uuid;
begin
  select (result->>'jobId')::uuid,(result->>'repairId')::uuid into strict repair_job,repair from rc_stale_started;
  first_run := pg_temp.rc_start(repair_job);
  perform public.record_session_review_repair_dispositions(repair,first_run,
    '[{"key":"t1","disposition":"fixed"},{"key":"t2","disposition":"fixed"}]'::jsonb);
  perform public.fail_session_job_attempt(repair_job,
    (select attempt_count from public.agent_jobs where id=repair_job),'Worker lost',true,3,first_run);
  update public.session_review_thread_dispositions set recorded_at=recorded_at - interval '1 hour'
    where repair_id=repair;
  second_run := pg_temp.rc_start(repair_job);
  -- The retried attempt reported on no thread: the worker records an empty report.
  if public.record_session_review_repair_dispositions(repair,second_run,'[]'::jsonb) <> 0 then
    raise exception 'An empty report records nothing.';
  end if;
  -- Had that empty report never reached the database, the old row would remain.
  update public.session_review_thread_dispositions set disposition='fixed',
    recorded_at=clock_timestamp() - interval '1 hour',write_back_status='pending'
    where repair_id=repair and thread_key='t2';
  perform pg_temp.rc_publish(repair_job,second_run,repeat('e',40));
end;
$$;
select ok((select d.disposition is null and d.write_back_status is null
  from public.session_review_thread_dispositions d where d.thread_id='PRRT_q1'),
  'an empty report from the owning attempt withdraws the discarded attempt''s report');
select is(public.settle_session_review_repairs(),1,'the retried repair without a report settles');
select is(public.claim_session_review_thread_write_backs(),'[]'::jsonb,
  'a report recorded before the publishing attempt started is never leased');
select ok((select d.disposition is null and d.recorded_at is null and d.write_back_status is null
    and d.write_back_attempts=0
  from public.session_review_thread_dispositions d where d.thread_id='PRRT_q2'),
  'the discarded attempt''s report is withdrawn, leaving the thread unaddressed');

-- Session-scoped reads ----------------------------------------------------------------
select is(pg_temp.rc_member_rows('public.session_review_thread_dispositions',(select session_id from rc_main),
  'c1b2c3d4-0002-4000-8000-000000000002'),3::bigint,'a member with access to the session''s factory reads its dispositions');
update public.factory_members set revoked_at=now()
  where member_id='c1b2c3d4-0002-4000-8000-000000000002'
    and factory_id=(select factory_id from public.sessions where id=(select session_id from rc_main));
select is(pg_temp.rc_member_rows('public.session_review_thread_dispositions',(select session_id from rc_main),
  'c1b2c3d4-0002-4000-8000-000000000002'),0::bigint,'a member without access to the session''s factory reads none');
select is(pg_temp.rc_member_rows('public.session_review_thread_dispositions',(select session_id from rc_main),
  'c1b2c3d4-0001-4000-8000-000000000001'),3::bigint,'the workspace owner still reads the dispositions');

-- Settling is per row: one failing repair never blocks the batch ---------------------
create temp table rc_settle_a as select pg_temp.rc_fixture('Settle survives a bad row A',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
create temp table rc_settle_b as select pg_temp.rc_fixture('Settle survives a bad row B',
  '5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40)) as session_id;
select ok((select pg_temp.rc_sync(session_id,7306) from rc_settle_a) and (select pg_temp.rc_sync(session_id,7307) from rc_settle_b),
  'settle: both PRs synchronize');
create temp table rc_settle_started as
  select 'a' as label, pg_temp.rc_repair(session_id,repeat('b',40),
    pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
      jsonb_build_array(pg_temp.rc_thread('PRRT_sa',6001,'Bot'))),'review_comments','[]'::jsonb,
    jsonb_build_array(pg_temp.rc_ref('t1','PRRT_sa',6001))) as result from rc_settle_a
  union all
  select 'b', pg_temp.rc_repair(session_id,repeat('b',40),
    pg_temp.rc_refresh(session_id,repeat('b',40),'{}'::text[],'{}'::text[],
      jsonb_build_array(pg_temp.rc_thread('PRRT_sb',6002,'Bot'))),'review_comments','[]'::jsonb,
    jsonb_build_array(pg_temp.rc_ref('t1','PRRT_sb',6002))) from rc_settle_b;
select is((select count(*) from rc_settle_started where result->>'outcome'='started'),2::bigint,'settle: two repairs started');
do $$
declare row record; started uuid;
begin
  for row in select (result->>'jobId')::uuid as job_id from rc_settle_started order by label loop
    started := pg_temp.rc_start(row.job_id);
    perform public.fail_session_job_attempt(row.job_id,
      (select attempt_count from public.agent_jobs where id=row.job_id),'Agent crashed',false,0,started);
  end loop;
end;
$$;
-- Make settling the first (older) repair fail inside its own work.
create function pg_temp.rc_explode() returns trigger language plpgsql as $$
begin
  if new.id = (select (result->>'repairId')::uuid from rc_settle_started where label='a') then
    raise exception 'Injected settle failure' using errcode='P0001';
  end if;
  return new;
end;
$$;
create trigger rc_explode before update on public.session_review_repairs
  for each row execute function pg_temp.rc_explode();
select is(public.settle_session_review_repairs(),1,'a failing row does not abort the rest of the batch');
select ok((
  select a.outcome='started' and b.outcome='run_failed'
    and sa.phase_status='rejected' and sb.phase_status='awaiting_review'
  from rc_settle_started ca join public.session_review_repairs a on a.id=(ca.result->>'repairId')::uuid
  join public.sessions sa on sa.id=a.session_id
  cross join rc_settle_started cb join public.session_review_repairs b on b.id=(cb.result->>'repairId')::uuid
  join public.sessions sb on sb.id=b.session_id
  where ca.label='a' and cb.label='b'
),'the failing row is rolled back to its savepoint and stays started; the other settles');
drop trigger rc_explode on public.session_review_repairs;
select is(public.settle_session_review_repairs(),1,'the bad row settles on a later tick once it can');

-- Write-backs waiting for a pull request sync never starve ready ones ---------------
-- A published comment repair with one `fixed` thread. `synced` decides whether
-- the pull request already shows the repaired commit.
create function pg_temp.rc_published(label text, pr integer, thread text, root_id bigint, synced boolean)
returns uuid language plpgsql as $$
declare fixture uuid; started_result jsonb; repair_job uuid; started uuid;
begin
  fixture := pg_temp.rc_fixture(label,'5e5e0000-0000-4000-8000-0000000000c1',repeat('b',40));
  perform pg_temp.rc_sync(fixture,pr);
  started_result := pg_temp.rc_repair(fixture,repeat('b',40),
    pg_temp.rc_refresh(fixture,repeat('b',40),'{}'::text[],'{}'::text[],
      jsonb_build_array(pg_temp.rc_thread(thread,root_id,'Bot'))),'review_comments','[]'::jsonb,
    jsonb_build_array(pg_temp.rc_ref('t1',thread,root_id)));
  if started_result->>'outcome' <> 'started' then raise exception 'Expected a started repair: %', started_result; end if;
  repair_job := (started_result->>'jobId')::uuid;
  started := pg_temp.rc_start(repair_job);
  perform public.record_session_review_repair_dispositions((started_result->>'repairId')::uuid,started,
    '[{"key":"t1","disposition":"fixed"}]'::jsonb);
  perform pg_temp.rc_publish(repair_job,started,repeat('c',40));
  perform public.settle_session_review_repairs();
  if synced then perform pg_temp.rc_sync(fixture,pr); end if;
  return fixture;
end;
$$;
create temp table rc_waiting as select pg_temp.rc_published('Write-back waits for sync',7308,'PRRT_wait',7001,false)
  as session_id;
create temp table rc_ready as select pg_temp.rc_published('Write-back is ready',7309,'PRRT_ready',7002,true)
  as session_id;
-- The waiting write-back is the oldest pending row.
update public.session_review_thread_dispositions set updated_at=clock_timestamp()-interval '1 hour'
  where thread_id='PRRT_wait';
create temp table rc_small_batch as select public.claim_session_review_thread_write_backs(1) as value;
select is((select jsonb_agg(item->>'threadId') from rc_small_batch cross join jsonb_array_elements(value) item),
  '["PRRT_ready"]'::jsonb,'a write-back waiting for its pull request does not starve a ready one');
select ok((select write_back_status='pending' and write_back_attempts=0
  from public.session_review_thread_dispositions where thread_id='PRRT_wait'),
  'the waiting write-back stays pending without spending an attempt');

-- A fixed thread with a comment newer than the watermark is replied to, not resolved.
create temp table rc_newer as select pg_temp.rc_published('Newer comment after repair',7310,'PRRT_newer',7003,true)
  as session_id;
create temp table rc_newer_claim as select item from jsonb_array_elements(public.claim_session_review_thread_write_backs(50)) item
  where item->>'threadId'='PRRT_newer';
select is(public.finish_session_review_thread_write_back((select (item->>'id')::uuid from rc_newer_claim),
  (select (item->>'claimToken')::uuid from rc_newer_claim),'done',77,false,'thread_has_newer_comments'),true,
  'a reply that leaves the thread open settles as done');
select ok((select write_back_status='done' and write_back_error='thread_has_newer_comments'
    and reply_comment_id=77 and resolved_at is null
  from public.session_review_thread_dispositions where thread_id='PRRT_newer'),
  'the write-back records why the fixed thread was left open');

-- A drain that cannot finish inside its lease hands the write-back back unspent.
create temp table rc_release as select pg_temp.rc_published('Released write-back',7311,'PRRT_release',7004,true)
  as session_id;
create temp table rc_release_claim as select item from jsonb_array_elements(public.claim_session_review_thread_write_backs(50)) item
  where item->>'threadId'='PRRT_release';
select is(public.finish_session_review_thread_write_back((select (item->>'id')::uuid from rc_release_claim),
  (select (item->>'claimToken')::uuid from rc_release_claim),'released'),true,'a drain releases a lease it cannot use');
select ok((select write_back_status='pending' and write_back_attempts=0 and write_back_claim_token is null
    and write_back_next_at is null and write_back_error is null
  from public.session_review_thread_dispositions where thread_id='PRRT_release'),
  'a released write-back is pending again without a spent attempt');
select is((select count(*) from jsonb_array_elements(public.claim_session_review_thread_write_backs(50)) item
  where item->>'threadId'='PRRT_release'),1::bigint,'a released write-back is claimed again at once');
select is(public.finish_session_review_thread_write_back((select (item->>'id')::uuid from rc_release_claim),
  (select (item->>'claimToken')::uuid from rc_release_claim),'done',78,true,null),false,
  'a drain that lost its lease cannot settle over the new claimant');

-- A lease that is never settled cannot be claimed forever ------------------------------
do $$
declare claimed jsonb; i integer;
begin
  for i in 1..10 loop
    -- The worker took the lease and never came back.
    update public.session_review_thread_dispositions set write_back_claimed_until=clock_timestamp()-interval '1 second'
      where thread_id='PRRT_ready' and write_back_claim_token is not null;
    claimed := public.claim_session_review_thread_write_backs();
    exit when not exists (select 1 from jsonb_array_elements(claimed) item where item->>'threadId'='PRRT_ready');
  end loop;
end;
$$;
select ok((select write_back_status='failed' and write_back_error='write_back_attempts_exhausted'
    and write_back_attempts=5 and write_back_claim_token is null
  from public.session_review_thread_dispositions where thread_id='PRRT_ready'),
  'an abandoned lease is claimed at most the attempt limit, then recorded as failed');

select * from finish();
rollback;
