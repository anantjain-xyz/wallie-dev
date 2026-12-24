-- A Linear Rework restarts sessions.rejection_count at 0 and keeps the earlier
-- review cycle's immutable feedback batches, so batches of different cycles can
-- share a rejection_count. Retry Run binds only feedback of the current cycle.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';
set local request.jwt.claim.sub='a1b2c3d4-0001-4000-8000-000000000001';
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0)
from public.sessions where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);
create temp table p as with i as (insert into public.pipelines(workspace_id,name)
  values('b1b2c3d4-0001-4000-8000-000000000001','Retry feedback after rework') returning id) select id from i;
insert into public.pipeline_stages(pipeline_id,workspace_id,position,slug,name,prompt_template_md,anyone_can_approve)
select id,'b1b2c3d4-0001-4000-8000-000000000001'::uuid,1,'build','Build','Build',true from p;
create function pg_temp.lifecycle_start(target_job uuid,attempt integer default 1,observed_sha text default null,bind_input boolean default true)
returns uuid language plpgsql as $$
declare owner public.sessions; selected_input public.session_job_git_inputs; started uuid;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  update public.agent_jobs set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()), status='running',attempt_count=attempt where id=target_job;
  started:=public.start_session_job_attempt(target_job,attempt,owner.current_stage_id,owner.current_artifact_version,
    'codex','gpt-5.5','project','wallie/lifecycle-'||target_job::text||'-'||attempt::text);
  select * into selected_input from public.session_job_git_inputs where job_id=target_job;
  if bind_input then
    perform public.pin_session_job_git_input(target_job,attempt,started,
      '12b2c3d4-0001-4000-8000-000000000001',coalesce(selected_input.base_branch,'main'),
      coalesce(observed_sha,selected_input.input_sha,repeat('a',40)));
  end if;
  return started;
end;
$$;
create function pg_temp.lifecycle_publish(target_job uuid,target_run uuid,output_sha text,artifact_md text default 'Reviewed source')
returns uuid language plpgsql as $$
declare owner public.sessions; selected_input public.session_job_git_inputs; claim uuid; retained text;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  select * into strict selected_input from public.session_job_git_inputs where job_id=target_job;
  if not public.prepare_run_source_and_checkpoint_publication(target_run,selected_input.repository_id,
    selected_input.base_branch,selected_input.input_sha,output_sha,'',
    case when selected_input.input_sha<>output_sha then encode(extensions.digest('lifecycle source'::bytea,'sha256'),'hex') else '' end,
    case when selected_input.input_sha<>output_sha then encode('lifecycle source'::bytea,'base64') else '' end,
    owner.current_artifact_version,artifact_md) then raise exception 'Lifecycle source preparation failed'; end if;
  claim:=public.claim_session_checkpoint_publication(target_run);
  select retained_ref into retained from public.session_checkpoint_publications where run_id=target_run;
  if claim is null or not public.adopt_session_checkpoint_publication(target_run,claim,retained,
    case when retained is not null then output_sha end) then raise exception 'Lifecycle adoption failed'; end if;
  return (select current_artifact_id from public.sessions where id=owner.id);
end;
$$;
create temp table cycles(label text primary key,session_id uuid,job_id uuid,run_id uuid);
create function pg_temp.start_cycles(target_label text,issue text) returns void language sql as $$
  insert into cycles select target_label,created.session_id,created.job_id,pg_temp.lifecycle_start(created.job_id)
  from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    'Retry feedback '||target_label,'Retain reviewed source','codex','gpt-5.5',issue,null,
    '12b2c3d4-0001-4000-8000-000000000001',(select id from p)) created $$;
create function pg_temp.publish(target_label text,output_sha text) returns uuid language sql as $$
  select pg_temp.lifecycle_publish(job_id,run_id,output_sha) from cycles where label=target_label $$;
-- Moves the fixture to the job a review or routing action just queued.
create function pg_temp.follow(target_label text,target_job uuid) returns void language sql as $$
  update cycles set job_id=target_job,run_id=pg_temp.lifecycle_start(target_job) where label=target_label $$;
create function pg_temp.request_changes(target_label text,note text) returns jsonb language sql as $$
  select to_jsonb(r) from public.sessions s cross join lateral public.submit_session_follow_up_once(
    p_session_id=>s.id,p_workspace_id=>s.workspace_id,p_artifact_version=>s.current_artifact_version,
    p_factory_id=>s.factory_id,p_expected_stage_id=>s.current_stage_id,p_expected_artifact_id=>s.current_artifact_id,
    p_expected_review_revision=>s.artifact_review_revision,p_request_id=>gen_random_uuid(),
    p_selected_thread_ids=>'{}'::uuid[],p_feedback_text=>note,p_agent_model_provider=>'codex',
    p_agent_model_name=>'gpt-5.5',p_run_type=>'project',
    p_requested_by_member_id=>'c1b2c3d4-0001-4000-8000-000000000001') r
  where s.id=(select session_id from cycles where label=target_label) $$;
-- A reject without a feedback submission stores the note but no batch.
create function pg_temp.request_changes_without_batch(target_label text,note text) returns jsonb language sql as $$
  select to_jsonb(r) from public.sessions s cross join lateral public.submit_session_follow_up_once(
    p_session_id=>s.id,p_workspace_id=>s.workspace_id,p_artifact_version=>s.current_artifact_version,
    p_factory_id=>s.factory_id,p_expected_stage_id=>s.current_stage_id,p_expected_artifact_id=>s.current_artifact_id,
    p_feedback_text=>note,p_agent_model_provider=>'codex',p_agent_model_name=>'gpt-5.5',p_run_type=>'project',
    p_requested_by_member_id=>'c1b2c3d4-0001-4000-8000-000000000001') r
  where s.id=(select session_id from cycles where label=target_label) $$;
create function pg_temp.rework(target_label text) returns table(outcome text,job_id uuid) language sql as $$
  select t.outcome,t.job_id from public.sessions s cross join lateral public.apply_linear_session_transition(
    s.id,s.workspace_id,s.linear_issue_id,s.updated_at,
    (select updated_at from public.workspace_linear_routing where workspace_id=s.workspace_id),
    'span-rework',now()+interval '1 second','state-rework',now()+interval '1 second','Rework','codex','gpt-5.5','project') t
  where s.id=(select session_id from cycles where label=target_label) $$;
-- Fails the current run for good, then queues Retry Run.
create function pg_temp.fail_and_retry(target_label text) returns uuid language plpgsql as $$
declare fixture cycles; queued uuid;
begin
  select * into strict fixture from cycles where label=target_label;
  if public.fail_session_job_attempt(fixture.job_id,1,'Agent failed',false,1,fixture.run_id)<>'error' then
    raise exception 'The revision run did not fail terminally'; end if;
  select q.job_id into strict queued from public.sessions s cross join lateral public.enqueue_session_retry_with_checkpoint(
    s.id,s.workspace_id,s.current_stage_id,'c1b2c3d4-0001-4000-8000-000000000001',fixture.run_id,'codex','gpt-5.5','project') q
    where s.id=fixture.session_id;
  return queued;
end;
$$;
create function pg_temp.bound_feedback(target_job uuid) returns text language sql as $$
  select b.whole_stage_feedback from public.artifact_feedback_batch_jobs j
  join public.artifact_feedback_batches b on b.id=j.batch_id where j.job_id=target_job $$;

-- Both cycles submit a batch.
select pg_temp.start_cycles('batched','RETRY-FEEDBACK-1');
select pg_temp.publish('batched',repeat('b',40));
select pg_temp.follow('batched',(pg_temp.request_changes('batched','First cycle feedback')->>'job_id')::uuid);
select pg_temp.publish('batched',repeat('c',40));
create temp table batched_rework as select * from pg_temp.rework('batched');
select is((select outcome from batched_rework),'routed','Linear Rework re-runs the stage');
select pg_temp.follow('batched',(select job_id from batched_rework));
select pg_temp.publish('batched',repeat('d',40));
select pg_temp.follow('batched',(pg_temp.request_changes('batched','Second cycle feedback')->>'job_id')::uuid);
select is((select string_agg(artifact_version||':'||rejection_count,',' order by artifact_version)
  from public.artifact_feedback_batches where session_id=(select session_id from cycles where label='batched')),
  '1:1,3:1','both cycles recorded the same rejection count');
create temp table batched_retry as select pg_temp.fail_and_retry('batched') as job_id;
select lives_ok($q$select pg_temp.lifecycle_start((select job_id from batched_retry))$q$,
  'Retry Run starts after a rejection in a later review cycle');
select is(pg_temp.bound_feedback((select job_id from batched_retry)),'Second cycle feedback',
  'the retried run consumes the feedback of the current cycle');

-- The later cycle's rejection has no batch: its note reaches the run through
-- session_artifact_feedback, so the earlier cycle's batch must stay unbound.
select pg_temp.start_cycles('unbatched','RETRY-FEEDBACK-2');
select pg_temp.publish('unbatched',repeat('b',40));
select pg_temp.follow('unbatched',(pg_temp.request_changes('unbatched','First cycle feedback')->>'job_id')::uuid);
select pg_temp.publish('unbatched',repeat('c',40));
create temp table unbatched_rework as select * from pg_temp.rework('unbatched');
select pg_temp.follow('unbatched',(select job_id from unbatched_rework));
select pg_temp.publish('unbatched',repeat('d',40));
select pg_temp.follow('unbatched',(pg_temp.request_changes_without_batch('unbatched','Second cycle feedback')->>'job_id')::uuid);
create temp table unbatched_retry as select pg_temp.fail_and_retry('unbatched') as job_id;
select lives_ok($q$select pg_temp.lifecycle_start((select job_id from unbatched_retry))$q$,
  'Retry Run starts after a later rejection without a batch');
select is(pg_temp.bound_feedback((select job_id from unbatched_retry)),null::text,
  'feedback from before the Rework is not bound to the retried run');
select is((select string_agg(feedback_text,',') from public.session_artifact_feedback
  where session_id=(select session_id from cycles where label='unbatched')),'Second cycle feedback',
  'the current cycle''s note stays available to the retried run');
select * from finish();
rollback;
