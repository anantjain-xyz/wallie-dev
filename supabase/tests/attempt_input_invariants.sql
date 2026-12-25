-- What a new attempt is given to work from: approved earlier stages and the submitted feedback.
-- Each test drives the real RPCs over generated histories. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
select public.set_git_continuity_release(true, revision, 'Attempt input fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.fixture_id(slot integer) returns uuid language sql immutable as $$
  select ('4056c414-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.fixture_id(1), 'attempt-inputs@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.fixture_id(2), 'attempt-inputs', 'Attempt inputs');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.fixture_id(3), pg_temp.fixture_id(2), pg_temp.fixture_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.fixture_id(4), workspace_id, id, 'Attempt inputs', true from public.factories
where workspace_id = pg_temp.fixture_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.fixture_id(10 + slot), pg_temp.fixture_id(4), pg_temp.fixture_id(2), slot, 'stage-' || slot, 'Stage ' || slot, 'Prompt'
from generate_series(1, 4) slot;

create function pg_temp.new_session(seed text) returns uuid language sql as $$
  select session_id from public.create_session_with_first_job(pg_temp.fixture_id(2), pg_temp.fixture_id(3), 'Session ' || seed,
    'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.fixture_id(4))
$$;
-- Claims the session's queued job and starts its attempt.
create function pg_temp.start(target uuid, out job uuid, out attempt integer, out run uuid) language plpgsql as $$
begin
  update public.agent_jobs set status = 'running', attempt_count = attempt_count + 1, started_at = now(), scheduled_at = null,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
  where session_id = target and status = 'queued' returning id, attempt_count into strict job, attempt;
  select public.start_session_job_attempt(job, attempt, current_stage_id, current_artifact_version, 'codex', 'gpt-5.5', 'project')
  into strict run from public.sessions where id = target;
end;
$$;
create function pg_temp.publish(target uuid, job uuid, attempt integer, run uuid) returns void language plpgsql as $$
begin
  if not public.publish_session_job_attempt(job, attempt, run,
    (select current_artifact_version from public.sessions where id = target), 'Artifact of run ' || run) then
    raise exception 'fixture did not publish';
  end if;
  perform public.complete_session_job_attempt(job, attempt, run);
end;
$$;
create function pg_temp.approve(target uuid) returns void language plpgsql as $$
begin
  perform from public.sessions session cross join lateral public.approve_session_stage(session.id, session.workspace_id,
    session.current_stage_id, session.current_artifact_id, session.current_artifact_version, pg_temp.fixture_id(3),
    'codex', 'gpt-5.5', 'project', session.artifact_review_revision) approved
  where session.id = target;
  if not found then raise exception 'fixture did not approve'; end if;
end;
$$;
-- Requests changes; a keyed request is recorded as an immutable feedback batch, whose id is returned.
create function pg_temp.reject(target uuid, feedback text, keyed boolean) returns uuid language plpgsql as $$
declare receipt jsonb;
begin
  select to_jsonb(rejected) into strict receipt from public.sessions session
  cross join lateral public.submit_session_follow_up_once(session.id, session.workspace_id, session.factory_id,
    session.current_artifact_version, session.current_stage_id, session.current_artifact_id, feedback,
    case when keyed then session.artifact_review_revision end, case when keyed then gen_random_uuid() end, null,
    'codex', 'gpt-5.5', 'project', pg_temp.fixture_id(3)) rejected
  where session.id = target;
  return (receipt->>'feedback_batch_id')::uuid;
end;
$$;
create temp table violation(rule text, example text, problem text);
create temp table tried(rule text, example text, detail text);

-- Fix: 4056c414 (#543)
do $$
declare example integer; step integer; target uuid; attempt record; given uuid[]; expected uuid[];
begin
  for example in 1..12 loop
    target := pg_temp.new_session('predecessors' || example);
    -- Some stages are approved, some only produced artifacts that were rejected or never reviewed.
    for step in 1..1 + pg_temp.pick('steps' || example, 6) loop
      select * into attempt from pg_temp.start(target);
      perform pg_temp.publish(target, attempt.job, attempt.attempt, attempt.run);
      exit when step > 1 and (select stage.position = 4 from public.sessions session
        join public.pipeline_stages stage on stage.id = session.current_stage_id where session.id = target);
      if pg_temp.pick('decide' || example || '/' || step, 4) = 0 then perform pg_temp.reject(target, 'Again', false);
      else perform pg_temp.approve(target); end if;
    end loop;
    -- Then the session re-enters any stage, with the completions of a subset of stages reopened.
    for step in 1..5 loop
      begin
        delete from public.session_phase_completions where session_id = target
          and pg_temp.pick('reopen' || example || '/' || step || stage_slug, 3) = 0;
        update public.sessions set current_stage_id = pg_temp.fixture_id(11 + pg_temp.pick('enter' || example || '/' || step, 4)),
          current_artifact_id = null, phase_status = 'in_progress' where id = target;
        select coalesce(array_agg(stage_id order by stage_id), '{}') into given from public.load_attempt_predecessor_approvals(target);
        select coalesce(array_agg(distinct completion.stage_id order by completion.stage_id), '{}') into expected
        from public.session_phase_completions completion join public.sessions session on session.id = completion.session_id
        where session.id = target and completion.stage_id <> session.current_stage_id;
        raise exception using errcode = 'Z0001', message = 'undo';
      exception when sqlstate 'Z0001' then null;
      end;
      insert into tried values ('predecessors', example || '/' || step, cardinality(expected)::text);
      if given is distinct from expected then
        insert into violation values ('predecessors', example || '/' || step,
          format('stages %s are complete, the attempt was given %s', expected, given));
      end if;
    end loop;
  end loop;
end;
$$;
select is((select string_agg(example || ': ' || problem, E'\n' order by example) from violation where rule = 'predecessors'), null,
  'an attempt that runs the live stage list is given a stage as approved context exactly when the session has a current completion of it and it is not the stage being run');
select cmp_ok((select count(*) from tried where rule = 'predecessors' and detail <> '0'), '>=', 15::bigint, 'the histories include completed stages');

-- Fix: 65c5734c (#586)
do $$
declare example integer; round integer; retry integer; target uuid; attempt record; batch uuid; bound uuid; keyed boolean;
begin
  for example in 1..8 loop
    target := pg_temp.new_session('retry' || example);
    select * into attempt from pg_temp.start(target);
    perform pg_temp.publish(target, attempt.job, attempt.attempt, attempt.run);
    for round in 1..3 loop
      keyed := pg_temp.pick('keyed' || example || '/' || round, 4) > 0;
      batch := pg_temp.reject(target, format('Feedback %s of round %s', example, round), keyed);
      if keyed is distinct from (batch is not null) then raise exception 'fixture batch mismatch'; end if;
      for retry in 0..1 + pg_temp.pick('retries' || example || '/' || round, 3) loop
        if retry > 0 then
          perform from public.sessions session cross join lateral public.enqueue_session_job_with_run(session.id, session.workspace_id,
            session.current_stage_id, pg_temp.fixture_id(3), 'manual_retry', 'codex', 'gpt-5.5', 'project') queued
          where session.id = target;
        end if;
        select * into attempt from pg_temp.start(target);
        bound := (select batch_id from public.artifact_feedback_batch_jobs where job_id = attempt.job);
        insert into tried values ('retry', format('%s/%s/%s', example, round, retry), case when keyed and retry > 0 then 'bound' end);
        if bound is distinct from batch then
          insert into violation values ('retry', format('%s/%s/%s', example, round, retry),
            format('the round submitted batch %s, its job started with %s', batch, bound));
        end if;
        if pg_temp.pick('ends' || example || '/' || round || '/' || retry, 2) = 0 then
          perform pg_temp.publish(target, attempt.job, attempt.attempt, attempt.run);
        else
          perform public.fail_session_job_attempt(attempt.job, attempt.attempt, 'Generated failure', false, 1, attempt.run);
        end if;
      end loop;
      if (select phase_status from public.sessions where id = target) <> 'awaiting_review' then
        perform from public.sessions session cross join lateral public.enqueue_session_job_with_run(session.id, session.workspace_id,
          session.current_stage_id, pg_temp.fixture_id(3), 'manual_retry', 'codex', 'gpt-5.5', 'project') queued
        where session.id = target;
        select * into attempt from pg_temp.start(target);
        perform pg_temp.publish(target, attempt.job, attempt.attempt, attempt.run);
      end if;
    end loop;
  end loop;
end;
$$;
select is((select string_agg(example || ': ' || problem, E'\n' order by example) from violation where rule = 'retry'), null,
  'every attempt after a change request, manual retries included, starts with exactly the feedback batch of the latest request');
select cmp_ok((select count(*) from tried where rule = 'retry' and detail = 'bound'), '>=', 15::bigint, 'the histories include manual retries of submitted batches');

select * from finish();
rollback;
