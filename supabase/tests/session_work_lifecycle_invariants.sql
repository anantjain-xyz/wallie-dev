-- Rules for how a session, its jobs and its runs change together. Each test drives the real
-- RPCs over generated sessions, states, orders and failure points. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
select public.set_git_continuity_release(true, revision, 'Lifecycle invariant fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.swl_id(slot integer) returns uuid language sql immutable as $$
  select ('06722b25-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.swl_id(1), 'lifecycle-invariants@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.swl_id(2), 'lifecycle-invariants', 'Lifecycle invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.swl_id(3), pg_temp.swl_id(2), pg_temp.swl_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.swl_id(4), workspace_id, id, 'Lifecycle', true from public.factories where workspace_id = pg_temp.swl_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.swl_id(10 + slot), pg_temp.swl_id(4), pg_temp.swl_id(2), slot, 'stage-' || slot, 'Stage ' || slot, 'Prompt'
from generate_series(1, 4) slot;

create temp view active_job as select * from public.agent_jobs where status in ('queued', 'started', 'running');
create temp view active_run as select * from public.agent_runs where status in ('queued', 'started', 'running');

-- A new session over a generated, non-empty subset of the four stages.
create function pg_temp.new_session(seed text) returns uuid language sql as $$
  select session_id from public.create_session_with_first_job(pg_temp.swl_id(2), pg_temp.swl_id(3), 'Session ' || seed,
    'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.swl_id(4), selected_stage_ids => (
      select array_agg(pg_temp.swl_id(10 + slot)) from generate_series(1, 4) slot
      where slot = 1 + pg_temp.pick(seed || 'always', 4) or pg_temp.pick(seed || slot, 2) = 0))
$$;
-- What claim_next_agent_job records for this session's queued job.
create function pg_temp.claim(target uuid) returns public.agent_jobs language sql as $$
  update public.agent_jobs set status = 'running', attempt_count = attempt_count + 1, started_at = now(), scheduled_at = null,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
  where session_id = target and status = 'queued' returning *
$$;
create function pg_temp.start(target uuid) returns uuid language sql as $$
  select public.start_session_job_attempt(job.id, job.attempt_count, session.current_stage_id,
    session.current_artifact_version, 'codex', 'gpt-5.5', 'project')
  from public.sessions session join public.agent_jobs job on job.session_id = session.id and job.status = 'running'
  where session.id = target
$$;
create function pg_temp.publish(target uuid, job uuid, attempt integer, run uuid) returns boolean language sql as $$
  select public.publish_session_job_attempt(job, attempt, run,
    (select current_artifact_version from public.sessions where id = target), 'Generated artifact')
$$;
-- Take the session's queued work to an artifact awaiting review.
create function pg_temp.work_to_review(target uuid, complete_job boolean) returns void language plpgsql as $$
declare job public.agent_jobs; run uuid;
begin
  job := pg_temp.claim(target);
  run := pg_temp.start(target);
  if not pg_temp.publish(target, job.id, job.attempt_count, run) then raise exception 'fixture did not publish'; end if;
  if complete_job then perform public.complete_session_job_attempt(job.id, job.attempt_count, run); end if;
end;
$$;
create function pg_temp.approve(target uuid) returns bigint language sql as $$
  select count(*) from public.sessions session cross join lateral public.approve_session_stage(session.id, session.workspace_id,
    session.current_stage_id, session.current_artifact_id, session.current_artifact_version, pg_temp.swl_id(3),
    'codex', 'gpt-5.5', 'project', session.artifact_review_revision) approved
  where session.id = target
$$;
create function pg_temp.reject(target uuid, feedback text, keyed boolean) returns bigint language sql as $$
  select count(*) from public.sessions session cross join lateral public.submit_session_follow_up_once(session.id,
    session.workspace_id, session.factory_id, session.current_artifact_version, session.current_stage_id,
    session.current_artifact_id, feedback, case when keyed then session.artifact_review_revision end,
    case when keyed then gen_random_uuid() end, null, 'codex', 'gpt-5.5', 'project', pg_temp.swl_id(3)) rejected
  where session.id = target
$$;
-- Every row that creation, review and rejection write for the fixture workspace.
create function pg_temp.stored(target uuid default null) returns jsonb language plpgsql as $$
declare tab regclass; part jsonb; result jsonb := '{}';
begin
  foreach tab in array array['public.sessions', 'public.agent_jobs', 'public.agent_runs', 'public.session_selected_stages',
    'public.session_phase_completions', 'public.session_stage_approval_receipts', 'public.session_artifact_feedback',
    'public.artifact_feedback_batches', 'internal.workspace_issue_counters']::regclass[] loop
    execute format('select coalesce(jsonb_agg(body order by body), ''[]'') from (select to_jsonb(r) - ''updated_at'' as body from %s r
      where workspace_id = $1 %s) kept', tab, case when target is null or tab::text ~ 'counters' then ''
      when tab = 'public.sessions'::regclass then 'and id = $2' else 'and session_id = $2' end)
    into part using pg_temp.swl_id(2), target;
    result := result || jsonb_build_object(tab::text, part);
  end loop;
  return result;
end;
$$;

-- Fails the row write whose number is in wallie.fail_write; 0 lets every write through.
create temp sequence row_write;
create function pg_temp.fail_one_write() returns trigger language plpgsql as $$
begin
  if nextval('pg_temp.row_write') = current_setting('wallie.fail_write')::bigint then raise exception 'Injected write failure'; end if;
  return coalesce(new, old);
end;
$$;
create function pg_temp.fail_write(number integer) returns void language sql as $$
  select setval('pg_temp.row_write', 1, false), set_config('wallie.fail_write', number::text, true)
$$;
select pg_temp.fail_write(0);
do $$
declare tab text;
begin
  foreach tab in array array['public.sessions', 'public.agent_jobs', 'public.agent_runs', 'public.session_selected_stages',
    'public.session_phase_completions', 'public.session_stage_approval_receipts', 'public.session_artifact_feedback',
    'public.artifact_feedback_batches', 'internal.workspace_issue_counters'] loop
    execute format('create trigger fail_one_write before insert or update or delete on %s for each row execute function pg_temp.fail_one_write()', tab);
  end loop;
end;
$$;
create temp table violation(rule text, example text, problem text);
create temp table tried(rule text, example text);

-- Fix: 841acebb (#271)
do $$
declare example integer; write integer; before jsonb; created uuid; whole boolean;
begin
  for example in 1..5 loop
    for write in 1..200 loop
      before := pg_temp.stored();
      created := null;
      perform pg_temp.fail_write(write);
      begin
        created := pg_temp.new_session('create' || example);
      exception when raise_exception then null;
      end;
      perform pg_temp.fail_write(0);
      insert into tried values ('create', example || '/' || write);
      if created is null then
        if pg_temp.stored() is distinct from before then
          insert into violation values ('create', example || '/' || write, 'a failed create left rows behind');
        end if;
        continue;
      end if;
      select (select count(*) from active_job where session_id = created and status = 'queued') = 1
        and (select count(*) from active_run run join active_job job on job.id = run.agent_job_id
          where run.session_id = created and run.status = 'queued') = 1
        and exists (select 1 from public.sessions session join internal.workspace_issue_counters counter using (workspace_id)
          where session.id = created and session.number = counter.last_issue_number) into whole;
      if not whole then insert into violation values ('create', example || '/' || write, 'created without a number, job and run'); end if;
      exit;
    end loop;
  end loop;
exception when others then
  insert into violation values ('create', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'create'$$,
  'creating a session stores its number, first job and run with it, or stores nothing, whichever write fails');

-- Fix: e3005de6
do $$
declare example integer; write integer; target uuid; before jsonb; reviewed public.sessions; after public.sessions;
  next_stage uuid; approved bigint; whole boolean;
begin
  for example in 1..8 loop
    target := pg_temp.new_session('approve' || example);
    perform pg_temp.work_to_review(target, example % 2 = 0);
    select * into reviewed from public.sessions where id = target;
    select stage.id into next_stage from public.session_selected_stages selected join public.pipeline_stages stage on stage.id = selected.stage_id
    where selected.session_id = target and stage.id > reviewed.current_stage_id order by stage.position limit 1;
    before := pg_temp.stored(target);
    for write in 1..200 loop
      approved := 0;
      perform pg_temp.fail_write(write);
      begin
        approved := pg_temp.approve(target);
      exception when raise_exception then null;
      end;
      perform pg_temp.fail_write(0);
      insert into tried values ('approve', example || '/' || write);
      if approved = 0 then
        if pg_temp.stored(target) is distinct from before then
          insert into violation values ('approve', example || '/' || write, 'a failed approval left some of its writes');
          exit;
        end if;
        continue;
      end if;
      select * into after from public.sessions where id = target;
      select exists (select 1 from public.session_phase_completions done where done.session_id = target
          and done.stage_id = reviewed.current_stage_id and done.completed_by_member_id = pg_temp.swl_id(3))
        and exists (select 1 from public.session_stage_approval_receipts receipt
          where receipt.session_id = target and receipt.artifact_id = reviewed.current_artifact_id)
        and case when next_stage is null then after.phase_status = 'approved'
            and not exists (select 1 from active_job where session_id = target)
          else after.phase_status = 'in_progress' and after.current_stage_id = next_stage and exists (
            select 1 from active_job job join active_run run on run.agent_job_id = job.id
            where job.session_id = target and (job.stage_id, run.stage_id, run.status) = (next_stage, next_stage, 'queued')) end
      into whole;
      if not whole then
        insert into violation values ('approve', example || '/' || write, 'approved without advancing: ' || after.phase_status);
      end if;
      exit;
    end loop;
  end loop;
exception when others then
  insert into violation values ('approve', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'approve'$$,
  'an approval records the decision and advances with its job and run, or changes nothing, whichever write fails');

-- Fix: a1ae81b8 (#51)
do $$
declare example integer; write integer; target uuid; before jsonb; reviewed public.sessions; feedback text; accepted bigint; whole boolean;
begin
  for example in 1..14 loop
    feedback := (array['Fix the tests', E'Line one\n\tline "two"', '{{attempt.feedback}} $1 %s ''quoted''', 'émoji 🚧 ok',
      repeat('long note ', 300), '.', E' \t\n '])[1 + (example - 1) % 7];
    target := pg_temp.new_session('reject' || example);
    perform pg_temp.work_to_review(target, example % 3 = 0);
    select * into reviewed from public.sessions where id = target;
    before := pg_temp.stored(target);
    for write in 1..200 loop
      accepted := 0;
      perform pg_temp.fail_write(write);
      begin
        accepted := pg_temp.reject(target, feedback, example > 7);
      exception when raise_exception or check_violation or invalid_parameter_value then null;
      end;
      perform pg_temp.fail_write(0);
      insert into tried values ('reject', example || '/' || write);
      if accepted = 0 then
        if pg_temp.stored(target) is distinct from before then
          insert into violation values ('reject', example || '/' || write, 'a failed rejection left some of its writes');
          exit;
        end if;
        exit when btrim(feedback, E' \t\n') = ''; -- blank feedback is refused before any write
        continue;
      end if;
      select btrim(feedback, E' \t\n') <> '' and exists (
          select 1 from public.session_artifact_feedback stored where stored.session_id = target
            and (stored.stage_id, stored.target_version) = (reviewed.current_stage_id, reviewed.current_artifact_version)
            and strpos(stored.feedback_text, btrim(feedback)) > 0)
        and exists (select 1 from active_job job join active_run run on run.agent_job_id = job.id
          where job.session_id = target and (job.status, run.status, job.stage_id) = ('queued', 'queued', reviewed.current_stage_id))
      into whole;
      if not whole then insert into violation values ('reject', example || '/' || write, 'rejected without its feedback or rerun'); end if;
      exit;
    end loop;
  end loop;
exception when others then
  insert into violation values ('reject', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'reject'$$,
  'a rejection reported as successful stored its feedback and queued the rerun; otherwise nothing changed');
select ok((select min(cases) >= 30 and count(*) = 3 from (select count(*) cases from tried group by rule) counted),
  'each command was tried with many failure points');

-- Fix: 06722b25 (#122)
do $$
declare example integer; step integer; target uuid; session public.sessions; jobs bigint; runs bigint;
begin
  for example in 1..25 loop
    target := pg_temp.new_session('sequence' || example);
    for step in 1..6 loop
      select * into session from public.sessions where id = target;
      select count(*) into jobs from active_job where session_id = target;
      select count(*) into runs from active_run run join active_job job on job.id = run.agent_job_id
      where run.session_id = target and run.status = 'queued' and run.stage_id = session.current_stage_id;
      if session.phase_status in ('in_progress', 'rejected') and (jobs, runs) is distinct from (1::bigint, 1::bigint) then
        insert into violation values ('waiting', example || '/' || step,
          session.phase_status || ' with ' || jobs || ' jobs and ' || runs || ' queued runs');
        exit;
      end if;
      exit when session.phase_status = 'approved';
      perform pg_temp.work_to_review(target, pg_temp.pick('complete' || example || step, 2) = 0);
      if pg_temp.pick('decide' || example || step, 5) < 2 then
        perform pg_temp.reject(target, 'Again ' || step, pg_temp.pick('keyed' || example || step, 2) = 0);
      else
        perform pg_temp.approve(target);
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('waiting', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'waiting'$$,
  'a session moved into generating by creation, approval or rejection has exactly one active job with one queued run');

-- Fix: 06722b25 (#122)
do $$
declare shape record; target uuid; job public.agent_jobs; queued uuid; started uuid; active uuid[];
begin
  for shape in select has_queued, attempt, earlier from unnest(array[true, false]) has_queued, generate_series(1, 3) attempt,
    unnest(array[null, 'error', 'canceled', 'running']) earlier where earlier is null or attempt > 1 loop
    target := pg_temp.new_session('start' || shape::text);
    job := pg_temp.claim(target);
    update public.agent_jobs set attempt_count = shape.attempt where id = job.id;
    select id into queued from active_run where agent_job_id = job.id;
    if shape.earlier is not null then
      insert into public.agent_runs(workspace_id, session_id, agent_job_id, attempt_count, stage_id, stage_slug, stage_name,
        run_type, model_provider, model_name, status, created_at)
      values (job.workspace_id, target, job.id, shape.attempt - 1, job.stage_id, job.stage_slug, job.stage_name,
        'project', 'codex', 'gpt-5.5', shape.earlier::public.agent_run_status, now() - interval '1 hour');
    end if;
    if not shape.has_queued then delete from public.agent_runs where id = queued; queued := null; end if;
    begin
      started := pg_temp.start(target);
    exception when others then
      insert into violation values ('start', shape::text, sqlerrm);
      continue;
    end;
    select array_agg(id) into active from active_run where agent_job_id = job.id;
    if started is null or active is distinct from array[started] or (queued is not null and started <> queued)
      or not exists (select 1 from public.agent_runs where id = started and status = 'running' and attempt_count = shape.attempt) then
      insert into violation values ('start', shape::text, 'active runs after start: ' || coalesce(active::text, 'none'));
    end if;
  end loop;
exception when others then
  insert into violation values ('start', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'start'$$,
  'starting an attempt turns the queued run into the only active run of its job');

-- Ends the current attempt the way a worker, the stall detector, a user or an archive does.
create function pg_temp.end_attempt(ending text, job public.agent_jobs, run uuid, retry boolean, max_retries integer)
returns void language plpgsql as $$
begin
  if ending = 'fail' then
    perform public.fail_session_job_attempt(job.id, job.attempt_count, 'Generated failure', retry, max_retries, run);
  elsif ending = 'stall' then
    perform public.fail_stalled_session_job_attempt(job.id, job.attempt_count, 'Generated stall', retry, max_retries, run);
  elsif ending = 'cancel' then
    perform public.cancel_session_job_attempts(job.session_id, job.workspace_id, 'Generated cancel');
  else
    perform public.archive_session_job_attempts(job.session_id, job.workspace_id, 'Generated archive');
  end if;
end;
$$;

-- Fix: 0ef0b3ed (#171)
do $$
declare shape record; target uuid; job public.agent_jobs; run uuid; ended public.agent_job_status;
begin
  for shape in select ending, started, named, retry, max_retries from unnest(array['fail', 'stall', 'cancel', 'archive']) ending,
    unnest(array[true, false]) started, unnest(array[true, false]) named, unnest(array[true, false]) retry,
    unnest(array[0, 1, 3]) max_retries where started or not named loop
    target := pg_temp.new_session('end' || shape::text);
    job := pg_temp.claim(target);
    run := null;
    if shape.started then run := pg_temp.start(target); end if;
    perform pg_temp.end_attempt(shape.ending, job, case when shape.named then run end, shape.retry, shape.max_retries);
    select status into ended from public.agent_jobs where id = job.id;
    if ended in ('success', 'error', 'canceled') then
      insert into tried values ('end', shape::text);
      if exists (select 1 from active_run where agent_job_id = job.id) then
        insert into violation values ('end', shape::text, 'job ' || ended || ' still has an active run');
      end if;
    end if;
  end loop;
exception when others then
  insert into violation values ('end', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'end'$$, 'a job that reached a terminal state has no active run left');
select cmp_ok((select count(*) from tried where rule = 'end'), '>=', 40::bigint, 'most generated endings reached a terminal state');

-- Fix: 19c463d6 (#200)
do $$
declare shape record; target uuid; job public.agent_jobs; ended public.agent_job_status;
begin
  for shape in select blocked_by, attempt, stalled from unnest(array['approved', 'archived', 'approved and archived', 'other stage']) blocked_by,
    generate_series(1, 3) attempt, unnest(array[true, false]) stalled loop
    target := pg_temp.new_session('unclaimable' || shape::text);
    job := pg_temp.claim(target);
    update public.agent_jobs set attempt_count = shape.attempt where id = job.id returning * into job;
    update public.sessions set phase_status = case when shape.blocked_by ~ 'approved' then 'approved' else phase_status end,
      archived_at = case when shape.blocked_by ~ 'archived' then now() end,
      current_stage_id = case when shape.blocked_by = 'other stage' then (select id from public.pipeline_stages
        where pipeline_id = pg_temp.swl_id(4) and id <> job.stage_id order by md5(shape::text || id) limit 1) else current_stage_id end
    where id = target;
    if pg_temp.start(target) is not null then insert into violation values ('unclaimable', shape::text, 'the attempt started'); end if;
    -- The processor then closes the job without a run id.
    perform pg_temp.end_attempt(case when shape.stalled then 'stall' else 'fail' end, job, null, false, 3);
    select status into ended from public.agent_jobs where id = job.id;
    if ended not in ('success', 'error', 'canceled') or exists (select 1 from active_run where agent_job_id = job.id) then
      insert into violation values ('unclaimable', shape::text, 'job ' || ended || ' or its run is still active');
    end if;
  end loop;
exception when others then
  insert into violation values ('unclaimable', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'unclaimable'$$,
  'closing a job whose session could not be claimed leaves no active run behind');

-- Fix: 9675f38a (#198)
do $$
declare shape record; target uuid; job public.agent_jobs; run uuid; after public.agent_job_status;
begin
  for shape in select status, bound, named, retry, ending, phase from unnest(array['success', 'error', 'canceled']) status,
    unnest(array[true, false]) bound, unnest(array[true, false]) named, unnest(array[true, false]) retry,
    unnest(array['fail', 'stall']) ending, unnest(array['in_progress', 'rejected']) phase loop
    target := pg_temp.new_session('terminal' || shape::text);
    job := pg_temp.claim(target);
    if shape.bound then perform pg_temp.start(target); end if;
    update public.agent_runs set status = shape.status::public.agent_run_status where agent_job_id = job.id returning id into run;
    update public.agent_jobs set status = shape.status::public.agent_job_status where id = job.id;
    update public.sessions set phase_status = shape.phase::public.pipeline_phase_status where id = target;
    begin
      perform pg_temp.end_attempt(shape.ending, job, case when shape.named then run end, shape.retry, 5);
    exception when others then
      insert into violation values ('terminal', shape::text, sqlerrm);
    end;
    select agent_jobs.status into after from public.agent_jobs where id = job.id;
    if after::text <> shape.status then insert into violation values ('terminal', shape::text, 'became ' || after); end if;
  end loop;
exception when others then
  insert into violation values ('terminal', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'terminal'$$, 'a failure or retry call never changes a job that already ended');

-- Fix: 9675f38a (#198)
do $$
declare example integer; step integer; cancel_at integer; act text; acts text; target uuid; job public.agent_jobs; run uuid;
  canceled record; now_stored record;
begin
  for example in 1..60 loop
    target := pg_temp.new_session('interleave' || example);
    job := pg_temp.claim(target);
    run := pg_temp.start(target);
    cancel_at := 1 + pg_temp.pick('cancel' || example, 3);
    acts := '';
    for step in 1..6 loop
      act := case when step = cancel_at then 'cancel'
        else (array['publish', 'complete', 'fail', 'stall', 'start'])[1 + pg_temp.pick('act' || example || '/' || step, 5)] end;
      -- Before the cancel the attempt may only publish, so the cancel always finds a live job.
      if step < cancel_at and act <> 'publish' then continue; end if;
      acts := acts || ' ' || act;
      begin
        case act
          when 'publish' then perform pg_temp.publish(target, job.id, job.attempt_count, run);
          when 'complete' then perform public.complete_session_job_attempt(job.id, job.attempt_count, run);
          when 'start' then perform public.start_session_job_attempt(job.id, job.attempt_count, session.current_stage_id,
            session.current_artifact_version, 'codex', 'gpt-5.5', 'project') from public.sessions session where session.id = target;
          else perform pg_temp.end_attempt(act, job, run, true, 5);
        end case;
      exception when raise_exception or check_violation then null; -- a refusal is fine; the state is compared below
      end;
      select agent_jobs.status as job_status, agent_runs.status as run_status, session.phase_status, session.current_stage_id,
        session.current_artifact_version, session.current_artifact_id into now_stored
      from public.agent_jobs join public.agent_runs on agent_runs.id = run join public.sessions session on session.id = target
      where agent_jobs.id = job.id;
      if act = 'cancel' then
        canceled := now_stored;
        if canceled.job_status <> 'canceled' then insert into violation values ('canceled', example::text, 'cancel did not cancel'); end if;
      elsif step > cancel_at and now_stored is distinct from canceled then
        insert into violation values ('canceled', example || ':' || acts, canceled::text || ' became ' || now_stored::text);
        exit;
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('canceled', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'canceled'$$,
  'after a cancel, no order of late worker calls changes the job, the run or the session');

-- Drop the states arranged by hand, so the CI invariant oracle judges only what the RPCs produced.
set local session_replication_role = replica;
delete from public.agent_jobs job using public.sessions session
where session.id = job.session_id and session.title ~ '^Session (start|unclaimable|terminal)';
set local session_replication_role = origin;

select * from finish();
rollback;
