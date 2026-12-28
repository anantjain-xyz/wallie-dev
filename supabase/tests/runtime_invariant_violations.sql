-- invariant-oracle: skip -- this file builds one violating state per runtime invariant check on purpose
--
-- internal.runtime_invariant_violations() and the monitor RPC
-- public.record_runtime_invariant_violations(). Each check gets its own
-- fixture session that violates exactly what the check reads, plus a nearby
-- state that must not be reported. Lifecycle guards would refuse most of these
-- states, so the violating writes run with session_replication_role = replica
-- (triggers and foreign keys off, CHECK constraints and unique indexes on).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- 1. Catalog contract ------------------------------------------------------
select ok((select prosecdef and provolatile = 's' and proconfig @> array['search_path=""']
  from pg_catalog.pg_proc where oid = 'internal.runtime_invariant_violations()'::regprocedure),
  'the invariant function is a read-only SECURITY DEFINER function with an empty search_path');
select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_catalog.pg_proc where oid = 'public.record_runtime_invariant_violations()'::regprocedure),
  'the monitor RPC is SECURITY DEFINER with an empty search_path');
select ok(has_function_privilege('service_role', 'internal.runtime_invariant_violations()', 'EXECUTE')
    and not has_function_privilege('anon', 'internal.runtime_invariant_violations()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'internal.runtime_invariant_violations()', 'EXECUTE'),
  'only service_role can execute the invariant function');
select ok(has_function_privilege('service_role', 'public.record_runtime_invariant_violations()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.record_runtime_invariant_violations()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.record_runtime_invariant_violations()', 'EXECUTE'),
  'only service_role can execute the monitor RPC');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'internal.invariant_violations'::regclass)
    and not has_table_privilege('service_role', 'internal.invariant_violations', 'SELECT')
    and not has_table_privilege('authenticated', 'internal.invariant_violations', 'SELECT'),
  'the violation ledger is private to its RPC');

-- 2. Fixtures --------------------------------------------------------------
create temp table riv_baseline as
select check_name, entity_id from internal.runtime_invariant_violations();

create function pg_temp.riv_id(n integer) returns uuid language sql immutable as $$
  select ('5e5e0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.riv_session(n integer) returns uuid language sql as $$
  insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id)
  select pg_temp.riv_id(n), stage.workspace_id, 99007000 + n, 'Invariant fixture ' || n,
    'Runtime invariant fixture.', 'c1b2c3d4-0001-4000-8000-000000000001', stage.pipeline_id, stage.id
  from public.pipeline_stages stage join public.pipelines pipeline on pipeline.id = stage.pipeline_id
  where stage.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and pipeline.is_default and stage.slug = 'plan'
  returning id
$$;
create function pg_temp.riv_job(n integer, owner uuid, job_status public.agent_job_status, attempts integer)
returns uuid language sql as $$
  insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, stage_name, trigger_type,
    status, attempt_count, git_continuity_release_revision)
  select pg_temp.riv_id(n), session.workspace_id, session.id, stage.id, stage.slug, stage.name, 'assignment',
    job_status, attempts, (select revision from public.get_git_continuity_release_state())
  from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
  where session.id = owner
  returning id
$$;
create function pg_temp.riv_run(n integer, job_id uuid, run_status public.agent_run_status, attempts integer)
returns uuid language sql as $$
  insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, stage_name,
    model_provider, model_name, run_type, status, attempt_count)
  select pg_temp.riv_id(n), job.workspace_id, job.session_id, job.id, job.stage_id, job.stage_slug, job.stage_name,
    'codex', 'gpt-5.5', 'project', run_status, attempts
  from public.agent_jobs job where job.id = job_id
  returning id
$$;
create function pg_temp.riv_fired(target_check text, target_entity uuid) returns boolean language sql as $$
  select exists (select 1 from internal.runtime_invariant_violations() violation
    where violation.check_name = target_check and violation.entity_id = target_entity)
$$;

-- Fixture writes run in one block so they print nothing into the TAP stream.
do $fixtures$
begin
  perform pg_temp.riv_session(n) from generate_series(1, 26) n;

  -- OneActiveJob: the unique index is the enforcement; the check is the backstop.
  drop index public.agent_jobs_active_session_idx;
  perform pg_temp.riv_job(101, pg_temp.riv_id(1), 'queued', 0);
  set local session_replication_role = replica;
  perform pg_temp.riv_job(102, pg_temp.riv_id(1), 'queued', 0);
  set local session_replication_role = origin;

  set local session_replication_role = replica;
  -- ReviewHasArtifact: review without an artifact pointer. The triggers that
  -- refuse new rows like this are off under replica, so this writes the legacy
  -- shape production can still hold.
  update public.sessions set phase_status = 'awaiting_review' where id = pg_temp.riv_id(2);
  -- NoStrandedInProgress: session 3 has no work; session 4 holds a pending-review gate.
  insert into public.session_pr_sync(session_id, workspace_id, desired_checkpoint_run_id, status,
    pending_review_artifact_id, pending_review_run_id, pending_review_since)
  values (pg_temp.riv_id(4), 'b1b2c3d4-0001-4000-8000-000000000001', pg_temp.riv_id(401), 'pending',
    pg_temp.riv_id(402), pg_temp.riv_id(401), now());
  -- Session 5 is the root of a paused workflow.
  insert into internal.factory_workflow_executions(root_session_id, workspace_id, factory_id, definition_revision_id,
    definition_digest, workflow_json, workflow_digest, lifecycle_status)
  select session.id, session.workspace_id, session.factory_id, pg_temp.riv_id(501), repeat('0', 64), '{"kind":"serial"}',
    encode(sha256(convert_to('{"kind":"serial"}', 'UTF8')), 'hex'), 'paused'
  from public.sessions session where session.id = pg_temp.riv_id(5);
  set local session_replication_role = origin;

  -- FrozenHasNoWork: an archived session and an approved session with work.
  perform pg_temp.riv_job(601, pg_temp.riv_id(6), 'queued', 0);
  perform pg_temp.riv_job(701, pg_temp.riv_id(7), 'running', 1);
  set local session_replication_role = replica;
  update public.sessions set archived_at = now() where id = pg_temp.riv_id(6);
  update public.sessions set phase_status = 'approved' where id = pg_temp.riv_id(7);
  set local session_replication_role = origin;

  -- NoReviewWhileGenerating: review opened while the attempt still runs.
  perform pg_temp.riv_run(811, pg_temp.riv_job(801, pg_temp.riv_id(8), 'running', 1), 'running', 1);
  set local session_replication_role = replica;
  update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.riv_id(812)
  where id = pg_temp.riv_id(8);
  set local session_replication_role = origin;

  -- SuccessJobHasSuccessRun: session 9 succeeded without its attempt's run;
  -- session 10 is the valid shape.
  perform pg_temp.riv_job(901, pg_temp.riv_id(9), 'success', 2);
  perform pg_temp.riv_run(911, pg_temp.riv_id(901), 'success', 1);
  perform pg_temp.riv_run(912, pg_temp.riv_id(901), 'error', 2);
  perform pg_temp.riv_run(1011, pg_temp.riv_job(1001, pg_temp.riv_id(10), 'success', 1), 'success', 1);

  -- RunningRunHasRunningJob: the run kept running after its job failed.
  perform pg_temp.riv_run(1111, pg_temp.riv_job(1101, pg_temp.riv_id(11), 'running', 1), 'running', 1);
  set local session_replication_role = replica;
  update public.agent_jobs set status = 'error', finished_at = now() where id = pg_temp.riv_id(1101);
  set local session_replication_role = origin;

  -- StaleQueuedJob: ready for two hours (session 12); fresh (session 13).
  perform pg_temp.riv_job(1201, pg_temp.riv_id(12), 'queued', 0);
  perform pg_temp.riv_job(1301, pg_temp.riv_id(13), 'queued', 0);
  set local session_replication_role = replica;
  update public.agent_jobs set created_at = now() - interval '2 hours', updated_at = now() - interval '2 hours'
  where id = pg_temp.riv_id(1201);
  set local session_replication_role = origin;

  -- UnsweptStalledJob: idle for a day with no heartbeat (14), with a fresh
  -- heartbeat (15), and with a publication still before its deadline (16). A
  -- fresh heartbeat for attempt 1 while attempt 2 is idle (25), and for both (26).
  perform pg_temp.riv_run(1411, pg_temp.riv_job(1401, pg_temp.riv_id(14), 'running', 1), 'running', 1);
  perform pg_temp.riv_run(1511, pg_temp.riv_job(1501, pg_temp.riv_id(15), 'running', 1), 'running', 1);
  perform pg_temp.riv_run(1611, pg_temp.riv_job(1601, pg_temp.riv_id(16), 'running', 1), 'running', 1);
  perform pg_temp.riv_run(2511, pg_temp.riv_job(2501, pg_temp.riv_id(25), 'running', 2), 'running', 2);
  perform pg_temp.riv_run(2611, pg_temp.riv_job(2601, pg_temp.riv_id(26), 'running', 2), 'running', 2);
  set local session_replication_role = replica;
  update public.agent_jobs set started_at = now() - interval '1 day'
  where id in (pg_temp.riv_id(1401), pg_temp.riv_id(1501), pg_temp.riv_id(1601), pg_temp.riv_id(2501), pg_temp.riv_id(2601));
  update public.agent_runs set created_at = now() - interval '1 day', last_activity_at = now() - interval '1 day'
  where id in (pg_temp.riv_id(1411), pg_temp.riv_id(1511), pg_temp.riv_id(1611), pg_temp.riv_id(2511), pg_temp.riv_id(2611));
  insert into public.session_checkpoint_publications(run_id, workspace_id, session_id, job_id, attempt_count,
    expected_artifact_version, artifact_md, deadline_at)
  values (pg_temp.riv_id(1611), 'b1b2c3d4-0001-4000-8000-000000000001', pg_temp.riv_id(16), pg_temp.riv_id(1601), 1,
    0, 'Pending publication', now() + interval '10 minutes');
  set local session_replication_role = origin;
  insert into public.worker_heartbeats(worker_id, last_heartbeat_at, active_job_ids)
  values ('runtime-invariant-fixture', now(), array[pg_temp.riv_id(1501)]);
  insert into public.worker_heartbeats(worker_id, last_heartbeat_at, active_job_ids, metadata)
  values
    ('runtime-invariant-old-attempt', now(), array[pg_temp.riv_id(2501)],
      jsonb_build_object('activeAttempts', jsonb_build_array(pg_temp.riv_id(2501) || ':1'))),
    ('runtime-invariant-both-attempts', now(), array[pg_temp.riv_id(2601)],
      jsonb_build_object('activeAttempts',
        jsonb_build_array(pg_temp.riv_id(2601) || ':1', pg_temp.riv_id(2601) || ':2')));

  -- OverdueCheckpointPublication: still pending an hour after its deadline.
  perform pg_temp.riv_run(1711, pg_temp.riv_job(1701, pg_temp.riv_id(17), 'running', 1), 'running', 1);
  set local session_replication_role = replica;
  insert into public.session_checkpoint_publications(run_id, workspace_id, session_id, job_id, attempt_count,
    expected_artifact_version, artifact_md, deadline_at)
  values (pg_temp.riv_id(1711), 'b1b2c3d4-0001-4000-8000-000000000001', pg_temp.riv_id(17), pg_temp.riv_id(1701), 1,
    0, 'Overdue publication', now() - interval '1 hour');
  set local session_replication_role = origin;

  -- RetryLimitExceeded: twenty claims, above any max_retries (at most 10) + 1
  -- (18); the same claims with nineteen release-only deferral credits (19).
  perform pg_temp.riv_job(1801, pg_temp.riv_id(18), 'error', 20);
  perform pg_temp.riv_job(1901, pg_temp.riv_id(19), 'error', 20);
  set local session_replication_role = replica;
  insert into internal.session_job_release_deferrals(job_id, attempt_count, workspace_id, session_id)
  select pg_temp.riv_id(1901), claim, 'b1b2c3d4-0001-4000-8000-000000000001', pg_temp.riv_id(19)
  from generate_series(1, 19) claim;
  set local session_replication_role = origin;

  -- RetryLimitExceeded against a workspace max_retries of 1: three claims on a
  -- job created under that setting (23); the same claims on a job created
  -- before the setting changed, whose governing limit is unknown (24).
  insert into public.workspace_agent_config(workspace_id, key, value_json)
  values ('b1b2c3d4-0001-4000-8000-000000000001', 'max_retries', '1')
  on conflict (workspace_id, key) do update set value_json = excluded.value_json;
  perform pg_temp.riv_job(2301, pg_temp.riv_id(23), 'error', 3);
  perform pg_temp.riv_job(2401, pg_temp.riv_id(24), 'error', 3);
  set local session_replication_role = replica;
  update public.agent_jobs set created_at = now() - interval '1 day' where id = pg_temp.riv_id(2401);
  set local session_replication_role = origin;

  -- RepairBudgetExceeded: two reserved repairs under a one-repair policy (20);
  -- one reserved repair under the same policy (21).
  set local session_replication_role = replica;
  insert into public.execution_policy_revisions(id, workspace_id, revision, requirements, created_by)
  values (pg_temp.riv_id(2001), 'b1b2c3d4-0001-4000-8000-000000000001',
    (select coalesce(max(revision), 0) + 1 from public.execution_policy_revisions
      where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'),
    '{"version":1,"maxRepairAttempts":1,"maxExecutionMs":60000,"maxTotalTokens":null,"maxCostUsd":null}',
    'a1b2c3d4-0001-4000-8000-000000000001');
  set local session_replication_role = origin;
  perform pg_temp.riv_job(2002, pg_temp.riv_id(20), 'queued', 0);
  perform pg_temp.riv_job(2102, pg_temp.riv_id(21), 'queued', 0);
  set local session_replication_role = replica;
  update public.sessions set execution_policy_revision_id = pg_temp.riv_id(2001), execution_repair_attempts = 2
  where id = pg_temp.riv_id(20);
  update public.sessions set execution_policy_revision_id = pg_temp.riv_id(2001), execution_repair_attempts = 1
  where id = pg_temp.riv_id(21);
  set local session_replication_role = origin;
end;
$fixtures$;

-- 3. Each check fires for its fixture and only there ------------------------
select ok(pg_temp.riv_fired('OneActiveJob', pg_temp.riv_id(1)), 'OneActiveJob reports two active jobs');
select ok(not pg_temp.riv_fired('OneActiveJob', pg_temp.riv_id(6)), 'OneActiveJob ignores one active job');
select ok(pg_temp.riv_fired('ReviewHasArtifact', pg_temp.riv_id(2)), 'ReviewHasArtifact reports review without an artifact');
select ok(not pg_temp.riv_fired('ReviewHasArtifact', pg_temp.riv_id(8)), 'ReviewHasArtifact accepts review with an artifact');
select ok(pg_temp.riv_fired('NoStrandedInProgress', pg_temp.riv_id(3)), 'NoStrandedInProgress reports in-progress work with nothing queued');
select ok(not pg_temp.riv_fired('NoStrandedInProgress', pg_temp.riv_id(4)), 'a pending-review gate is not stranded');
select ok(not pg_temp.riv_fired('NoStrandedInProgress', pg_temp.riv_id(5)), 'a paused workflow member is not stranded');
select ok(not pg_temp.riv_fired('NoStrandedInProgress', pg_temp.riv_id(13)), 'queued work is not stranded');
select ok(pg_temp.riv_fired('FrozenHasNoWork', pg_temp.riv_id(6)), 'FrozenHasNoWork reports work on an archived session');
select ok(pg_temp.riv_fired('FrozenHasNoWork', pg_temp.riv_id(7)), 'FrozenHasNoWork reports work on an approved session');
select ok(pg_temp.riv_fired('NoReviewWhileGenerating', pg_temp.riv_id(8)), 'NoReviewWhileGenerating reports review during a running attempt');
select ok(pg_temp.riv_fired('SuccessJobHasSuccessRun', pg_temp.riv_id(901)), 'SuccessJobHasSuccessRun needs the closing attempt''s run');
select ok(not pg_temp.riv_fired('SuccessJobHasSuccessRun', pg_temp.riv_id(1001)), 'SuccessJobHasSuccessRun accepts a successful attempt');
select ok(pg_temp.riv_fired('RunningRunHasRunningJob', pg_temp.riv_id(1111)), 'RunningRunHasRunningJob reports a run that outlived its job');
select ok(not pg_temp.riv_fired('RunningRunHasRunningJob', pg_temp.riv_id(811)), 'RunningRunHasRunningJob accepts a run of a running job');
select ok(pg_temp.riv_fired('StaleQueuedJob', pg_temp.riv_id(1201)), 'StaleQueuedJob reports a job queued for two hours');
select ok(not pg_temp.riv_fired('StaleQueuedJob', pg_temp.riv_id(1301)), 'StaleQueuedJob ignores a fresh job');
select ok(pg_temp.riv_fired('UnsweptStalledJob', pg_temp.riv_id(1401)), 'UnsweptStalledJob reports an abandoned claim');
select ok(not pg_temp.riv_fired('UnsweptStalledJob', pg_temp.riv_id(1501)), 'a fresh heartbeat protects a claim');
select ok(pg_temp.riv_fired('UnsweptStalledJob', pg_temp.riv_id(2501)), 'a heartbeat for an older attempt does not protect the current claim');
select ok(not pg_temp.riv_fired('UnsweptStalledJob', pg_temp.riv_id(2601)), 'a heartbeat that names the current attempt protects it');
select ok(not pg_temp.riv_fired('UnsweptStalledJob', pg_temp.riv_id(1601)), 'a publication before its deadline protects a claim');
select ok(not pg_temp.riv_fired('UnsweptStalledJob', pg_temp.riv_id(801)), 'an active claim is not stalled');
select ok(pg_temp.riv_fired('OverdueCheckpointPublication', pg_temp.riv_id(1711)), 'OverdueCheckpointPublication reports a missed deadline');
select ok(not pg_temp.riv_fired('OverdueCheckpointPublication', pg_temp.riv_id(1611)), 'OverdueCheckpointPublication ignores a future deadline');
select ok(pg_temp.riv_fired('RetryLimitExceeded', pg_temp.riv_id(1801)), 'RetryLimitExceeded reports twenty claims');
select ok(not pg_temp.riv_fired('RetryLimitExceeded', pg_temp.riv_id(1901)), 'release-only deferral credits are not retries');
select ok(pg_temp.riv_fired('RetryLimitExceeded', pg_temp.riv_id(2301)), 'RetryLimitExceeded applies the workspace limit the job ran under');
select ok(not pg_temp.riv_fired('RetryLimitExceeded', pg_temp.riv_id(2401)), 'a limit changed after the job was created is not applied to it');
select ok(pg_temp.riv_fired('RepairBudgetExceeded', pg_temp.riv_id(20)), 'RepairBudgetExceeded reports reservations over the pinned budget');
select ok(not pg_temp.riv_fired('RepairBudgetExceeded', pg_temp.riv_id(21)), 'RepairBudgetExceeded accepts the final slot');
select is_empty($$select check_name, entity_id from internal.runtime_invariant_violations()
  where not (detail ? 'sessionId') or jsonb_typeof(detail) <> 'object'$$,
  'every violation names its session');

-- 4. The monitor RPC records, resolves and reports new violations ----------
set local role service_role;
create temp table riv_first as select * from public.record_runtime_invariant_violations();
reset role;
select ok(exists (select 1 from riv_first where check_name = 'ReviewHasArtifact' and entity_id = pg_temp.riv_id(2)
    and detail ->> 'sessionId' = pg_temp.riv_id(2)::text),
  'the first monitor pass reports a new violation');
select is((select count(*)::integer from riv_first f where not exists (select 1 from riv_baseline b
    where (b.check_name, b.entity_id) = (f.check_name, f.entity_id))),
  (select count(*)::integer from internal.runtime_invariant_violations() v where not exists (select 1 from riv_baseline b
    where (b.check_name, b.entity_id) = (v.check_name, v.entity_id))),
  'the first monitor pass reports each fixture violation once');
set local role service_role;
select is_empty($$select * from public.record_runtime_invariant_violations()$$,
  'an unchanged violation is not reported again');
reset role;
update public.sessions set phase_status = 'rejected' where id = pg_temp.riv_id(2);
set local role service_role;
select is_empty($$select * from public.record_runtime_invariant_violations()$$,
  'a resolved violation is not reported');
reset role;
select ok(exists (select 1 from internal.invariant_violations
    where check_name = 'ReviewHasArtifact' and entity_id = pg_temp.riv_id(2) and resolved_at is not null),
  'the monitor resolves a violation that disappeared');
set local session_replication_role = replica;
update public.sessions set phase_status = 'awaiting_review' where id = pg_temp.riv_id(2);
set local session_replication_role = origin;
set local role service_role;
select results_eq(
  $$select check_name, entity_id from public.record_runtime_invariant_violations()$$,
  $$values ('ReviewHasArtifact'::text, pg_temp.riv_id(2))$$,
  'a violation that returns is reported again');
reset role;
select is((select count(*)::integer from internal.invariant_violations
    where check_name = 'ReviewHasArtifact' and entity_id = pg_temp.riv_id(2)),
  2, 'the ledger keeps the resolved and the reopened violation');
select is((select count(*)::integer from internal.invariant_violations
    where check_name = 'ReviewHasArtifact' and entity_id = pg_temp.riv_id(2) and resolved_at is null),
  1, 'one violation is open at a time');
set local role authenticated;
select throws_ok($$select * from public.record_runtime_invariant_violations()$$, '42501', null,
  'authenticated callers cannot run the monitor');
reset role;

select * from finish();
rollback;
