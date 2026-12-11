-- Lifecycle transition and repair budget contracts
-- (migration 20261220182500_lifecycle_transition_contracts).
--
-- Each illegal edge is attempted with a direct UPDATE and must raise 23514.
-- Each edge the lifecycle RPCs use must still succeed. Fixtures write through
-- the triggers (no session_replication_role = replica) unless a step says
-- otherwise, and every fixture ends terminal and archived so the runtime
-- invariant oracle sees a consistent state.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- 1. Catalog contract ------------------------------------------------------
select ok(not has_function_privilege('authenticated', 'internal.lifecycle_transition_allowed(text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'internal.lifecycle_transition_allowed(text,text,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'internal.session_repair_budget_state(uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'internal.session_repair_budget_state(uuid)', 'EXECUTE'),
  'the contract helpers are private to the service role');
select ok((select not prosecdef and proconfig @> array['search_path=""']
    from pg_catalog.pg_proc where oid = 'internal.enforce_lifecycle_transition()'::regprocedure)
  and (select not prosecdef and proconfig @> array['search_path=""']
    from pg_catalog.pg_proc where oid = 'internal.enforce_session_repair_budget()'::regprocedure),
  'the contract triggers run as the invoker with an empty search_path');
select is((select count(*)::integer from pg_catalog.pg_trigger
    where tgname in ('zz_enforce_agent_job_transition', 'zz_enforce_agent_run_transition',
      'zz_enforce_session_repair_budget_insert', 'zz_enforce_session_repair_budget_update',
      'zz_enforce_session_review_artifact_insert', 'zz_enforce_session_review_artifact_update')
      and tgenabled = 'O'),
  6, 'the transition, budget and review artifact triggers are installed');
select ok((select not prosecdef and proconfig @> array['search_path=""']
    from pg_catalog.pg_proc where oid = 'internal.enforce_session_review_artifact()'::regprocedure),
  'the review artifact trigger runs as the invoker with an empty search_path');

-- The allow-list holds exactly the active-origin edges and one terminal exit.
with statuses(status) as (values ('queued'), ('started'), ('running'), ('success'), ('error'), ('canceled')),
edges as (
  select tables.table_name, source.status as from_status, target.status as to_status
  from (values ('agent_jobs'), ('agent_runs')) tables(table_name)
  cross join statuses source cross join statuses target
  where source.status <> target.status
    and internal.lifecycle_transition_allowed(tables.table_name, source.status, target.status)
)
select is(
  (select array_agg(edge order by edge) from (
    select format('%s %s->%s', table_name, from_status, to_status) as edge
    from edges where from_status in ('success', 'error', 'canceled')) terminal_exits),
  array['agent_jobs canceled->queued'],
  'workflow resume is the only edge out of a terminal job or run status');
select is(
  (select count(*)::integer from (values ('agent_jobs'), ('agent_runs')) tables(table_name)
    cross join (values ('queued'), ('started'), ('running')) source(status)
    cross join (values ('queued'), ('started'), ('running'), ('success'), ('error'), ('canceled')) target(status)
    where source.status <> target.status
      and internal.lifecycle_transition_allowed(tables.table_name, source.status, target.status)),
  30, 'every edge out of an active status is allowed');

-- 2. Fixtures --------------------------------------------------------------
create function pg_temp.tc_id(n integer) returns uuid language sql immutable as $$
  select ('7c7c0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.tc_session(n integer) returns uuid language sql as $$
  insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id)
  select pg_temp.tc_id(n), stage.workspace_id, 99008000 + n, 'Transition fixture ' || n,
    'Transition contract fixture.', 'c1b2c3d4-0001-4000-8000-000000000001', stage.pipeline_id, stage.id
  from public.pipeline_stages stage join public.pipelines pipeline on pipeline.id = stage.pipeline_id
  where stage.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and pipeline.is_default and stage.slug = 'plan'
  returning id
$$;
create function pg_temp.tc_job(n integer, owner uuid, job_status public.agent_job_status, attempts integer)
returns uuid language sql as $$
  insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, stage_name, trigger_type,
    status, attempt_count, git_continuity_release_revision)
  select pg_temp.tc_id(n), session.workspace_id, session.id, stage.id, stage.slug, stage.name, 'assignment',
    job_status, attempts, (select revision from public.get_git_continuity_release_state())
  from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
  where session.id = owner
  returning id
$$;
create function pg_temp.tc_run(n integer, job_id uuid, run_status public.agent_run_status, attempts integer)
returns uuid language sql as $$
  insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, stage_name,
    model_provider, model_name, run_type, status, attempt_count)
  select pg_temp.tc_id(n), job.workspace_id, job.session_id, job.id, job.stage_id, job.stage_slug, job.stage_name,
    'codex', 'gpt-5.5', 'project', run_status, attempts
  from public.agent_jobs job where job.id = job_id
  returning id
$$;
-- Runs a statement as service_role and returns its SQLSTATE ('00000' on success).
create function pg_temp.tc_as_service(statement text) returns text language plpgsql as $$
begin
  begin
    set local role service_role;
    execute statement;
    reset role;
    return '00000';
  exception when others then
    return sqlstate;
  end;
end;
$$;

do $fixtures$
begin
  perform pg_temp.tc_session(n) from generate_series(1, 14) n;
  -- Sessions 1-3: one terminal job each, with the run its status implies.
  perform pg_temp.tc_run(111, pg_temp.tc_job(101, pg_temp.tc_id(1), 'success', 1), 'success', 1);
  perform pg_temp.tc_run(211, pg_temp.tc_job(201, pg_temp.tc_id(2), 'error', 1), 'error', 1);
  perform pg_temp.tc_run(311, pg_temp.tc_job(301, pg_temp.tc_id(3), 'canceled', 1), 'canceled', 1);
end;
$fixtures$;

-- 3. Terminal job statuses are absorbing -----------------------------------
select throws_ok(
  format('update public.agent_jobs set status = %L where id = %L', edge.to_status, pg_temp.tc_id(edge.job)),
  '23514',
  format('Illegal lifecycle transition on public.agent_jobs: %s -> %s.', edge.from_status, edge.to_status),
  format('agent_jobs %s -> %s is refused', edge.from_status, edge.to_status))
from (values
  (101, 'success', 'queued'), (101, 'success', 'started'), (101, 'success', 'running'),
  (101, 'success', 'error'), (101, 'success', 'canceled'),
  (201, 'error', 'queued'), (201, 'error', 'started'), (201, 'error', 'running'),
  (201, 'error', 'success'), (201, 'error', 'canceled'),
  (301, 'canceled', 'started'), (301, 'canceled', 'running'),
  (301, 'canceled', 'success'), (301, 'canceled', 'error')
) as edge(job, from_status, to_status);

select is((select array_agg(status::text order by id) from public.agent_jobs
    where id in (pg_temp.tc_id(101), pg_temp.tc_id(201), pg_temp.tc_id(301))),
  array['success', 'error', 'canceled'], 'refused updates leave terminal jobs unchanged');

select lives_ok(
  format('update public.agent_jobs set finished_at = now(), last_error = %L where id = %L',
    'Recorded after the fact.', pg_temp.tc_id(201)),
  'a terminal job still accepts writes that keep its status');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = coalesce(finished_at, now()) where id = %L',
    'success', pg_temp.tc_id(101)),
  'success -> success is not a transition (complete_session_job_attempt is idempotent)');

-- 4. Edges the lifecycle RPCs use ------------------------------------------
-- Session 4: claim, release deferral, reclaim, failure.
select lives_ok(format('select pg_temp.tc_job(401, %L, %L, 0)', pg_temp.tc_id(4), 'queued'),
  'a queued job can be inserted');
select lives_ok(
  format('update public.agent_jobs set status = %L, attempt_count = attempt_count + 1, started_at = now() where id = %L',
    'running', pg_temp.tc_id(401)),
  'queued -> running with attempt_count + 1 (claim_next_agent_job)');
select lives_ok(
  format('update public.agent_jobs set status = %L, started_at = null, finished_at = null where id = %L',
    'queued', pg_temp.tc_id(401)),
  'running -> queued (defer_session_job_for_continuity_release, retrying fail_session_job_attempt)');
select lives_ok(
  format('update public.agent_jobs set status = %L, attempt_count = attempt_count + 1 where id = %L',
    'running', pg_temp.tc_id(401)),
  'queued -> running again for the next attempt');
select lives_ok(format('select pg_temp.tc_run(411, %L, %L, 2)', pg_temp.tc_id(401), 'running'),
  'the attempt has a running run');
select lives_ok(
  format('update public.agent_runs set status = %L, finished_at = now() where id = %L', 'error', pg_temp.tc_id(411)),
  'agent_runs running -> error (fail_session_job_attempt)');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = now() where id = %L', 'error', pg_temp.tc_id(401)),
  'running -> error (fail_session_job_attempt without retry)');

-- Session 5: pause retires the job, resume requeues it, the next attempt succeeds.
select lives_ok(format('select pg_temp.tc_job(501, %L, %L, 1)', pg_temp.tc_id(5), 'queued'),
  'a queued job with one earlier attempt can be inserted');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = now() where id = %L', 'canceled', pg_temp.tc_id(501)),
  'queued -> canceled (cancel_session_job_attempts)');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = null, scheduled_at = null, started_at = null, last_error = null where id = %L',
    'queued', pg_temp.tc_id(501)),
  'canceled -> queued at the same attempt (control_factory_workflow_lifecycle resume)');
select lives_ok(
  format('update public.agent_jobs set status = %L, attempt_count = 2 where id = %L', 'running', pg_temp.tc_id(501)),
  'the resumed job is claimed again');
select lives_ok(format('select pg_temp.tc_run(511, %L, %L, null)', pg_temp.tc_id(501), 'queued'),
  'a queued placeholder run can be inserted');
select lives_ok(
  format('update public.agent_runs set status = %L, attempt_count = 2, started_at = now() where id = %L',
    'running', pg_temp.tc_id(511)),
  'agent_runs queued -> running (start_session_job_attempt)');
select lives_ok(
  format('update public.agent_runs set status = %L, finished_at = now() where id = %L', 'success', pg_temp.tc_id(511)),
  'agent_runs running -> success (publish_session_job_attempt)');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = now() where id = %L', 'success', pg_temp.tc_id(501)),
  'running -> success (complete_session_job_attempt)');
select lives_ok(
  format('update public.agent_runs set last_activity_at = now(), input_tokens = 10, output_tokens = 5 where id = %L',
    pg_temp.tc_id(511)),
  'a terminal run still accepts usage and activity writes');

-- Session 6: rejection settles an unclaimed job and its placeholder run.
select lives_ok(format('select pg_temp.tc_run(611, pg_temp.tc_job(601, %L, %L, 0), %L, null)',
    pg_temp.tc_id(6), 'queued', 'queued'),
  'a queued job with a placeholder run can be inserted');
select lives_ok(
  format('update public.agent_runs set status = %L, finished_at = now() where id = %L', 'canceled', pg_temp.tc_id(611)),
  'agent_runs queued -> canceled (reject_session_stage)');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = now() where id = %L', 'error', pg_temp.tc_id(601)),
  'queued -> error (reject_session_stage)');

-- Session 7: the cancel RPC moves a running job and run to canceled, as service_role.
select lives_ok(format('select pg_temp.tc_run(711, pg_temp.tc_job(701, %L, %L, 1), %L, 1)',
    pg_temp.tc_id(7), 'running', 'running'),
  'a running job with a running run can be inserted');
select is(pg_temp.tc_as_service(format(
    'select public.cancel_session_job_attempts(%L, %L, %L, null, false)',
    pg_temp.tc_id(7), 'b1b2c3d4-0001-4000-8000-000000000001', 'Transition contract cancel')),
  '00000', 'cancel_session_job_attempts still cancels a running attempt');
select is((select array[job.status::text, run.status::text] from public.agent_jobs job
    join public.agent_runs run on run.agent_job_id = job.id where job.id = pg_temp.tc_id(701)),
  array['canceled', 'canceled'], 'the RPC left the job and run canceled');
select is(pg_temp.tc_as_service(format('update public.agent_jobs set status = %L where id = %L',
    'running', pg_temp.tc_id(701))),
  '23514', 'service_role direct writes are held to the same contract');

-- 5. attempt_count never decreases -----------------------------------------
select lives_ok(format('select pg_temp.tc_job(801, %L, %L, 2)', pg_temp.tc_id(8), 'running'),
  'a running job at attempt 2 can be inserted');
select throws_ok(
  format('update public.agent_jobs set attempt_count = 1 where id = %L', pg_temp.tc_id(801)),
  '23514', 'Illegal lifecycle transition on public.agent_jobs: attempt_count 2 -> 1 decreases.',
  'attempt_count cannot decrease');
select throws_ok(
  format('update public.agent_jobs set status = %L, attempt_count = 0 where id = %L', 'queued', pg_temp.tc_id(801)),
  '23514', 'Illegal lifecycle transition on public.agent_jobs: attempt_count 2 -> 0 decreases.',
  'attempt_count cannot decrease along an allowed status edge');
select lives_ok(
  format('update public.agent_jobs set attempt_count = 2 where id = %L', pg_temp.tc_id(801)),
  'attempt_count may be rewritten unchanged');
select lives_ok(
  format('update public.agent_jobs set attempt_count = 3 where id = %L', pg_temp.tc_id(801)),
  'attempt_count may increase');
select lives_ok(
  format('update public.agent_jobs set status = %L, finished_at = now() where id = %L', 'canceled', pg_temp.tc_id(801)),
  'running -> canceled');

-- 6. Terminal run statuses are absorbing -----------------------------------
select throws_ok(
  format('update public.agent_runs set status = %L where id = %L', edge.to_status, pg_temp.tc_id(edge.run)),
  '23514',
  format('Illegal lifecycle transition on public.agent_runs: %s -> %s.', edge.from_status, edge.to_status),
  format('agent_runs %s -> %s is refused', edge.from_status, edge.to_status))
from (values
  (111, 'success', 'queued'), (111, 'success', 'started'), (111, 'success', 'running'),
  (111, 'success', 'error'), (111, 'success', 'canceled'),
  (211, 'error', 'queued'), (211, 'error', 'started'), (211, 'error', 'running'),
  (211, 'error', 'success'), (211, 'error', 'canceled'),
  (311, 'canceled', 'queued'), (311, 'canceled', 'started'), (311, 'canceled', 'running'),
  (311, 'canceled', 'success'), (311, 'canceled', 'error')
) as edge(run, from_status, to_status);

select is((select array_agg(status::text order by id) from public.agent_runs
    where id in (pg_temp.tc_id(111), pg_temp.tc_id(211), pg_temp.tc_id(311))),
  array['success', 'error', 'canceled'], 'refused updates leave terminal runs unchanged');

-- 7. A session in review names its artifact --------------------------------
select throws_ok(
  format('update public.sessions set phase_status = %L where id = %L', 'awaiting_review', pg_temp.tc_id(9)),
  '23514', null, 'review without current_artifact_id is refused');
select throws_ok(
  format($sql$insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id,
      pipeline_id, current_stage_id, phase_status)
    select %L, workspace_id, 99008099, 'Review fixture', 'Review fixture.', creator_member_id,
      pipeline_id, current_stage_id, 'awaiting_review' from public.sessions where id = %L$sql$,
    pg_temp.tc_id(99), pg_temp.tc_id(9)),
  '23514', null, 'a new session cannot start in review without an artifact');
-- Production may still hold a legacy session in review without an artifact.
-- Such a row stays writable: only the writes that create the state are refused.
do $legacy$
begin
  set local session_replication_role = replica;
  update public.sessions set phase_status = 'awaiting_review' where id = pg_temp.tc_id(10);
  set local session_replication_role = origin;
end;
$legacy$;
select lives_ok(
  format('update public.sessions set title = %L where id = %L', 'Legacy review fixture', pg_temp.tc_id(10)),
  'a legacy review row without an artifact still accepts writes that keep it in review');
select lives_ok(
  format('update public.sessions set phase_status = %L where id = %L', 'in_progress', pg_temp.tc_id(10)),
  'a legacy review row without an artifact can leave review');
select throws_ok(
  format('update public.sessions set phase_status = %L where id = %L', 'awaiting_review', pg_temp.tc_id(10)),
  '23514', null, 'once out of review it cannot re-enter review without an artifact');

insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.tc_id(1011), session.workspace_id, session.id, session.current_stage_id, stage.slug, 1,
  to_jsonb('# Review fixture'::text)
from public.sessions session
join public.pipeline_stages stage on stage.id = session.current_stage_id
where session.id = pg_temp.tc_id(10);
select lives_ok(
  format('update public.sessions set phase_status = %L, current_artifact_id = %L where id = %L',
    'awaiting_review', pg_temp.tc_id(1011), pg_temp.tc_id(10)),
  'a session enters review together with its artifact');
select throws_ok(
  format('update public.sessions set current_artifact_id = null where id = %L', pg_temp.tc_id(10)),
  '23514', null, 'a session in review cannot lose its artifact');
select throws_ok(
  format('delete from public.session_artifacts where id = %L', pg_temp.tc_id(1011)),
  '23514', null, 'deleting the current review artifact is refused through the pointer reset');
select is((select array[phase_status::text, current_artifact_id::text] from public.sessions where id = pg_temp.tc_id(10)),
  array['awaiting_review', pg_temp.tc_id(1011)::text],
  'refused writes leave the review and its artifact in place');

-- 8. Repair attempts never exceed the pinned budget ------------------------
-- Session 11 has no execution policy, so its repairs are unlimited.
select is((select execution_policy_revision_id from public.sessions where id = pg_temp.tc_id(11)),
  null, 'session 11 was created before any execution policy');
select lives_ok(
  format('update public.sessions set execution_repair_attempts = 50 where id = %L', pg_temp.tc_id(11)),
  'a session without a pinned policy has no repair ceiling');

create temp table tc_policy as select * from public.save_execution_policy(
  'b1b2c3d4-0001-4000-8000-000000000001', 'a1b2c3d4-0001-4000-8000-000000000001', 0,
  jsonb_build_object('version', 1, 'maxRepairAttempts', 2, 'maxExecutionMs', 3600000,
    'maxTotalTokens', null, 'maxCostUsd', null));
select lives_ok('select pg_temp.tc_session(15)', 'a session created after the save pins the policy');
select is((select execution_policy_revision_id from public.sessions where id = pg_temp.tc_id(15)),
  (select id from tc_policy), 'the new session pinned the current revision');
select is((select row(max_repair_attempts, repair_attempts, exhausted)::text
    from internal.session_repair_budget_state(pg_temp.tc_id(15))),
  row(2, 0, false)::text, 'the budget helper reports the pinned limit and count');

select lives_ok(
  format('update public.sessions set execution_repair_attempts = 2 where id = %L', pg_temp.tc_id(15)),
  'repair attempts may reach the pinned limit');
select is((select row(max_repair_attempts, repair_attempts, exhausted)::text
    from internal.session_repair_budget_state(pg_temp.tc_id(15))),
  row(2, 2, true)::text, 'the budget helper reports exhaustion at the limit');
select throws_ok(
  format('update public.sessions set execution_repair_attempts = 3 where id = %L', pg_temp.tc_id(15)),
  '23514', 'Session repair attempts exceed the pinned execution budget: 3 > maxRepairAttempts 2.',
  'repair attempts cannot pass the pinned limit');
select lives_ok(
  format('update public.sessions set title = %L where id = %L', 'Renamed at the limit', pg_temp.tc_id(15)),
  'a session at its limit still accepts unrelated writes');
-- The reservation RPC refuses at the limit and records exhaustion instead.
select is(internal.reserve_session_repair_attempt(pg_temp.tc_id(15), 'b1b2c3d4-0001-4000-8000-000000000001'),
  false, 'reserve_session_repair_attempt refuses at the pinned limit');
select is((select row(execution_repair_attempts, execution_exhaustion_code)::text
    from public.sessions where id = pg_temp.tc_id(15)),
  row(2, 'repair_attempts')::text, 'the refused reservation exhausted the session without counting a repair');
select throws_ok(
  format($sql$insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id,
      pipeline_id, current_stage_id, execution_repair_attempts)
    select %L, workspace_id, 99008098, 'Budget fixture', 'Budget fixture.', creator_member_id,
      pipeline_id, current_stage_id, 3 from public.sessions where id = %L$sql$,
    pg_temp.tc_id(98), pg_temp.tc_id(15)),
  '23514', 'Session repair attempts exceed the pinned execution budget: 3 > maxRepairAttempts 2.',
  'a session cannot be inserted over its pinned limit');

-- Session 16 reserves through the RPC up to its limit.
select lives_ok('select pg_temp.tc_session(16)', 'a second budgeted session');
select is(internal.reserve_session_repair_attempt(pg_temp.tc_id(16), 'b1b2c3d4-0001-4000-8000-000000000001'),
  true, 'the first reservation succeeds');
select is(internal.reserve_session_repair_attempt(pg_temp.tc_id(16), 'b1b2c3d4-0001-4000-8000-000000000001'),
  true, 'the reservation that reaches the limit succeeds');
select is(internal.reserve_session_repair_attempt(pg_temp.tc_id(16), 'b1b2c3d4-0001-4000-8000-000000000001'),
  false, 'the reservation past the limit refuses');
select is((select execution_repair_attempts from public.sessions where id = pg_temp.tc_id(16)),
  2, 'the reserved count stops at the limit');

-- 9. Leave every fixture terminal and archived -----------------------------
do $cleanup$
begin
  update public.agent_runs set status = 'canceled', finished_at = now()
  where session_id in (select pg_temp.tc_id(n) from generate_series(1, 16) n)
    and status in ('queued', 'started', 'running');
  update public.agent_jobs set status = 'canceled', finished_at = now()
  where session_id in (select pg_temp.tc_id(n) from generate_series(1, 16) n)
    and status in ('queued', 'started', 'running');
  update public.sessions set archived_at = now()
  where id in (select pg_temp.tc_id(n) from generate_series(1, 16) n);
end;
$cleanup$;

select * from finish();
rollback;
