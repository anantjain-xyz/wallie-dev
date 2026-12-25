-- Which attempt owns a job and its run, checked over generated retries, late callers, enqueue
-- orders and failing writes. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
-- Fails the row write whose number is in wallie.fail_write; 0 lets every write through.
set local wallie.fail_write = '0';
create temp sequence row_write;
create function pg_temp.fail_one_write() returns trigger language plpgsql as $$
begin
  if nextval('pg_temp.row_write') = current_setting('wallie.fail_write')::bigint then raise exception 'Injected write failure'; end if;
  return coalesce(new, old);
end;
$$;
set local "request.jwt.claim.role" = 'service_role';
-- Take the shared locks all at once or not at all, so that a test running beside this one cannot deadlock it.
do $$
declare tables text[] := array['public.agent_jobs', 'public.agent_runs', 'public.session_job_git_inputs',
  'internal.factory_outcome_observations', 'internal.factory_flow_projection_dirty_sessions']; tab text;
begin
  perform set_config('lock_timeout', '100ms', true);
  loop
    begin
      perform public.set_git_continuity_release(true, revision, 'Job attempt fixture') from public.get_git_continuity_release_state() where not enabled;
      execute format('lock table %s in share row exclusive mode', array_to_string(tables, ', '));
      exit;
    exception when lock_not_available then perform pg_catalog.pg_sleep(0.02 + random() / 10);
    end;
  end loop;
  perform set_config('lock_timeout', '0', true);
  foreach tab in array tables loop
    execute format('create trigger fail_one_write before insert or update or delete on %s for each row execute function pg_temp.fail_one_write()', tab);
  end loop;
end;
$$;

create function pg_temp.jai_id(slot integer) returns uuid language sql immutable as $$
  select ('b6858fad-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.jai_id(1), 'job-attempts@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.jai_id(2), 'job-attempts', 'Job attempts');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.jai_id(3), pg_temp.jai_id(2), pg_temp.jai_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.jai_id(4), workspace_id, id, 'Attempts', true from public.factories where workspace_id = pg_temp.jai_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.jai_id(11), pg_temp.jai_id(4), pg_temp.jai_id(2), 1, 'stage-1', 'Stage', 'Prompt');

create temp view active_job as select * from public.agent_jobs where status in ('queued', 'started', 'running');
create function pg_temp.new_session(title text) returns uuid language sql as $$
  select session_id from public.create_session_with_first_job(pg_temp.jai_id(2), pg_temp.jai_id(3), title, 'Generated',
    'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.jai_id(4))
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
create function pg_temp.enqueue(target uuid) returns uuid language sql as $$
  select job_id from public.enqueue_session_job_with_run(target, pg_temp.jai_id(2), pg_temp.jai_id(11), pg_temp.jai_id(3),
    'manual_retry', 'codex', 'gpt-5.5', 'project')
$$;
create function pg_temp.stored(target uuid) returns jsonb language sql as $$
  select jsonb_build_object(
    'jobs', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by id) from public.agent_jobs r where session_id = target),
    'runs', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by id) from public.agent_runs r where session_id = target))
$$;
create temp table violation(rule text, example text, problem text);
create temp table tried(rule text, example text);

-- Fix: 8707ce9b (#408)
do $$
declare age interval; attempt integer; target uuid; job public.agent_jobs;
begin
  foreach age in array array[null, '1 second', '20 minutes', '3 days']::interval[] loop
    target := pg_temp.new_session('Claim ' || coalesce(age::text, 'never started'));
    for attempt in 1..4 loop
      -- Time passed since the previous attempt started; its retry delay is over.
      update public.agent_jobs set started_at = now() - age, scheduled_at = null where session_id = target;
      loop
        select * into job from public.claim_next_agent_job(20);
        exit when job.id is null or job.session_id = target;
      end loop;
      if job.id is null then raise exception 'The fixture job was not claimed'; end if;
      insert into tried values ('claim', target || '/' || attempt);
      if job.attempt_count <> attempt or job.started_at is distinct from now() then
        insert into violation values ('claim', coalesce(age::text, 'never') || '/' || attempt, 'started ' || coalesce((now() - job.started_at)::text, 'never') || ' before its claim');
      end if;
      perform public.fail_session_job_attempt(job.id, attempt, 'Generated failure', attempt < 4, 10, pg_temp.start(target));
    end loop;
  end loop;
exception when others then insert into violation values ('claim', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'claim'$$, 'every claim of a job, first or retried, starts its clock at that claim');

-- Fix: b6858fad (#537)
do $$
declare shape record; target uuid; job public.agent_jobs; waiting uuid; earlier uuid; started uuid; before jsonb; after public.agent_runs;
begin
  for shape in select status, attempt, bound, has_waiting from unnest(array['queued', 'started', 'running', 'success', 'error', 'canceled']) status,
    generate_series(2, 4) attempt, generate_series(1, 3) bound, unnest(array[true, false]) has_waiting where bound < attempt loop
    target := pg_temp.new_session('Start ' || shape::text);
    job := pg_temp.claim(target);
    update public.agent_jobs set attempt_count = shape.attempt where id = job.id;
    if shape.has_waiting then select id into strict waiting from public.agent_runs where agent_job_id = job.id;
    else waiting := null; delete from public.agent_runs where agent_job_id = job.id; end if;
    insert into public.agent_runs(workspace_id, session_id, agent_job_id, attempt_count, stage_id, stage_slug, stage_name,
      run_type, model_provider, model_name, status, sandbox_id, branch_name, created_at)
    values (job.workspace_id, target, job.id, shape.bound, job.stage_id, job.stage_slug, job.stage_name, 'project', 'codex',
      'gpt-5.5', shape.status::public.agent_run_status, 'earlier-sandbox', 'earlier-branch', now() - interval '1 hour')
    returning id into earlier;
    started := pg_temp.start(target);
    select * into after from public.agent_runs where id = started;
    insert into tried values ('start', shape::text);
    if started = earlier then
      insert into violation values ('start', shape::text, format('attempt %s took over the run of attempt %s in %s', after.attempt_count, shape.bound, after.sandbox_id));
    elsif started is null or (waiting is not null and started <> waiting) or after.attempt_count is distinct from shape.attempt
        or after.sandbox_id is not null then
      insert into violation values ('start', shape::text, 'the attempt did not start its own run');
    elsif not exists (select 1 from public.agent_runs where id = earlier
        and (attempt_count, sandbox_id, branch_name) = (shape.bound, 'earlier-sandbox', 'earlier-branch')) then
      insert into violation values ('start', shape::text, 'the earlier run lost its identity');
    end if;
  end loop;
exception when others then insert into violation values ('start', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'start'$$,
  'starting an attempt binds the waiting run or a new one, never a run that belongs to an earlier attempt');

create function pg_temp.end_attempt(ending text, job uuid, attempt integer, run uuid) returns text language sql as $$
  select case ending
    when 'complete' then public.complete_session_job_attempt(job, attempt, run)::text
    when 'fail' then public.fail_session_job_attempt(job, attempt, 'Late failure', false, 5, run)
    when 'fail and retry' then public.fail_session_job_attempt(job, attempt, 'Late failure', true, 5, run)
    when 'stall' then public.fail_stalled_session_job_attempt(job, attempt, 'Late stall', true, 5, run)
    when 'deadline' then public.fail_deadline_session_job_attempt(job, attempt, 'Late deadline', run) end
$$;
-- Fix: c4f1053b (#541)
do $$
declare state record; shape record; target uuid; job public.agent_jobs; runs uuid[]; before jsonb; after jsonb; answer text; ended text; owns boolean;
  violations violation[] := '{}'; changes text[] := '{}';
begin
  -- Three attempts of one job: 1 and 2 were swept before or after they got a run; 3 is current, with its run or still setting up.
  for state in select bound, earlier, status, current_run from unnest(array[true, false]) bound, unnest(array[null, 'success', 'error']) earlier,
      (values ('queued', null), ('running', 'running'), ('running', 'success'), ('success', 'success'), ('error', 'error'), ('canceled', 'canceled')) job_state(status, current_run)
    where (bound or current_run is distinct from 'success' or status = 'success') and not (status = 'queued' and bound) loop
    begin
      target := pg_temp.new_session('End ' || state::text);
      job := pg_temp.claim(target);
      delete from public.agent_runs where agent_job_id = job.id;
      with inserted as (
        insert into public.agent_runs(workspace_id, session_id, agent_job_id, attempt_count, stage_id, stage_slug, stage_name,
          run_type, model_provider, model_name, status, finished_at)
        select job.workspace_id, target, job.id, attempt, job.stage_id, job.stage_slug, job.stage_name, 'project', 'codex', 'gpt-5.5',
          (case when attempt < 3 then state.earlier else state.current_run end)::public.agent_run_status, now()
        from generate_series(1, 3) attempt where case when attempt = 3 then state.bound else state.earlier is not null end
        returning id, attempt_count
      ) select array_agg(inserted.id order by attempt) into runs from generate_series(1, 3) attempt left join inserted on attempt_count = attempt;
      set local session_replication_role = replica;
      update public.agent_jobs set attempt_count = 3, status = state.status::public.agent_job_status,
        finished_at = case when state.status in ('success', 'error', 'canceled') then now() end where id = job.id;
      set local session_replication_role = origin;
      before := pg_temp.stored(target);
      for shape in select ending, caller, named from unnest(array['complete', 'fail', 'fail and retry', 'stall', 'deadline']) ending,
          unnest(array[null, 0, 1, 2, 3, 4]) caller, unnest(array[true, false]) named where not named or runs[caller] is not null loop
        begin
          answer := pg_temp.end_attempt(shape.ending, job.id, shape.caller, case when shape.named then runs[shape.caller] end);
          after := pg_temp.stored(target);
          select status || ' after attempt ' || attempt_count into ended from public.agent_jobs where id = job.id;
          raise exception using errcode = 'P9999';
        exception when sqlstate 'P9999' then null;
          when others then answer := 'refused: ' || sqlerrm; after := before;
        end;
        owns := coalesce(shape.caller = 3, false) and state.status = 'running';
        if after is distinct from before then
          if owns then
            changes := changes || (state::text || shape::text);
          else
            violations := violations || row('end', state::text || shape::text,
              format('attempt %s changed a %s job of attempt 3: %s, now %s', shape.caller, state.status, answer, ended))::violation;
          end if;
        end if;
      end loop;
      raise exception using errcode = 'P9999';
    exception when sqlstate 'P9999' then null; -- undo the arranged session
    end;
  end loop;
  insert into violation select * from unnest(violations);
  insert into tried select 'end', unnest(changes);
exception when others then insert into violation values ('end', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'end'$$,
  'completing or failing a job changes nothing unless the caller holds the current attempt of an active job');

-- Fix: 083b6a1d (#538)
do $$
declare example integer; step integer; target uuid; action text; active text[]; history text := '';
begin
  for example in 1..30 loop
    target := pg_temp.new_session('Enqueue ' || example);
    history := '';
    for step in 1..8 loop
      action := (array['enqueue', 'insert', 'insert', 'insert', 'finish', 'reopen'])[1 + pg_temp.pick(example || 'action' || step, 6)];
      begin
        if action = 'enqueue' then
          perform pg_temp.enqueue(target);
        elsif action = 'insert' then
          -- The keys that producers have used, and any other text.
          action := (array['session:' || target || ':active', 'pipeline:LIN-' || example || ':active', 'retry:' || step, md5(step::text)])
            [1 + pg_temp.pick(example || 'key' || step, 4)];
          insert into public.agent_jobs(workspace_id, session_id, stage_id, stage_slug, stage_name, trigger_type, status, dedupe_key)
          values (pg_temp.jai_id(2), target, pg_temp.jai_id(11), 'stage-1', 'Stage', 'assignment',
            (array['queued', 'queued', 'running', 'started'])[1 + pg_temp.pick(example || 'status' || step, 4)]::public.agent_job_status, action);
        elsif action = 'finish' then
          update public.agent_jobs set status = 'canceled' where session_id = target and status in ('queued', 'started', 'running');
          update public.agent_runs set status = 'canceled' where session_id = target and status in ('queued', 'started', 'running');
        else
          update public.agent_jobs set status = 'queued' where id = (select id from public.agent_jobs
            where session_id = target and status = 'canceled' order by created_at, id limit 1);
        end if;
        history := history || ', ' || action;
        insert into tried values ('enqueue', example || '/' || step);
      exception when unique_violation then history := history || ', refused ' || action;
        when others then if action <> 'reopen' then raise; end if;
      end;
      select array_agg(dedupe_key) into active from active_job where session_id = target;
      if cardinality(active) > 1 then
        insert into violation values ('enqueue', example || '/' || step, 'active jobs with keys ' || active::text || ' after' || substr(history, 2));
        exit;
      end if;
    end loop;
  end loop;
exception when others then insert into violation values ('enqueue', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'enqueue'$$,
  'a session never has two active jobs, whatever dedupe keys and enqueue order are used');

-- Fix: 083b6a1d (#538)
do $$
declare ending text; write integer; target uuid; queued uuid; found_work text;
begin
  foreach ending in array array['canceled', 'error'] loop
    perform set_config('wallie.fail_write', '0', true);
    target := pg_temp.new_session('Enqueue after ' || ending);
    if ending = 'error' then
      perform public.fail_session_job_attempt(job.id, job.attempt_count, 'Generated failure', false, 0, pg_temp.start(target)) from pg_temp.claim(target) job;
    else
      perform public.cancel_session_job_attempts(target, pg_temp.jai_id(2), 'Generated cancel');
    end if;
    for write in 1..20 loop
      queued := null;
      perform setval('pg_temp.row_write', 1, false), set_config('wallie.fail_write', write::text, true);
      begin
        queued := pg_temp.enqueue(target);
      exception when raise_exception then
        if sqlerrm <> 'Injected write failure' then raise; end if;
      end;
      insert into tried values ('pair', ending || '/' || write);
      select string_agg(job.status || ' job with ' || coalesce(run.status::text, 'no') || ' run', ', ') into found_work
      from active_job job left join public.agent_runs run on run.agent_job_id = job.id where job.session_id = target;
      if found_work is distinct from (case when queued is not null then 'queued job with queued run' end) then
        insert into violation values ('pair', ending || '/' || write, 'left ' || coalesce(found_work, 'nothing'));
        exit;
      end if;
      exit when queued is not null;
    end loop;
    if queued is null then insert into violation values ('pair', ending, 'never enqueued'); end if;
  end loop;
exception when others then insert into violation values ('pair', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'pair'$$,
  'an enqueue stores a job together with its queued run or stores neither, whichever write fails');

select ok((select count(*) = 5 and min(cases) >= 6 and max(cases) >= 100 from (select count(*) cases from tried group by rule) counted),
  'every rule was tried on generated cases');

-- The states above were arranged, not reached; do not leave them for the CI check of recorded sessions.
set local session_replication_role = replica;
delete from public.agent_jobs where workspace_id = pg_temp.jai_id(2);
set local session_replication_role = origin;
select * from finish();
rollback;
