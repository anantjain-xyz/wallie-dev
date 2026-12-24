-- Rules for what a running attempt records about its progress, checked over every event kind
-- and every way its phases can end. Each test drives the real RPCs. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

do $$
declare current_state record;
begin
  select * into strict current_state from public.get_git_continuity_release_state();
  if not current_state.enabled then
    perform public.set_git_continuity_release(true, current_state.revision, 'Enable for attempt progress tests');
  end if;
end;
$$;

insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update
  set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);

-- One session whose first job runs on a pinned Git input.
create function pg_temp.running_attempt(out job_id uuid, out run_id uuid, out workspace_id uuid)
language plpgsql as $$
declare owner public.sessions;
begin
  select created.job_id into job_id from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
    'Attempt progress', 'Record what the attempt did', 'codex', 'gpt-5.5', null, null,
    '12b2c3d4-0001-4000-8000-000000000001') created;
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id = s.id
    where j.id = job_id;
  workspace_id := owner.workspace_id;
  update public.agent_jobs set status = 'running', attempt_count = 1,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
    where id = job_id;
  run_id := public.start_session_job_attempt(job_id, 1, owner.current_stage_id,
    owner.current_artifact_version, 'codex', 'gpt-5.5', 'project', 'wallie/attempt-progress-' || job_id);
  perform public.pin_session_job_git_input(job_id, 1, run_id, owner.github_repository_id, 'main', repeat('a', 40));
end;
$$;

-- Fix: 3ff6f36b (#142)
create function pg_temp.events_without_activity() returns setof text language plpgsql as $$
declare attempt record; event_kind text; next_sequence integer := 0; accepted boolean; seen timestamptz;
begin
  select * into attempt from pg_temp.running_attempt();
  foreach event_kind in array array['text', 'progress', 'tool_call', 'tool_result', 'terminal', 'usage',
    'capture_gap', 'capture_end', 'activity only'] loop
    update public.agent_runs set last_activity_at = '2026-01-01T00:00:00Z' where id = attempt.run_id;
    if event_kind = 'activity only' then
      accepted := public.touch_agent_run_activity(attempt.job_id, attempt.run_id, 1);
    else
      next_sequence := next_sequence + 1;
      accepted := public.append_agent_run_event(attempt.job_id, attempt.run_id, 1, next_sequence, event_kind,
        '{"text":"working"}', false);
    end if;
    select last_activity_at into seen from public.agent_runs where id = attempt.run_id;
    if not accepted or seen < now() then return next event_kind; end if;
  end loop;
end;
$$;
select is((select array_agg(kind) from pg_temp.events_without_activity() kind), null,
  'every kind of event a running attempt records refreshes its last activity');

-- Fix: cc80dc46 (#1034)
create function pg_temp.save_source(attempt record, handoff boolean, head text) returns boolean
language plpgsql as $$
declare path text := attempt.workspace_id || '/' || attempt.run_id || '-retry-1-' || gen_random_uuid() || '.bundle';
  upload uuid;
begin
  upload := public.begin_workspace_resource_operation(attempt.workspace_id, 'upload', '', path,
    'session-source-checkpoints', clock_timestamp() + interval '5 minutes');
  insert into storage.objects(bucket_id, name) values ('session-source-checkpoints', path);
  if handoff then
    return public.save_session_retry_handoff_checkpoint(attempt.job_id, 1, attempt.run_id, repeat('a', 40),
      head, repeat('c', 64), clock_timestamp() + interval '5 minutes', upload, path);
  end if;
  return public.save_session_retry_checkpoint(attempt.job_id, 1, attempt.run_id, repeat('a', 40),
    head, repeat('c', 64), clock_timestamp() + interval '5 minutes', upload, path);
end;
$$;
create function pg_temp.wrong_retry_sources() returns setof text language plpgsql as $$
declare attempt record; ending record; stored text; expected text;
begin
  for ending in
    select phase, outcome, has_backup,
      outcome = 'timeout' or (phase <> 'agent' and outcome in ('failed', 'insufficient_runway', 'unavailable'))
        as cut_off
    from unnest(array['agent', 'validation', 'finalization']) phase
    cross join unnest(array['still running', 'completed', 'failed', 'timeout', 'interrupted',
      'insufficient_runway', 'unavailable']) outcome
    cross join unnest(array[true, false]) has_backup
  loop
    select * into attempt from pg_temp.running_attempt();
    if ending.has_backup and not pg_temp.save_source(attempt, false, repeat('b', 40)) then
      return next 'backup refused';
    end if;
    perform public.record_session_attempt_timing(attempt.job_id, attempt.run_id, 1, ending.phase, 0, 600000);
    if ending.outcome <> 'still running' then
      perform public.record_session_attempt_timing(attempt.job_id, attempt.run_id, 1, ending.phase, 0,
        p_outcome => ending.outcome);
    end if;
    perform pg_temp.save_source(attempt, true, repeat('d', 40));
    select head_sha into stored from public.session_retry_checkpoints where source_run_id = attempt.run_id;
    expected := case when ending.cut_off then repeat('d', 40) when ending.has_backup then repeat('b', 40) end;
    if stored is distinct from expected then
      return next format('%s %s, backup %s', ending.phase, ending.outcome, ending.has_backup);
    end if;
  end loop;
end;
$$;
select is((select array_agg(ending) from pg_temp.wrong_retry_sources() ending), null,
  'Retry keeps the snapshot of an attempt that was cut off, and otherwise only the committed backup');

select * from finish();
rollback;
