-- When a session opens for review relative to its pull request sync and to a running retry, over
-- generated orders of the worker, sync and sweep calls. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
do $$
declare release record;
begin
  select * into strict release from public.get_git_continuity_release_state();
  if not release.enabled then
    perform public.set_git_continuity_release(true, release.revision, 'Enable for review gate invariants');
  end if;
end;
$$;
insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001', coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);

create function pg_temp.pick(seed text, size integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(seed), 1, 7))::bit(28)::integer % size)
$$;
create function pg_temp.start_run(target_job uuid) returns uuid language plpgsql as $$
declare owner public.sessions; input public.session_job_git_inputs; started uuid;
begin
  select session.* into strict owner from public.sessions session join public.agent_jobs job on job.session_id = session.id where job.id = target_job;
  update public.agent_jobs set status = 'running', attempt_count = 1,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()) where id = target_job;
  started := public.start_session_job_attempt(target_job, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', 'gpt-5.5', 'project', 'wallie/review-gate-' || target_job);
  select * into input from public.session_job_git_inputs where job_id = target_job;
  perform public.pin_session_job_git_input(target_job, 1, started, '12b2c3d4-0001-4000-8000-000000000001',
    coalesce(input.base_branch, 'main'), coalesce(input.input_sha, repeat('a', 40)));
  return started;
end;
$$;
-- Adoption runs as service_role, as it does through the API; the gate ignores direct administrative SQL.
create function pg_temp.publish(target_job uuid, run uuid, changes_code boolean) returns void language plpgsql as $$
declare owner public.sessions; input public.session_job_git_inputs; claim uuid; retained text; adopted boolean; output_sha text;
begin
  select session.* into strict owner from public.sessions session join public.agent_jobs job on job.session_id = session.id where job.id = target_job;
  select * into strict input from public.session_job_git_inputs where job_id = target_job;
  output_sha := case when changes_code then encode(extensions.digest(run::text, 'sha1'), 'hex') else input.input_sha end;
  if not public.prepare_run_source_and_checkpoint_publication(run, input.repository_id, input.base_branch, input.input_sha, output_sha, '',
    case when changes_code then encode(extensions.digest(convert_to(run::text, 'UTF8'), 'sha256'), 'hex') else '' end,
    case when changes_code then encode(convert_to(run::text, 'UTF8'), 'base64') else '' end,
    owner.current_artifact_version, 'Artifact of ' || run) then raise exception 'preparation refused'; end if;
  claim := public.claim_session_checkpoint_publication(run);
  select retained_ref into retained from public.session_checkpoint_publications where run_id = run;
  set local role service_role;
  adopted := public.adopt_session_checkpoint_publication(run, claim, retained, case when retained is not null then output_sha end);
  reset role;
  if claim is null or not adopted then raise exception 'adoption refused'; end if;
end;
$$;

-- The model per session: which artifact waits for its pull request, how long, and which one is open.
create temp table walk_state(walk integer primary key, session_id uuid, job_id uuid, run_id uuid, claim_id uuid,
  has_code boolean, waiting uuid, minutes integer, opened uuid[]);
create temp table step_taken(walk integer, step integer, action text, running boolean, waiting uuid, phase text,
  should_be text, ready uuid[], opened uuid[], error text);
do $$
declare
  state walk_state; fixture record; operation public.session_pr_operations; owner public.sessions; sync public.session_pr_sync;
  action text; choices text[]; seed text; code boolean; url text; settled boolean; observation uuid; step_error text;
begin
  for walk in 1..12 loop
    select * into strict fixture from public.create_session_with_first_job('b1b2c3d4-0001-4000-8000-000000000001',
      'c1b2c3d4-0001-4000-8000-000000000001', 'Review gate walk ' || walk, 'Gate', 'codex', 'gpt-5.5', null, null,
      '12b2c3d4-0001-4000-8000-000000000001', null);
    state := row(walk, fixture.session_id, fixture.job_id, pg_temp.start_run(fixture.job_id), null, false, null, 0, '{}')::walk_state;
    for step in 1..9 loop
      seed := walk || ':' || step; settled := false; step_error := null;
      choices := case when state.run_id is not null then array['publish', 'publish'] when state.waiting is not null then array['retry', 'wait', 'wait'] else array['retry', 'reject'] end
        || case when state.claim_id is not null then array['finish', 'finish', 'fail', 'fail for good'] when exists (select 1 from public.session_pr_sync
          where session_id = state.session_id and status in ('pending', 'error')) then array['claim', 'claim', 'claim'] else '{}' end
        || case when state.minutes >= 5 then array['sweep', 'sweep', 'sweep'] when state.waiting is not null then array['sweep'] else '{}' end;
      action := choices[1 + pg_temp.pick(seed, cardinality(choices))];
      begin
        select * into strict owner from public.sessions where id = state.session_id;
        case action
        when 'publish' then
          code := pg_temp.pick('code' || seed, 4) > 0;
          perform pg_temp.publish(state.job_id, state.run_id, code);
          state.has_code := state.has_code or code;
          select * into strict owner from public.sessions where id = state.session_id;
          state.job_id := null; state.run_id := null; state.minutes := 0;
          if state.has_code then state.waiting := owner.current_artifact_id;
          else state.opened := state.opened || owner.current_artifact_id; end if;
        when 'retry' then
          select queued.job_id into strict state.job_id from public.enqueue_session_retry_with_checkpoint(owner.id, owner.workspace_id,
            owner.current_stage_id, 'c1b2c3d4-0001-4000-8000-000000000001',
            (select id from public.agent_runs where session_id = owner.id and status = 'success' order by created_at desc, attempt_count desc,
              (id = (select desired_checkpoint_run_id from public.session_pr_sync where session_id = owner.id)) desc limit 1),
            'codex', 'gpt-5.5', 'project') queued;
          state.run_id := pg_temp.start_run(state.job_id); state.waiting := null;
        when 'reject' then
          select queued.job_id into strict state.job_id from public.reject_session_stage(owner.id, owner.workspace_id,
            owner.current_artifact_version, 'Again', 'codex', 'gpt-5.5', owner.current_stage_id, owner.current_artifact_id, 'project',
            'c1b2c3d4-0001-4000-8000-000000000001') queued;
          state.run_id := pg_temp.start_run(state.job_id);
        when 'claim' then
          update public.session_pr_sync set next_attempt_at = clock_timestamp() - interval '1 second' where session_id = owner.id;
          update public.session_pr_operations set next_attempt_at = clock_timestamp() - interval '1 second' where session_id = owner.id and status = 'pending';
          state.claim_id := public.claim_session_pr_sync(owner.id);
        when 'finish' then
          select * into strict operation from public.session_pr_operations where claim_id = state.claim_id;
          select 'https://github.com/' || repository_full_name || '/pull/' || 9200 + walk into strict url from public.session_pr_epochs where id = operation.epoch_id;
          observation := public.begin_session_pr_sync_observation(operation.id, state.claim_id, 9200 + walk, url);
          if not public.finish_session_pr_sync(operation.id, state.claim_id, operation.desired_sha, operation.desired_fence_sha, 9200 + walk, url,
            'open', true, operation.desired_sha, clock_timestamp(), observation) then raise exception 'receipt refused'; end if;
          state.claim_id := null;
          select operation.target_generation = target_generation into strict settled from public.session_pr_sync where session_id = owner.id;
        when 'fail', 'fail for good' then
          if action = 'fail for good' then update public.session_pr_operations set attempt_count = 5 where claim_id = state.claim_id; end if;
          select * into strict operation from public.session_pr_operations where claim_id = state.claim_id;
          if not public.fail_session_pr_sync(operation.id, state.claim_id, 'github_rate_limited', false, false) then raise exception 'failure refused'; end if;
          state.claim_id := null;
          select operation.target_generation = target_generation and (operation.attempt_count >= 5 or state.minutes >= 5)
            into strict settled from public.session_pr_sync where session_id = owner.id;
        when 'wait' then
          state.minutes := state.minutes + 2 + pg_temp.pick('wait' || seed, 4);
          update public.session_pr_sync set pending_review_since = clock_timestamp() - make_interval(mins => state.minutes) where session_id = owner.id;
        when 'sweep' then
          perform public.release_expired_pending_pr_reviews();
          settled := state.minutes >= 5;
        end case;
        if settled and state.waiting is not null then state.opened := state.opened || state.waiting; state.waiting := null; end if;
      exception when others then step_error := sqlerrm;
      end;
      select * into strict owner from public.sessions where id = state.session_id;
      insert into step_taken values (walk, step, action, state.run_id is not null, state.waiting, owner.phase_status,
        case when state.run_id is not null or state.waiting is not null then 'in_progress' else 'awaiting_review' end,
        array(select artifact_id from public.session_conversation_messages where session_id = owner.id and kind = 'review_ready' order by artifact_id),
        array(select unnest(state.opened) order by 1), step_error);
      exit when step_error is not null;
    end loop;
  end loop;
end;
$$;

-- Fix: a89e53b4 (#1047)
select is_empty($$
  select walk, step, action, phase, should_be, cardinality(ready) as announced, cardinality(opened) as expected from step_taken
  where not running and error is null and (phase <> should_be or ready is distinct from opened)
$$, 'without a review hold, an accepted checkpoint with code opens for review exactly once, when its pull request sync settles or five minutes pass');

-- Fix: 6a244534 (#1133)
select is_empty($$
  select walk, step, action, phase, cardinality(ready) as announced, cardinality(opened) as expected from step_taken
  where running and error is null and (phase <> 'in_progress' or ready is distinct from opened)
$$, 'a session with a running attempt never opens for review of an earlier artifact');

select is_empty($$ select walk, step, action, error from step_taken where error is not null $$,
  'every generated step is accepted');
select * from finish();
rollback;
