-- invariant-oracle: allow FrozenHasNoWork -- archives sessions by a direct write while their work is still active, to prove every later command is refused
-- Which session, stage, artifact and run a command may touch. Each test drives the real RPCs over
-- every combination of matching and outdated targets. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
set local "request.jwt.claim.sub" = '06722b26-0000-4000-8000-000000000001';
select public.set_git_continuity_release(true, revision, 'Command target fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.sct_id(slot integer) returns uuid language sql immutable as $$
  select ('06722b26-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.sct_id(1), 'command-target@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.sct_id(2), 'command-target', 'Command target');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.sct_id(3), pg_temp.sct_id(2), pg_temp.sct_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.sct_id(4), workspace_id, id, 'Command target', true from public.factories where workspace_id = pg_temp.sct_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.sct_id(10 + slot), pg_temp.sct_id(4), pg_temp.sct_id(2), slot, 'stage-' || slot, 'Stage ' || slot, 'Prompt'
from generate_series(1, 4) slot;

create temp view active_job as select * from public.agent_jobs where status in ('queued', 'started', 'running');
create temp view active_run as select * from public.agent_runs where status in ('queued', 'started', 'running');

-- A new session over a generated, non-empty subset of the four stages.
create function pg_temp.new_session(seed text) returns uuid language sql as $$
  select session_id from public.create_session_with_first_job(pg_temp.sct_id(2), pg_temp.sct_id(3), 'Session ' || seed,
    'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.sct_id(4), selected_stage_ids => (
      select array_agg(pg_temp.sct_id(10 + slot)) from generate_series(1, 4) slot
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
    into part using pg_temp.sct_id(2), target;
    result := result || jsonb_build_object(tab::text, part);
  end loop;
  return result;
end;
$$;

create function pg_temp.approve(target uuid, stage uuid, artifact uuid, version integer) returns bigint language sql as $$
  select count(*) from public.sessions session cross join lateral public.approve_session_stage(session.id, session.workspace_id,
    stage, artifact, version, pg_temp.sct_id(3), 'codex', 'gpt-5.5', 'project', session.artifact_review_revision) approved
  where session.id = target
$$;
create function pg_temp.reject(target uuid, stage uuid, artifact uuid, version integer, keyed boolean) returns bigint language sql as $$
  select count(*) from public.sessions session cross join lateral public.submit_session_follow_up_once(session.id,
    session.workspace_id, session.factory_id, version, stage, artifact, 'Sharpen the scope.',
    case when keyed then session.artifact_review_revision end, case when keyed then gen_random_uuid() end, null,
    'codex', 'gpt-5.5', 'project', pg_temp.sct_id(3)) rejected
  where session.id = target
$$;
create temp table violation(rule text, example text, problem text);
create temp table tried(rule text, example text);

-- Fix: 954f1450 (#542)
do $$
declare action text; example integer; outdated integer; target uuid; reviewed public.sessions; before jsonb; decided bigint;
  stage uuid; artifact uuid; version integer; label text;
begin
  foreach action in array array['approve', 'reject', 'keyed reject'] loop
    for example in 1..3 loop
      for outdated in 0..7 loop
        target := pg_temp.new_session(action || example || outdated);
        perform pg_temp.work_to_review(target, example % 2 = 0);
        select * into reviewed from public.sessions where id = target;
        -- An earlier output of the same stage with the same version number, kept from before a rename.
        insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
        values (gen_random_uuid(), reviewed.workspace_id, target, reviewed.current_stage_id, 'renamed-since',
          reviewed.current_artifact_version, '"Earlier output"') returning id into artifact;
        artifact := case when outdated & 1 > 0 then artifact else reviewed.current_artifact_id end;
        stage := case when outdated & 2 > 0 then (select selected.stage_id from public.session_selected_stages selected
            where selected.session_id = target and selected.stage_id <> reviewed.current_stage_id limit 1)
          else reviewed.current_stage_id end;
        stage := coalesce(stage, gen_random_uuid());
        version := reviewed.current_artifact_version + case when outdated & 4 > 0 then 1 else 0 end;
        before := pg_temp.stored(target);
        label := format('%s %s, outdated:%s%s%s', action, example, case when outdated & 1 > 0 then ' artifact' end,
          case when outdated & 2 > 0 then ' stage' end, case when outdated & 4 > 0 then ' version' end);
        decided := 0;
        begin
          decided := case when action = 'approve' then pg_temp.approve(target, stage, artifact, version)
            else pg_temp.reject(target, stage, artifact, version, action = 'keyed reject') end;
        exception when others then
          if outdated = 0 then insert into violation values ('decide', label, 'a current decision failed: ' || sqlerrm); end if;
        end;
        insert into tried values ('decide', label);
        if outdated = 0 and decided <> 1 then
          insert into violation values ('decide', label, 'a current decision was refused');
        elsif outdated > 0 and (decided <> 0 or pg_temp.stored(target) is distinct from before) then
          insert into violation values ('decide', label, 'an outdated decision was applied to the session');
        end if;
      end loop;
    end loop;
  end loop;
exception when others then
  insert into violation values ('decide', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'decide'$$,
  'a review decision is applied only while the stage, artifact and version it names are all current');

-- Fix: 19c463d6 (#200)
do $$
declare action text; state text; example integer; keep integer; target uuid; s public.sessions; job public.agent_jobs; before jsonb; done text; label text;
begin
  foreach action in array array['approve', 'reject', 'keyed reject', 'enqueue', 'start'] loop
    foreach state in array array['generating', 'review', 'rerun', 'stopped', 'approved'] loop
      -- Several stage selections, so that some approvals are of the last stage and queue nothing.
      for example in 1..4 loop for keep in 0..1 loop
        target := pg_temp.new_session('archive' || action || state || example);
        if state <> 'generating' then perform pg_temp.work_to_review(target, true); end if;
        select * into s from public.sessions where id = target;
        if state in ('rerun', 'stopped') then
          perform pg_temp.reject(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version, false);
        end if;
        if state = 'stopped' then
          perform public.cancel_session_job_attempts(target, s.workspace_id, 'Stopped');
        end if;
        while state = 'approved' and s.phase_status <> 'approved' loop
          perform pg_temp.approve(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version);
          select * into s from public.sessions where id = target;
          if s.phase_status = 'in_progress' then perform pg_temp.work_to_review(target, true); end if;
          select * into s from public.sessions where id = target;
        end loop;
        job := null;
        if action = 'start' then
          job := pg_temp.claim(target);
          if job.id is null then continue; end if;
        end if;
        -- keep 0 is the control: the same command on the same session, not archived.
        update public.sessions set archived_at = case when keep = 1 then now() end where id = target;
        select * into s from public.sessions where id = target;
        before := pg_temp.stored(target);
        label := format('%s a %s session', action, state);
        done := null;
        begin
          done := case action
            when 'approve' then nullif(pg_temp.approve(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version), 0)::text
            when 'enqueue' then (select queued.job_id::text from public.enqueue_session_job_with_run(target, s.workspace_id,
              s.current_stage_id, pg_temp.sct_id(3), 'manual_retry', 'codex', 'gpt-5.5', 'project') queued)
            when 'start' then pg_temp.start(target)::text
            else nullif(pg_temp.reject(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version,
              action = 'keyed reject'), 0)::text end;
        exception when others then null;
        end;
        if keep = 0 then
          insert into tried values ('archive control ' || action, case when done is not null then label end);
        elsif done is not null or pg_temp.stored(target) is distinct from before then
          insert into violation values ('archive', label, 'an archived session was changed');
        end if;
      end loop; end loop;
    end loop;
  end loop;
exception when others then
  insert into violation values ('archive', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'archive'$$,
  'an archived session accepts no approval, rejection, new job or job start, and none of its rows change');
select is_empty($$select rule from tried where rule like 'archive control%' group by rule having count(example) = 0$$,
  'each of those commands does work on a session that is not archived');

-- Fix: 61a49908 (#544)
do $$
declare action text; example integer; step integer; target uuid; s public.sessions; decided bigint; label text; expected uuid;
begin
  foreach action in array array['approve', 'reject', 'keyed reject'] loop
    for example in 1..4 loop
      label := action || ' ' || example;
      target := pg_temp.new_session('rename' || label);
      perform pg_temp.work_to_review(target, example % 2 = 0);
      -- Rename every stage twice; the second time they trade the names they had at first.
      for step in 1..2 loop
        update public.pipeline_stages set slug = 'moving-' || position where pipeline_id = pg_temp.sct_id(4);
        update public.pipeline_stages set slug = case step when 1 then 'renamed-' || position
          else 'stage-' || 1 + (position + example) % 4 end where pipeline_id = pg_temp.sct_id(4);
      end loop;
      select * into s from public.sessions where id = target;
      select selected.stage_id into expected from public.session_selected_stages selected
      join public.pipeline_stages stage on stage.id = selected.stage_id
      where selected.session_id = target and action = 'approve' and stage.position > (select position from public.pipeline_stages where id = s.current_stage_id)
      order by stage.position limit 1;
      decided := 0;
      begin
        decided := case when action = 'approve' then pg_temp.approve(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version)
          else pg_temp.reject(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version, action = 'keyed reject') end;
      exception when others then
        insert into violation values ('rename', label, 'the decision failed after a rename: ' || sqlerrm);
      end;
      insert into tried values ('rename', label);
      if decided <> 1 or (select current_stage_id from public.sessions where id = target) <> coalesce(expected, s.current_stage_id) then
        insert into violation values ('rename', label, 'the decision was refused after a rename');
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('rename', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'rename'$$,
  'a stage awaiting review can be approved or sent back after any renames and slug swaps of the stages');

-- Fix: 61a49908 (#544)
do $$
declare example integer; target uuid; s public.sessions; stage_count integer; shown jsonb; label text; reviews integer; history integer;
begin
  for example in 1..8 loop
    -- Two stages at least, so a later stage can take the name an approved one had.
    for attempt in 1..50 loop
      target := pg_temp.new_session('rename through ' || example || ' ' || attempt);
      select count(*) into stage_count from public.session_selected_stages where session_id = target;
      exit when stage_count > 1;
    end loop;
    reviews := 0;
    loop
      select * into s from public.sessions where id = target;
      exit when s.phase_status = 'approved' or reviews > stage_count;
      reviews := reviews + 1;
      label := format('session %s, review %s of %s', example, reviews, stage_count);
      select coalesce(max(version), 0) into history from public.session_artifacts where session_id = target and stage_id = s.current_stage_id;
      if s.current_artifact_version <> history then
        insert into violation values ('rename through', label, 'the stage started from the version of another stage');
      end if;
      begin
        perform pg_temp.work_to_review(target, true);
      exception when others then
        insert into violation values ('rename through', label, 'the output of the stage was not published: ' || sqlerrm);
        exit;
      end;
      update public.pipeline_stages set slug = 'moving-' || position where pipeline_id = pg_temp.sct_id(4);
      update public.pipeline_stages set slug = 'stage-' || 1 + (position + reviews * (1 + pg_temp.pick(example::text, 3))) % 4
      where pipeline_id = pg_temp.sct_id(4);
      select * into s from public.sessions where id = target;
      shown := public.get_session_detail_page('command-target', s.number) #> '{session,artifacts}';
      if jsonb_array_length(shown) is distinct from 1 or shown #>> '{0,id}' is distinct from s.current_artifact_id::text
        or shown #>> '{0,stageSlug}' is distinct from (select slug from public.pipeline_stages where id = s.current_stage_id) then
        insert into violation values ('rename through', label, 'the page does not show the output under review');
      end if;
      begin
        perform pg_temp.approve(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version);
      exception when others then
        insert into violation values ('rename through', label, 'the approval failed: ' || sqlerrm);
        exit;
      end;
      if 1 <> (select count(*) from public.session_phase_completions done where done.session_id = target and done.stage_id = s.current_stage_id) then
        insert into violation values ('rename through', label, 'the approved stage has no completion of its own');
        exit;
      end if;
    end loop;
    insert into tried values ('rename through', label);
    if s.phase_status <> 'approved' or exists (
      select 1 from public.session_selected_stages selected where selected.session_id = target and 1 <> (
        select count(*) from public.session_phase_completions done where done.session_id = target and done.stage_id = selected.stage_id)) then
      insert into violation values ('rename through', label, 'the session did not end with one completion for every stage');
    end if;
  end loop;
exception when others then
  insert into violation values ('rename through', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'rename through'$$,
  'when stages are renamed or swap slugs before each approval, every stage publishes from its own version, the page shows the output under review, and every approved stage gets one completion');

-- Fix: e2aef8d8 (#680)
do $$
declare started boolean; named text; target uuid; other uuid; s public.sessions; seen uuid; live uuid; before jsonb; code text; label text;
begin
  foreach started in array array[true, false] loop
    foreach named in array array['live', 'ended', 'other session', 'unknown'] loop
      label := format('%s run, live run %s', named, case when started then 'started' else 'queued' end);
      -- Two stages at least, so approval can start the next one.
      for attempt in 1..50 loop
        target := pg_temp.new_session('cancel' || label || attempt);
        exit when (select count(*) from public.session_selected_stages where session_id = target) > 1;
      end loop;
      other := pg_temp.new_session('cancel other' || label);
      perform pg_temp.work_to_review(target, true);
      select id into seen from public.agent_runs where session_id = target and status = 'success';
      select * into s from public.sessions where id = target;
      -- The run the user saw has ended and a newer one is active: a started rerun, or the next stage's queued run.
      if not started then
        perform pg_temp.approve(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version);
      else
        perform pg_temp.reject(target, s.current_stage_id, s.current_artifact_id, s.current_artifact_version, false);
        perform pg_temp.claim(target);
        perform pg_temp.start(target);
      end if;
      select id into strict live from active_run where session_id = target;
      seen := case named when 'live' then live when 'ended' then seen when 'unknown' then gen_random_uuid()
        else (select id from active_run where session_id = other) end;
      before := pg_temp.stored();
      code := 'canceled';
      begin
        perform public.cancel_session_command_once(s.workspace_id, s.factory_id, pg_temp.sct_id(3), target, gen_random_uuid(),
          repeat('a', 64), seen);
      exception when others then code := sqlstate;
      end;
      insert into tried values ('cancel', label);
      if named = 'live' then
        if code <> 'canceled' or not exists (select 1 from public.agent_runs where id = live and status = 'canceled')
          or exists (select 1 from active_run where session_id = target)
          or not exists (select 1 from active_run where session_id = other) then
          insert into violation values ('cancel', label, 'the named run was not the one canceled: ' || code);
        end if;
      elsif code <> 'P0003' or pg_temp.stored() is distinct from before then
        insert into violation values ('cancel', label, 'a request for a run that is not active changed something or was accepted: ' || code);
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('cancel', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'cancel'$$,
  'stopping a run cancels only the active run the request names, and otherwise changes nothing');

select results_eq($$select rule, count(*)::integer from tried where rule not like 'archive%' group by rule order by rule$$,
  $$values ('cancel', 8), ('decide', 72), ('rename', 12), ('rename through', 8)$$, 'every generated case ran');
select * from finish();
rollback;
