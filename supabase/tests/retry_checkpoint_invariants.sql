-- Rules for the source a Retry starts from. Every case runs from the same three running attempts and
-- is undone again. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
select public.set_git_continuity_release(true, revision, 'Retry invariant fixture')
from public.get_git_continuity_release_state() where not enabled;

insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);

create function pg_temp.start_job(target_job uuid) returns uuid language plpgsql as $$
declare owner public.sessions; started uuid;
begin
  select session.* into strict owner from public.sessions session join public.agent_jobs job on job.session_id = session.id where job.id = target_job;
  update public.agent_jobs set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
    status = 'running', attempt_count = 1 where id = target_job;
  started := public.start_session_job_attempt(target_job, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', 'gpt-5.5', 'project', 'wallie/retry-invariants-' || target_job);
  perform public.pin_session_job_git_input(target_job, 1, started, owner.github_repository_id, 'main', repeat('a', 40));
  return started;
end;
$$;
create function pg_temp.save_source(target_job uuid, target_run uuid, head text) returns boolean language plpgsql as $$
declare workspace uuid; path text; upload uuid;
begin
  select workspace_id into strict workspace from public.agent_jobs where id = target_job;
  path := workspace || '/' || target_run || '-retry-1-' || gen_random_uuid() || '.bundle';
  upload := public.begin_workspace_resource_operation(workspace, 'upload', '', path, 'session-source-checkpoints', clock_timestamp() + interval '5 minutes');
  insert into storage.objects(bucket_id, name) values ('session-source-checkpoints', path);
  return public.save_session_retry_checkpoint(target_job, 1, target_run, repeat('a', 40), head, repeat('c', 64),
    clock_timestamp() + interval '5 minutes', upload, path);
end;
$$;
create function pg_temp.retry(target_session uuid, failed_run uuid) returns uuid language sql as $$
  select queued.job_id from public.sessions session cross join lateral public.enqueue_session_retry_with_checkpoint(session.id, session.workspace_id,
    session.current_stage_id, session.creator_member_id, failed_run, 'codex', 'gpt-5.5', 'project') queued where session.id = target_session;
$$;

-- Three running attempts: one saved its source, one is a retry of an attempt that did, one never had any.
create temp table origin(saved text primary key, session_id uuid, job_id uuid, run_id uuid, head text);
do $$
declare origin_kind text; created record; started uuid; saved_head text;
begin
  foreach origin_kind in array array['own', 'inherited', 'none'] loop
    select * into strict created from public.create_session_with_first_job('b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
      'Retry ' || origin_kind, 'Keep the saved source', 'codex', 'gpt-5.5', null, null, '12b2c3d4-0001-4000-8000-000000000001');
    started := pg_temp.start_job(created.job_id);
    saved_head := case origin_kind when 'own' then repeat('b', 40) when 'inherited' then repeat('d', 40) end;
    if saved_head is not null and not pg_temp.save_source(created.job_id, started, saved_head) then raise exception 'No source saved.'; end if;
    if origin_kind = 'inherited' then
      perform public.fail_stalled_session_job_attempt(created.job_id, 1, 'Worker attempt exceeded its 1800000ms deadline.', false, 0, started);
      created.job_id := pg_temp.retry(created.session_id, started);
      started := pg_temp.start_job(created.job_id);
    end if;
    insert into origin values (origin_kind, created.session_id, created.job_id, started, saved_head);
  end loop;
end;
$$;

-- Every phase of an attempt with every way it can end, still open when the attempt fails, or never recorded.
create temp table retry_case as
select row_number() over () as id, saved, phase, outcome, error, null::text as restored
from (select phase, outcome from unnest(array['agent', 'validation', 'finalization', 'command', 'browser']) phase
    cross join unnest(array['completed', 'failed', 'timeout', 'interrupted', 'insufficient_runway', 'unavailable', 'left open']) outcome
  union all select null, null) ending
cross join unnest(array['Worker attempt exceeded its 1800000ms deadline.', 'codex CLI exited with code 1']) error
cross join unnest(array['own', 'inherited', 'none']) saved;
do $$
declare item record; target origin; place integer; next_job uuid; next_run uuid; head text;
begin
  for item in select * from retry_case loop
    select * into strict target from origin where origin.saved = item.saved;
    begin
      if item.phase is not null then
        place := case when item.phase in ('command', 'browser') then 1 else 0 end;
        if item.phase <> 'agent' then
          perform public.record_session_attempt_timing(target.job_id, target.run_id, 1, 'agent', 0, 600000);
          perform public.record_session_attempt_timing(target.job_id, target.run_id, 1, 'agent', 0, p_outcome => 'completed');
        end if;
        if not public.record_session_attempt_timing(target.job_id, target.run_id, 1, item.phase, place, 600000) or (item.outcome <> 'left open'
          and not public.record_session_attempt_timing(target.job_id, target.run_id, 1, item.phase, place, p_outcome => item.outcome)) then
          raise exception 'No timing recorded.';
        end if;
      end if;
      perform public.fail_session_job_attempt(target.job_id, 1, item.error, false, 0, target.run_id);
      next_job := pg_temp.retry(target.session_id, target.run_id);
      next_run := pg_temp.start_job(next_job);
      head := coalesce((select head_sha from public.get_session_retry_checkpoint(next_job, 1, next_run)), 'nothing');
      raise exception 'undo' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    update retry_case set restored = head where id = item.id;
  end loop;
end;
$$;
create temp view expected as
select retry_case.*, coalesce(case when error ~ '^Worker attempt exceeded' or (phase, outcome) in (('agent', 'timeout'),
    ('validation', 'timeout'), ('validation', 'failed'), ('validation', 'insufficient_runway'), ('validation', 'unavailable'),
    ('finalization', 'timeout'), ('finalization', 'failed'), ('finalization', 'insufficient_runway'), ('finalization', 'unavailable'))
  then head end, 'nothing') as wanted from retry_case join origin using (saved);
-- Fix: bb1dc9ec (#930)
select is((select format('%s cases, such as %s', count(*), min(format('%s %s and "%s" with %s saved source: retry restores %s, not %s',
    phase, outcome, error, saved, left(restored, 7), left(wanted, 7)))) from expected where restored is distinct from wanted having count(*) > 0), null,
  'Retry starts from the saved source exactly when the attempt hit its deadline, its agent timed out, or its validation or finalization timed out, failed, ran short of time or was unavailable');
select ok(count(*) filter (where wanted = repeat('b', 40)) > 20 and count(*) filter (where wanted = repeat('d', 40)) > 20
  and count(*) filter (where wanted = 'nothing' and saved <> 'none') > 20, 'the cases include reused and withheld sources, saved by the attempt or by one before it') from expected;
select * from finish();
rollback;
