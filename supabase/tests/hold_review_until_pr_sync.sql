begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

-- Ensure continuity release control is enabled for this transactional test.
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for pending PR review gate tests');
  end if;
end;
$$;

insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0)
from public.sessions where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

create function pg_temp.gate_start(target_job uuid)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; started uuid;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  update public.agent_jobs
    set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
        status='running', attempt_count=1
    where id=target_job;
  started:=public.start_session_job_attempt(target_job,1,owner.current_stage_id,owner.current_artifact_version,
    'codex','gpt-5.5','project','wallie/pr-gate-'||target_job::text);
  select * into selected from public.session_job_git_inputs where job_id=target_job;
  perform public.pin_session_job_git_input(target_job,1,started,'12b2c3d4-0001-4000-8000-000000000001',
    coalesce(selected.base_branch,'main'),coalesce(selected.input_sha,repeat('a',40)));
  return started;
end;
$$;

create function pg_temp.gate_publish_as_service_role(target_job uuid, target_run uuid, output_sha text)
returns uuid language plpgsql as $$
declare owner public.sessions; selected public.session_job_git_inputs; claim uuid; retained text; adopted boolean;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id=s.id where j.id=target_job;
  select * into strict selected from public.session_job_git_inputs where job_id=target_job;
  if not public.prepare_run_source_and_checkpoint_publication(target_run,selected.repository_id,
    selected.base_branch,selected.input_sha,output_sha,'',
    case when selected.input_sha<>output_sha then encode(extensions.digest(('gate-'||target_run::text)::bytea,'sha256'),'hex') else '' end,
    case when selected.input_sha<>output_sha then encode(('gate-'||target_run::text)::bytea,'base64') else '' end,
    owner.current_artifact_version,'Review artifact for '||target_run::text) then
    raise exception 'Checkpoint preparation failed';
  end if;
  claim:=public.claim_session_checkpoint_publication(target_run);
  select retained_ref into retained from public.session_checkpoint_publications where run_id=target_run;
  -- Run adoption under service_role so the runtime pending-review gate activates
  -- exactly as it does through the Supabase API.
  set local role service_role;
  adopted:=public.adopt_session_checkpoint_publication(target_run,claim,retained,
    case when retained is not null then output_sha end);
  reset role;
  if claim is null or not adopted then raise exception 'Checkpoint adoption failed'; end if;
  return target_run;
end;
$$;

create function pg_temp.gate_fixture(label text, output_sha text)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Gate review until PR sync','codex','gpt-5.5',null,null,'12b2c3d4-0001-4000-8000-000000000001',null);
  started:=pg_temp.gate_start(fixture.job_id);
  perform pg_temp.gate_publish_as_service_role(fixture.job_id,started,output_sha);
  return fixture.session_id;
end;
$$;

create function pg_temp.gate_claim(target_session uuid)
returns public.session_pr_operations language plpgsql as $$
declare claim uuid; packet public.session_pr_operations;
begin
  claim:=public.claim_session_pr_sync(target_session);
  if claim is null then raise exception 'Expected canonical PR claim for %', target_session; end if;
  select * into strict packet from public.session_pr_operations where claim_id=claim;
  return packet;
end;
$$;

create function pg_temp.gate_finish(target_operation uuid, captured_claim uuid, pr_num integer)
returns boolean language plpgsql as $$
declare observation uuid; packet public.session_pr_operations; pr_url text;
begin
  select * into strict packet from public.session_pr_operations where id=target_operation;
  select 'https://github.com/'||repository_full_name||'/pull/'||pr_num::text into strict pr_url
  from public.session_pr_epochs where id=packet.epoch_id;
  observation:=public.begin_session_pr_sync_observation(packet.id,captured_claim,pr_num,pr_url);
  return public.finish_session_pr_sync(packet.id,captured_claim,
    packet.desired_sha,packet.desired_fence_sha,pr_num,pr_url,'open',true,
    packet.desired_sha,clock_timestamp(),observation);
end;
$$;

-- 1. Initial no-code stage (no inherited input_ref) transitions immediately.
create temp table no_code_session as
  select pg_temp.gate_fixture('Initial no-code stage', repeat('a',40)) as session_id;
select ok((
  select s.phase_status = 'awaiting_review'
    and sync.status = 'not_needed'
    and sync.pending_review_artifact_id is null
    and exists (
      select 1 from public.session_conversation_messages m
      where m.session_id = s.id and m.kind = 'review_ready' and m.artifact_id = s.current_artifact_id
    )
  from no_code_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'initial no-code stage with no inherited input_ref transitions to awaiting_review immediately');

-- 2. Code-producing stage stays in_progress with pending-review gate until PR sync finishes.
create temp table code_session as
  select pg_temp.gate_fixture('Code-producing stage', repeat('b',40)) as session_id;
select ok((
  select s.phase_status = 'in_progress'
    and sync.status = 'pending'
    and sync.pending_review_artifact_id = s.current_artifact_id
    and sync.pending_review_run_id is not null
    and sync.pending_review_since is not null
    and not exists (
      select 1 from public.session_conversation_messages m
      where m.session_id = s.id and m.kind = 'review_ready' and m.artifact_id = s.current_artifact_id
    )
  from code_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'code-producing checkpoint adoption keeps session in_progress and records pending-review gate');

create temp table code_op as select * from pg_temp.gate_claim((select session_id from code_session));
select ok((select pg_temp.gate_finish(id, claim_id, 9101) from code_op),
  'finish_session_pr_sync accepts canonical PR receipt');
select ok((
  select s.phase_status = 'awaiting_review'
    and sync.status = 'synced'
    and sync.pending_review_artifact_id is null
    and sync.pending_review_run_id is null
    and sync.pending_review_since is null
    and exists (
      select 1 from public.session_pull_requests pr
      where pr.session_id = s.id and pr.pull_request_number = 9101
    )
    and exists (
      select 1 from public.session_conversation_messages m
      where m.session_id = s.id and m.kind = 'review_ready' and m.artifact_id = s.current_artifact_id
    )
  from code_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'finish_session_pr_sync promotes session to awaiting_review and appends review_ready in the same transaction');

-- 3. No-code successor stage with inherited input_ref still waits for PR sync.
create temp table inherited_revision as
  select r.job_id from public.sessions s
  cross join lateral public.reject_session_stage(
    s.id, s.workspace_id, s.current_artifact_version, 'Text-only follow-up',
    'codex', 'gpt-5.5', s.current_stage_id, s.current_artifact_id, 'project',
    'c1b2c3d4-0001-4000-8000-000000000001'
  ) r
  where s.id = (select session_id from code_session);
do $$
declare next_job uuid; started uuid;
begin
  select job_id into strict next_job from inherited_revision;
  started := pg_temp.gate_start(next_job);
  perform pg_temp.gate_publish_as_service_role(next_job, started, repeat('b',40));
end;
$$;
select ok((
  select s.phase_status = 'in_progress'
    and sync.status = 'pending'
    and sync.pending_review_artifact_id = s.current_artifact_id
  from code_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'no-code successor with inherited code input_ref stays in_progress until PR sync settles');

-- 4. Older operation terminal failure at attempt 5 does NOT promote a newer artifact's pending review.
create temp table stale_op_session as
  select pg_temp.gate_fixture('Stale terminal failure guard', repeat('c',40)) as session_id;
create temp table stale_op as select * from pg_temp.gate_claim((select session_id from stale_op_session));
-- Fail op1 through attempt 4 (non-terminal) so it remains pending on generation 1.
update public.session_pr_operations set attempt_count = 4 where id = (select id from stale_op);
select ok((select public.fail_session_pr_sync(id, claim_id, 'github_rate_limited', false, false) from stale_op),
  'fourth failure keeps generation 1 operation pending');
-- Expire generation 1 gate via the 5-minute fallback so we can reject and produce generation 2
-- while generation 1 operation is still pending on the epoch.
update public.session_pr_sync
  set pending_review_since = clock_timestamp() - interval '6 minutes'
  where session_id = (select session_id from stale_op_session);
select is(public.release_expired_pending_pr_reviews(), 1,
  'expiry sweep releases the single expired pending gate');
create temp table stale_op_rev2 as
  select r.job_id from public.sessions s
  cross join lateral public.reject_session_stage(
    s.id, s.workspace_id, s.current_artifact_version, 'New revision while older op pending',
    'codex', 'gpt-5.5', s.current_stage_id, s.current_artifact_id, 'project',
    'c1b2c3d4-0001-4000-8000-000000000001'
  ) r
  where s.id = (select session_id from stale_op_session);
do $$
declare rev_job uuid; started uuid;
begin
  select job_id into strict rev_job from stale_op_rev2;
  started := pg_temp.gate_start(rev_job);
  perform pg_temp.gate_publish_as_service_role(rev_job, started, repeat('d',40));
end;
$$;
-- Make the older generation-1 operation immediately claimable again and reclaim it (attempt 5).
update public.session_pr_operations set next_attempt_at = clock_timestamp() - interval '1 second'
  where id = (select id from stale_op);
create temp table stale_op_reclaimed as
  select * from pg_temp.gate_claim((select session_id from stale_op_session));
select ok((
  select op.id = orig.id and op.attempt_count = 5 and op.target_generation < sync.target_generation
  from stale_op_reclaimed op
  cross join stale_op orig
  join public.session_pr_sync sync on sync.session_id = op.session_id
), 'reclaimed older operation is at attempt 5 behind the newer target_generation');
select ok((select public.fail_session_pr_sync(id, claim_id, 'github_rate_limited', false, false) from stale_op_reclaimed),
  'fifth failure records failure on older operation');
select ok((
  select s.phase_status = 'in_progress'
    and sync.pending_review_artifact_id = s.current_artifact_id
  from stale_op_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'older operation terminal failure does not release newer target_generation pending review');

-- 5. Current-generation terminal failure at attempt 5 DOES promote the pending review.
create temp table terminal_fail_session as
  select pg_temp.gate_fixture('Current-gen terminal failure', repeat('e',40)) as session_id;
create temp table terminal_fail_op as
  select * from pg_temp.gate_claim((select session_id from terminal_fail_session));
update public.session_pr_operations set attempt_count = 5 where id = (select id from terminal_fail_op);
select ok((select public.fail_session_pr_sync(id, claim_id, 'github_rate_limited', false, false) from terminal_fail_op),
  'fifth failure on current generation records failure');
select ok((
  select s.phase_status = 'awaiting_review'
    and sync.pending_review_artifact_id is null
  from terminal_fail_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'current-generation terminal failure promotes session to awaiting_review');

-- 6. Expiry sweep leaves fresh gates pending while continuity is enabled, and releases them when disabled.
select is(public.release_expired_pending_pr_reviews(), 0,
  'expiry sweep does not promote fresh pending gates while continuity release is enabled');
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  perform public.set_git_continuity_release(false, current_state.revision, 'Pause continuity to verify gate release');
end;
$$;
select ok(public.release_expired_pending_pr_reviews() >= 2,
  'expiry sweep releases fresh pending gates immediately when continuity release is disabled');
select ok((
  select s.phase_status = 'awaiting_review' and sync.pending_review_artifact_id is null
  from stale_op_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'disabling continuity allows expiry sweep to promote previously held session');
do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  perform public.set_git_continuity_release(true, current_state.revision, 'Re-enable continuity for remaining tests');
end;
$$;

-- 7. Cancel and archive clear the pending-review gate so late PR sync cannot resurrect review.
create temp table canceled_session as
  select pg_temp.gate_fixture('Canceled while publishing PR', repeat('f',40)) as session_id;
create temp table canceled_op as select * from pg_temp.gate_claim((select session_id from canceled_session));
do $$
declare sid uuid;
begin
  select session_id into strict sid from canceled_session;
  set local role service_role;
  perform public.cancel_session_job_attempts(
    sid,
    'b1b2c3d4-0001-4000-8000-000000000001',
    'User stopped session',
    null,
    true
  );
  reset role;
end;
$$;
select ok((
  select s.phase_status = 'rejected' and sync.pending_review_artifact_id is null
  from canceled_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'cancel_session_job_attempts clears pending-review gate under service_role');
select ok((select pg_temp.gate_finish(id, claim_id, 9102) from canceled_op),
  'late PR sync receipt still records PR metadata after cancellation');
select is((select phase_status::text from public.sessions where id = (select session_id from canceled_session)),
  'rejected', 'late PR sync cannot resurrect a canceled session into awaiting_review');

create temp table archived_session as
  select pg_temp.gate_fixture('Archived while publishing PR', repeat('1',40)) as session_id;
create temp table archived_op as select * from pg_temp.gate_claim((select session_id from archived_session));
do $$
declare sid uuid;
begin
  select session_id into strict sid from archived_session;
  set local role service_role;
  perform public.archive_session_job_attempts(
    sid,
    'b1b2c3d4-0001-4000-8000-000000000001',
    'User archived session',
    false
  );
  reset role;
end;
$$;
select ok((
  select s.archived_at is not null and sync.pending_review_artifact_id is null
  from archived_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'archive_session_job_attempts clears pending-review gate under service_role');

-- 8. Starting a retry behind the gate clears it, so PR sync for the earlier
-- artifact cannot open its review while the replacement is still running.
create temp table retried_session as
  select pg_temp.gate_fixture('Retried while publishing PR', repeat('2',40)) as session_id;
create temp table retried_job as
  select queued.job_id from public.sessions s
  cross join lateral public.enqueue_session_retry_with_checkpoint(
    s.id, s.workspace_id, s.current_stage_id, 'c1b2c3d4-0001-4000-8000-000000000001',
    (select r.id from public.agent_runs r where r.session_id = s.id and r.status = 'success'),
    'codex', 'gpt-5.5', 'project'
  ) queued
  where s.id = (select session_id from retried_session);
select ok((
  select s.phase_status = 'in_progress' and sync.pending_review_artifact_id = s.current_artifact_id
  from retried_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'a retry queued behind the gate leaves the earlier review pending until it starts');
create temp table retried_run as
  select pg_temp.gate_start((select job_id from retried_job)) as run_id;
select ok((
  select s.phase_status = 'in_progress' and sync.pending_review_artifact_id is null
    and sync.pending_review_run_id is null and sync.pending_review_since is null
  from retried_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'starting the retry clears the earlier run''s pending-review gate');
create temp table retried_op as select * from pg_temp.gate_claim((select session_id from retried_session));
select ok((select pg_temp.gate_finish(id, claim_id, 9103) from retried_op),
  'PR sync for the earlier artifact still records its receipt');
select ok((
  select s.phase_status = 'in_progress' and s.current_artifact_version = 1 and run.status = 'running'
    and not exists (
      select 1 from public.session_conversation_messages m
      where m.session_id = s.id and m.kind = 'review_ready'
    )
  from retried_session f
  join public.sessions s on s.id = f.session_id
  join public.agent_runs run on run.id = (select run_id from retried_run)
), 'late PR sync cannot open the earlier review while the retry is running');
do $$
begin
  perform pg_temp.gate_publish_as_service_role(
    (select job_id from retried_job), (select run_id from retried_run), repeat('3',40));
end;
$$;
select ok((
  select s.phase_status = 'in_progress' and s.current_artifact_version = 2
    and sync.pending_review_artifact_id = s.current_artifact_id
    and sync.pending_review_run_id = (select run_id from retried_run)
    and job.status = 'success' and run.status = 'success'
  from retried_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
  join public.agent_jobs job on job.id = (select job_id from retried_job)
  join public.agent_runs run on run.id = (select run_id from retried_run)
), 'the retry publishes its own artifact behind a new pending-review gate');

-- 9. A Linear status that only means "continue" is recorded, not acted on, while the
-- finished artifact waits behind the gate. Rework still replaces that artifact.
create function pg_temp.linked_gate_fixture(label text, issue text, output_sha text)
returns uuid language plpgsql as $$
declare fixture record; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    label,'Gate review until PR sync','codex','gpt-5.5',issue,null,'12b2c3d4-0001-4000-8000-000000000001',null);
  started:=pg_temp.gate_start(fixture.job_id);
  perform pg_temp.gate_publish_as_service_role(fixture.job_id,started,output_sha);
  return fixture.session_id;
end;
$$;
create function pg_temp.gate_linear_status(target_session uuid, status_name text)
returns text language sql as $$
  select transition.outcome from public.sessions s
  cross join lateral public.apply_observed_linear_session_transition(
    s.workspace_id,
    jsonb_build_object('sessionId',s.id,'linkedIssueId',s.linear_issue_id,'issueId',gen_random_uuid(),
      'spanId','span-'||status_name,'startedAt',clock_timestamp(),'issueUpdatedAt',clock_timestamp()+interval '1 second',
      'stateId','state-'||status_name,'teamId','team','projectId',null),
    s.updated_at,(select updated_at from public.workspace_linear_routing where workspace_id=s.workspace_id),
    status_name,false,'codex','gpt-5.5','project') transition
  where s.id=target_session;
$$;
create function pg_temp.active_jobs(target_session uuid) returns integer language sql as $$
  select count(*)::integer from public.agent_jobs
  where session_id=target_session and status in ('queued','started','running');
$$;
create temp table continued_session as
  select pg_temp.linked_gate_fixture('Linear continue behind the gate', 'GATE-CONTINUE-1', repeat('4',40)) as session_id;
select ok((
  select s.phase_status = 'in_progress' and sync.pending_review_artifact_id = s.current_artifact_id
    and pg_temp.active_jobs(s.id) = 0
  from continued_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
), 'the linked session''s finished artifact waits behind the gate with no active job');
select is(pg_temp.gate_linear_status((select session_id from continued_session), 'Todo'), 'observed',
  'Todo is only recorded while the finished artifact waits for its PR');
select is(pg_temp.gate_linear_status((select session_id from continued_session), 'In Progress'), 'observed',
  'In Progress is only recorded while the finished artifact waits for its PR');
select is(pg_temp.active_jobs((select session_id from continued_session)), 0,
  'the finished stage is not queued again');
create temp table continued_op as select * from pg_temp.gate_claim((select session_id from continued_session));
select ok((select pg_temp.gate_finish(id, claim_id, 9104) from continued_op),
  'PR sync settles after the Linear status changes');
select is((select phase_status::text from public.sessions where id = (select session_id from continued_session)),
  'awaiting_review', 'the finished artifact''s review opens');
select lives_ok($q$
  select * from public.sessions s cross join lateral public.approve_session_stage(
    s.id,s.workspace_id,s.current_stage_id,s.current_artifact_id,s.current_artifact_version,
    'c1b2c3d4-0001-4000-8000-000000000001','codex','gpt-5.5','project',s.artifact_review_revision)
  where s.id = (select session_id from continued_session)
$q$, 'the opened review can be approved');

create temp table reworked_session as
  select pg_temp.linked_gate_fixture('Linear rework behind the gate', 'GATE-CONTINUE-2', repeat('5',40)) as session_id;
select is(pg_temp.gate_linear_status((select session_id from reworked_session), 'Rework'), 'routed',
  'Rework still replaces an artifact waiting behind the gate');
select is(pg_temp.active_jobs((select session_id from reworked_session)), 1, 'Rework queues one replacement');

-- 10. An event on a closed predecessor PR does not open the review of a version
-- whose own successor PR does not exist yet.
create temp table successor_session as
  select pg_temp.gate_fixture('Predecessor pull request event', repeat('6',40)) as session_id;
create temp table predecessor_op as
  select * from pg_temp.gate_claim((select session_id from successor_session));
select ok((select pg_temp.gate_finish(id, claim_id, 9106) from predecessor_op),
  'the first version synchronizes its PR');
create function pg_temp.gate_observe(target_epoch uuid, new_state text, observed_at timestamptz)
returns boolean language plpgsql as $$
declare epoch public.session_pr_epochs; observation uuid;
begin
  select * into strict epoch from public.session_pr_epochs where id=target_epoch;
  observation:=public.begin_session_pr_observation(epoch.workspace_id,epoch.repository_id,
    epoch.branch_name,epoch.pr_number);
  return public.finish_session_pr_observation(observation,epoch.pr_url,new_state,false,epoch.pr_head_sha,observed_at);
end;
$$;
select ok(pg_temp.gate_observe((select epoch_id from predecessor_op),'closed',clock_timestamp()+interval '1 second'),
  'the first PR is observed closed');
create temp table successor_epoch as
  select public.authorize_session_pr_successor('a1b2c3d4-0001-4000-8000-000000000001',
    (select session_id from successor_session),(select epoch_id from predecessor_op),gen_random_uuid()) as epoch_id;
create temp table successor_revision as
  select r.job_id from public.sessions s
  cross join lateral public.reject_session_stage(
    s.id, s.workspace_id, s.current_artifact_version, 'Revise behind a successor PR',
    'codex', 'gpt-5.5', s.current_stage_id, s.current_artifact_id, 'project',
    'c1b2c3d4-0001-4000-8000-000000000001'
  ) r
  where s.id = (select session_id from successor_session);
do $$
declare next_job uuid; started uuid;
begin
  select job_id into strict next_job from successor_revision;
  started := pg_temp.gate_start(next_job);
  perform pg_temp.gate_publish_as_service_role(next_job, started, repeat('7',40));
end;
$$;
create function pg_temp.gate_waits_for_successor() returns boolean language sql as $$
  select s.phase_status = 'in_progress'
    and sync.pending_review_artifact_id = s.current_artifact_id
    and sync.current_epoch_id = (select epoch_id from successor_epoch)
    and epoch.pr_number is null
  from successor_session f
  join public.sessions s on s.id = f.session_id
  join public.session_pr_sync sync on sync.session_id = s.id
  join public.session_pr_epochs epoch on epoch.id = sync.current_epoch_id;
$$;
select ok(pg_temp.gate_waits_for_successor(), 'the new version waits for its successor PR');
select ok(pg_temp.gate_observe((select epoch_id from predecessor_op),'closed',clock_timestamp()+interval '2 seconds'),
  'a later event on the closed predecessor is recorded');
select ok(pg_temp.gate_waits_for_successor(), 'a predecessor PR event leaves the new version waiting for its own PR');
create temp table successor_op as
  select * from pg_temp.gate_claim((select session_id from successor_session));
select ok((select pg_temp.gate_finish(id, claim_id, 9107) from successor_op),
  'the successor PR synchronizes');
select is((select s.phase_status::text from successor_session f join public.sessions s on s.id = f.session_id),
  'awaiting_review', 'the successor PR opens the review');

select * from finish();
rollback;
