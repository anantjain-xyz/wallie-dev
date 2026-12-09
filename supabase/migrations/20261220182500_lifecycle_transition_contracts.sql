set lock_timeout = '5s';

-- Lifecycle transition and repair budget contracts.
--
-- Lifecycle columns are written by many RPCs (each redefined across several
-- migrations) and by some direct table writes from TypeScript. Each writer
-- guards its own expected state, but nothing stopped a new or edited writer
-- from moving a row along an edge that no writer intends. These contracts
-- make such writes fail at statement time with SQLSTATE 23514, whoever
-- performs them. Fixtures that write with session_replication_role = replica
-- skip these triggers, as they skip the others.
--
--   1. agent_jobs.status and agent_runs.status move only along the edges in
--      internal.lifecycle_transition_allowed(). Terminal statuses (success,
--      error, canceled) are absorbing, with one proven exception below.
--   2. agent_jobs.attempt_count never decreases.
--   3. No write puts a session in awaiting_review without its artifact.
--   4. sessions.execution_repair_attempts never exceeds the maxRepairAttempts
--      of the pinned execution_policy_revisions row.
--
-- Session phase transitions are deliberately not constrained. approved is not
-- terminal: Linear Rework (apply_linear_session_transition) re-runs an
-- unarchived approved session, and factory workflow join parking restores a
-- recorded previous phase. See docs/architecture/pipeline-worker-lifecycle.md.

-- ---------------------------------------------------------------------------
-- 1-2. Job and run status transitions
-- ---------------------------------------------------------------------------

-- The complete allow-list of status changes. A row whose status does not
-- change is not a transition (complete_session_job_attempt rewrites success to
-- success, and usage accounting updates terminal runs without touching status).
--
-- Every edge out of an active status (queued, started, running) is allowed:
-- this contract makes terminal statuses absorbing and does not narrow the
-- active graph. The only edge out of a terminal status is:
--
--   agent_jobs canceled -> queued: public.control_factory_workflow_lifecycle
--   (latest definition 20261123065157_multi_repository_factory_workflow.sql)
--   resumes a paused factory workflow by requeueing the exact job, at its
--   recorded attempt, that pause retired through cancel_session_job_attempts.
--
-- No agent_runs edge leaves a terminal status. A resumed or retried job gets a
-- fresh run on its next claim.
create function internal.lifecycle_transition_allowed(p_table text, p_from text, p_to text)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select exists (
    select 1
    from (values
      ('agent_jobs', 'queued',   'started'),
      ('agent_jobs', 'queued',   'running'),
      ('agent_jobs', 'queued',   'success'),
      ('agent_jobs', 'queued',   'error'),
      ('agent_jobs', 'queued',   'canceled'),
      ('agent_jobs', 'started',  'queued'),
      ('agent_jobs', 'started',  'running'),
      ('agent_jobs', 'started',  'success'),
      ('agent_jobs', 'started',  'error'),
      ('agent_jobs', 'started',  'canceled'),
      ('agent_jobs', 'running',  'queued'),
      ('agent_jobs', 'running',  'started'),
      ('agent_jobs', 'running',  'success'),
      ('agent_jobs', 'running',  'error'),
      ('agent_jobs', 'running',  'canceled'),
      ('agent_jobs', 'canceled', 'queued'),
      ('agent_runs', 'queued',   'started'),
      ('agent_runs', 'queued',   'running'),
      ('agent_runs', 'queued',   'success'),
      ('agent_runs', 'queued',   'error'),
      ('agent_runs', 'queued',   'canceled'),
      ('agent_runs', 'started',  'queued'),
      ('agent_runs', 'started',  'running'),
      ('agent_runs', 'started',  'success'),
      ('agent_runs', 'started',  'error'),
      ('agent_runs', 'started',  'canceled'),
      ('agent_runs', 'running',  'queued'),
      ('agent_runs', 'running',  'started'),
      ('agent_runs', 'running',  'success'),
      ('agent_runs', 'running',  'error'),
      ('agent_runs', 'running',  'canceled')
    ) as edge(table_name, from_status, to_status)
    where (edge.table_name, edge.from_status, edge.to_status) = (p_table, p_from, p_to)
  )
$$;
revoke all on function internal.lifecycle_transition_allowed(text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function internal.lifecycle_transition_allowed(text, text, text) to service_role;
comment on function internal.lifecycle_transition_allowed(text, text, text) is
  'The allow-list of agent_jobs and agent_runs status edges. Terminal statuses are absorbing except the workflow resume edge agent_jobs canceled -> queued.';

create function internal.enforce_lifecycle_transition()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status is distinct from new.status
    and not internal.lifecycle_transition_allowed(tg_table_name, old.status::text, new.status::text) then
    raise exception 'Illegal lifecycle transition on %.%: % -> %.',
      tg_table_schema, tg_table_name, old.status, new.status
      using errcode = '23514';
  end if;
  if tg_table_name = 'agent_jobs' and new.attempt_count < old.attempt_count then
    raise exception 'Illegal lifecycle transition on %.%: attempt_count % -> % decreases.',
      tg_table_schema, tg_table_name, old.attempt_count, new.attempt_count
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.enforce_lifecycle_transition() from public, anon, authenticated, service_role;

-- zz_ makes these the last BEFORE triggers, so they check the row as other
-- BEFORE triggers left it (record_factory_benchmark_job_terminal rewrites a
-- benchmark job's requeue to error).
create trigger zz_enforce_agent_job_transition
  before update on public.agent_jobs
  for each row
  when (old.status is distinct from new.status or new.attempt_count < old.attempt_count)
  execute function internal.enforce_lifecycle_transition();

create trigger zz_enforce_agent_run_transition
  before update on public.agent_runs
  for each row
  when (old.status is distinct from new.status)
  execute function internal.enforce_lifecycle_transition();

-- ---------------------------------------------------------------------------
-- 3. Review names its artifact
-- ---------------------------------------------------------------------------

-- A trigger, not a CHECK, on purpose: production may hold legacy sessions in
-- awaiting_review with no current_artifact_id (approve_session_stage refuses
-- to guess their identity, and internal.runtime_invariant_violations() reports
-- them as ReviewHasArtifact). Even a NOT VALID CHECK refuses every later write
-- to such a row that keeps it in review: archiving it, or a repair or usage
-- counter update from an RPC. This contract refuses only the writes that
-- create the state: a session entering awaiting_review without an artifact,
-- and a session in review losing its artifact (including the FK's ON DELETE
-- SET NULL when its current artifact is deleted). This change does not clean
-- production data.
create function internal.enforce_session_review_artifact()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'A session in awaiting_review must name its current artifact.'
    using errcode = '23514';
end;
$$;
revoke all on function internal.enforce_session_review_artifact() from public, anon, authenticated, service_role;

-- zz_ orders these after preserve_session_artifact_version_history and the
-- other BEFORE triggers that rewrite the artifact pointer, so they check the
-- row as it will be stored.
create trigger zz_enforce_session_review_artifact_insert
  before insert on public.sessions
  for each row
  when (new.phase_status = 'awaiting_review' and new.current_artifact_id is null)
  execute function internal.enforce_session_review_artifact();

create trigger zz_enforce_session_review_artifact_update
  before update on public.sessions
  for each row
  when (new.phase_status = 'awaiting_review' and new.current_artifact_id is null
    and (old.phase_status is distinct from new.phase_status or old.current_artifact_id is not null))
  execute function internal.enforce_session_review_artifact();

-- ---------------------------------------------------------------------------
-- 4. Repair budget
-- ---------------------------------------------------------------------------

-- The pinned repair limit of an execution policy revision. null means
-- unlimited: no revision, or a revision without a numeric maxRepairAttempts.
-- Revisions are immutable (internal.guard_execution_policy), so the value
-- read here cannot change under a session that pins it.
create function internal.execution_policy_max_repair_attempts(p_policy_revision_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select case when jsonb_typeof(policy.requirements->'maxRepairAttempts') = 'number'
    then (policy.requirements->>'maxRepairAttempts')::integer end
  from public.execution_policy_revisions policy
  where policy.id = p_policy_revision_id
$$;
revoke all on function internal.execution_policy_max_repair_attempts(uuid)
  from public, anon, authenticated, service_role;
grant execute on function internal.execution_policy_max_repair_attempts(uuid) to service_role;

-- One place for RPCs to read a session's repair budget. The `>= max_repairs`
-- checks in reserve_session_repair_attempt, reject_session_stage and
-- apply_linear_session_transition predate it; new or redefined RPCs should
-- read this instead of repeating the comparison. exhausted is true when one
-- more repair would exceed the pinned limit.
create function internal.session_repair_budget_state(p_session_id uuid)
returns table (
  execution_policy_revision_id uuid,
  max_repair_attempts integer,
  repair_attempts integer,
  exhausted boolean
)
language sql
stable
set search_path = ''
as $$
  select s.execution_policy_revision_id, budget.max_repair_attempts, s.execution_repair_attempts,
    coalesce(s.execution_repair_attempts >= budget.max_repair_attempts, false)
  from public.sessions s
  cross join lateral (
    select internal.execution_policy_max_repair_attempts(s.execution_policy_revision_id) as max_repair_attempts
  ) budget
  where s.id = p_session_id
$$;
revoke all on function internal.session_repair_budget_state(uuid)
  from public, anon, authenticated, service_role;
grant execute on function internal.session_repair_budget_state(uuid) to service_role;

-- The backstop for every repair reservation. On UPDATE it runs only when the
-- counter or the pinned revision changes, so an unrelated write to a legacy
-- session that is already over its limit still succeeds, while any further
-- reservation on it fails.
create function internal.enforce_session_repair_budget()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  max_repairs integer := internal.execution_policy_max_repair_attempts(new.execution_policy_revision_id);
begin
  if new.execution_repair_attempts > max_repairs then
    raise exception 'Session repair attempts exceed the pinned execution budget: % > maxRepairAttempts %.',
      new.execution_repair_attempts, max_repairs
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.enforce_session_repair_budget() from public, anon, authenticated, service_role;

-- zz_ orders these after pin_session_execution_policy, which pins the
-- revision on INSERT.
create trigger zz_enforce_session_repair_budget_insert
  before insert on public.sessions
  for each row
  when (new.execution_repair_attempts > 0)
  execute function internal.enforce_session_repair_budget();

create trigger zz_enforce_session_repair_budget_update
  before update on public.sessions
  for each row
  when (new.execution_repair_attempts is distinct from old.execution_repair_attempts
    or new.execution_policy_revision_id is distinct from old.execution_policy_revision_id)
  execute function internal.enforce_session_repair_budget();
