-- Rules for starting a stage attempt and publishing its artifact, driven through the real RPCs.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql
select pg_temp.count_writes();

create function pg_temp.publish(job uuid, attempt integer, run uuid, version integer) returns boolean language sql as $$
  select public.publish_session_job_attempt(job, attempt, run, version, 'Generated artifact')
$$;

-- Fix: c4f1053b (#541)
-- One worker keeps the identity it was given while the rest of the system moves on.
do $$
declare takeover text; shape record; target uuid; other uuid; job public.agent_jobs; run uuid; other_run uuid;
  session public.sessions; before jsonb; owns boolean; accepted boolean;
begin
  other := pg_temp.new_session('Other');
  perform pg_temp.claim(other);
  other_run := pg_temp.start(other);
  foreach takeover in array array['none', 'reclaimed', 'reclaimed and started', 'canceled', 'archived', 'failed',
    'canceled and rerun', 'already published'] loop
    target := pg_temp.new_session('Publish ' || takeover);
    job := pg_temp.claim(target);
    run := pg_temp.start(target);
    if takeover ~ 'reclaimed' then update public.agent_jobs set attempt_count = attempt_count + 1 where id = job.id; end if;
    if takeover ~ 'started' then perform pg_temp.start(target); end if;
    if takeover ~ 'canceled' then perform public.cancel_session_job_attempts(target, pg_temp.fx(2), 'Generated'); end if;
    if takeover ~ 'rerun' then
      perform public.enqueue_session_job_with_run(target, pg_temp.fx(2), job.stage_id, pg_temp.fx(3), 'manual_retry', 'codex', 'gpt-5.5');
      perform pg_temp.claim(target);
      perform pg_temp.start(target);
    end if;
    if takeover = 'archived' then perform public.archive_session_job_attempts(target, pg_temp.fx(2), 'Generated'); end if;
    if takeover = 'failed' then perform public.fail_session_job_attempt(job.id, job.attempt_count, 'Generated', false, 0, run); end if;
    if takeover = 'already published' then perform pg_temp.publish(job.id, job.attempt_count, run, 0); end if;
    -- What the agent does is recorded under the same rule. The rightful call sorts last here and below, so
    -- every other call meets the state unchanged.
    before := pg_temp.stored(target);
    for shape in select attempt, named, (attempt, named) = (0, 'own') as own
      from generate_series(-1, 2) attempt, unnest(array['own', 'other', 'none']) named order by own, abs(attempt), named <> 'own' loop
      owns := takeover = 'none' and shape.own;
      accepted := public.append_agent_run_event(job.id, case shape.named when 'own' then run when 'other' then other_run end,
        job.attempt_count + shape.attempt, 1, 'text', '{"text": "Generated"}', false);
      insert into tried values ('recorder', takeover || shape::text);
      if accepted is distinct from owns or (select count(*) from public.agent_run_events event join public.agent_runs stored
          on stored.id = event.agent_run_id where stored.id = other_run or stored.session_id = target) <> owns::integer
        or (not owns and pg_temp.stored(target) is distinct from before) then
        insert into violation values ('recorder', takeover || shape::text, 'recording returned ' || coalesce(accepted::text, 'null'));
        exit;
      end if;
    end loop;
    select * into session from public.sessions where id = target;
    before := pg_temp.stored(target);
    for shape in select attempt, named, version, (attempt, named, version) = (0, 'own', 0) as own
      from generate_series(-1, 2) attempt, unnest(array['own', 'other', 'none']) named, generate_series(-1, 1) version
      order by own, abs(attempt), named <> 'own', abs(version) loop
      owns := takeover = 'none' and shape.own;
      accepted := pg_temp.publish(job.id, job.attempt_count + shape.attempt,
        case shape.named when 'own' then run when 'other' then other_run end, session.current_artifact_version + shape.version);
      insert into tried values ('owner', takeover || shape::text);
      if accepted is distinct from owns or (not owns and pg_temp.stored(target) is distinct from before) then
        insert into violation values ('owner', takeover || shape::text, 'publish returned ' || coalesce(accepted::text, 'null'));
        exit;
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('owner', 'fixture', sqlerrm), ('recorder', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'owner'$$,
  'only the attempt that owns the job, run and artifact version can publish; any other publish changes nothing');
select is_empty($$select * from violation where rule = 'recorder'$$,
  'only the attempt that owns the job and run can record what its agent does; any other recording changes nothing');

-- Fix: c4f1053b (#541)
do $$
declare takeover text; shape record; target uuid; job public.agent_jobs; session public.sessions; before jsonb; owns boolean; run uuid;
begin
  foreach takeover in array array['none', 'reclaimed', 'canceled', 'archived', 'already started'] loop
    target := pg_temp.new_session('Start ' || takeover);
    job := pg_temp.claim(target);
    select * into session from public.sessions where id = target;
    if takeover = 'reclaimed' then update public.agent_jobs set attempt_count = attempt_count + 1 where id = job.id; end if;
    if takeover = 'canceled' then perform public.cancel_session_job_attempts(target, pg_temp.fx(2), 'Generated'); end if;
    if takeover = 'archived' then perform public.archive_session_job_attempts(target, pg_temp.fx(2), 'Generated'); end if;
    if takeover = 'already started' then perform pg_temp.start(target); end if;
    before := pg_temp.stored(target);
    for shape in select attempt, stage, version, (attempt, stage, version) = (0, 0, 0) as own
      from generate_series(-1, 2) attempt, generate_series(0, 1) stage, generate_series(-1, 1) version
      where takeover <> 'reclaimed' or attempt <> 1 order by own, abs(attempt), stage, abs(version) loop
      owns := takeover = 'none' and shape.own;
      run := public.start_session_job_attempt(job.id, job.attempt_count + shape.attempt, pg_temp.fx(11 + shape.stage),
        session.current_artifact_version + shape.version, 'codex', 'gpt-5.5', 'project');
      insert into tried values ('starter', takeover || shape::text);
      if (run is not null) <> owns or (not owns and pg_temp.stored(target) is distinct from before) then
        insert into violation values ('starter', takeover || shape::text, 'start returned ' || coalesce(run::text, 'null'));
        exit;
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('starter', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'starter'$$,
  'only the attempt that claimed the job for the current stage and version can start; any other start changes nothing');

-- Fix: c4f1053b (#541)
do $$
declare parked boolean; rerun boolean; write integer; target uuid; job public.agent_jobs; run uuid; before jsonb; prior public.sessions;
  accepted boolean; whole boolean;
begin
  for parked, rerun in select a, b from unnest(array[false, true]) a, unnest(array[false, true]) b loop
    target := pg_temp.new_session('Atomic ' || parked || rerun);
    if rerun then perform pg_temp.work_to_review(target); perform pg_temp.reject(target, 'Again'); end if;
    job := pg_temp.claim(target);
    if parked then update public.sessions set phase_status = 'rejected' where id = target; end if;

    before := pg_temp.stored(target);
    for write in 1..100 loop
      run := null;
      perform pg_temp.fail_write(write);
      begin
        run := pg_temp.start(target);
      exception when raise_exception then null;
      end;
      perform pg_temp.fail_write(0);
      insert into tried values ('start', parked || '/' || rerun || '/' || write);
      if run is null and pg_temp.stored(target) is not distinct from before then continue; end if;
      if run is null or not exists (select 1 from public.agent_runs stored join public.sessions session on session.id = stored.session_id
        where stored.id = run and stored.status = 'running' and stored.attempt_count = job.attempt_count and session.phase_status = 'in_progress') then
        insert into violation values ('start', parked || '/' || rerun || '/' || write, 'the session and its run disagree');
      end if;
      exit;
    end loop;

    run := coalesce(run, (select id from public.agent_runs where agent_job_id = job.id and status = 'running'));
    if run is null then raise exception 'The attempt never started.'; end if;
    select * into prior from public.sessions where id = target;
    before := pg_temp.stored(target);
    for write in 1..100 loop
      accepted := null;
      perform pg_temp.fail_write(write);
      begin
        accepted := pg_temp.publish(job.id, job.attempt_count, run, prior.current_artifact_version);
      exception when raise_exception then null;
      end;
      perform pg_temp.fail_write(0);
      insert into tried values ('publish', parked || '/' || rerun || '/' || write);
      if accepted is not true and pg_temp.stored(target) is not distinct from before then continue; end if;
      select accepted and session.phase_status = 'awaiting_review' and session.current_artifact_version > prior.current_artifact_version
          and stored.status = 'success'
          and exists (select 1 from public.session_artifacts artifact where artifact.id = session.current_artifact_id
            and (artifact.session_id, artifact.stage_id, artifact.version) = (session.id, session.current_stage_id, session.current_artifact_version))
        into whole from public.sessions session, public.agent_runs stored where session.id = target and stored.id = run;
      if whole is not true then
        insert into violation select 'publish', parked || '/' || rerun || '/' || write, 'returned ' || coalesce(accepted::text, 'an error')
          || ' with session ' || session.phase_status || ', run ' || stored.status || ' and '
          || (select count(*) from public.session_artifacts where session_id = target) || ' artifacts'
        from public.sessions session, public.agent_runs stored where session.id = target and stored.id = run;
      end if;
      exit;
    end loop;
    if accepted is not true then insert into violation values ('publish', parked || '/' || rerun, 'never published'); end if;
  end loop;
exception when others then
  insert into violation values ('start', 'fixture', sqlerrm), ('publish', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'start'$$,
  'starting an attempt claims the session and its run together, or changes nothing, whichever write fails');
select is_empty($$select * from violation where rule = 'publish'$$,
  'publishing stores the artifact, session pointer, review status and run result together, or changes nothing, whichever write fails');

-- Fix: 61a49908 (#544)
-- Retained history: versions of the published stage, of its label under another stage, and of unrelated stages.
do $$
declare example integer; slot integer; target uuid; job public.agent_jobs; run uuid; pointer integer; highest integer; published integer;
begin
  for example in 1..60 loop
    target := pg_temp.new_session('History ' || example);
    insert into public.session_artifacts(workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
    select distinct on (label, version) pg_temp.fx(2), target, stage_id, label, version, '"Retained"'::jsonb
    from generate_series(1, pg_temp.pick('size' || example, 7)) item
    cross join lateral (select 1 + pg_temp.pick('version' || example || '/' || item, 9) as version,
      (array['stage-1', 'stage-1', 'renamed', 'stage-2'])[1 + pg_temp.pick('label' || example || '/' || item, 4)] as label,
      (array[pg_temp.fx(11), pg_temp.fx(12), null])[1 + pg_temp.pick('stage' || example || '/' || item, 3)] as stage_id) made
    order by label, version, item;
    pointer := pg_temp.pick('pointer' || example, 6);
    update public.sessions set current_artifact_version = pointer where id = target;
    select coalesce(max(version), 0) into highest from public.session_artifacts
    where session_id = target and (stage_id = pg_temp.fx(11) or stage_slug = 'stage-1');
    job := pg_temp.claim(target);
    run := pg_temp.start(target);
    begin
      if pg_temp.publish(job.id, job.attempt_count, run, pointer) is not true then raise exception 'publication was refused'; end if;
      select artifact.version into published from public.sessions session join public.session_artifacts artifact on artifact.id = session.current_artifact_id
      where session.id = target and artifact.version = session.current_artifact_version;
      if published is null or published <= pointer or published <= highest then raise exception 'published version %', published; end if;
    exception when unique_violation or raise_exception then
      insert into violation values ('version', example::text, format('pointer %s, highest retained %s: %s', pointer, highest, sqlerrm));
    end;
    if highest > pointer then insert into tried values ('version', example::text); end if;
  end loop;
exception when others then
  insert into violation values ('version', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'version' order by problem ~ 'duplicate key' desc$$,
  'publishing succeeds over any retained history, with a version above the session pointer and every version kept for that stage or label');
select results_eq($$select rule, count(*) >= 10 from tried group by rule order by rule$$,
  $$values ('owner', true), ('publish', true), ('recorder', true), ('start', true), ('starter', true), ('version', true)$$,
  'each rule was tried on many generated cases');

select * from finish();
rollback;
