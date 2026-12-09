set local lock_timeout = '5s';

-- Runtime invariant monitor.
--
-- docs/architecture/tla/SessionLifecycle.tla states the session lifecycle
-- invariants, and TLC checks them against the model. Until now only
-- OneActiveJob was enforced on real rows (agent_jobs_active_session_idx), so a
-- violation such as the NoReviewWhileGenerating race closed by
-- 20261219140000_clear_review_gate_on_attempt_start.sql was reported by
-- nothing. This migration adds:
--
--   1. internal.runtime_invariant_violations(): one read-only query per model
--      invariant and per operational check. pgTAP asserts it at the end of
--      every scenario file (scripts/check-db-tests.ts).
--   2. internal.invariant_violations and public.record_runtime_invariant_violations():
--      the worker maintenance loop records the current violations, resolves
--      the ones that disappeared, and logs the new ones.
--
-- Nothing here constrains or repairs a row. Existing rows that violate a check
-- (for example legacy sessions in review without current_artifact_id, which
-- approve_session_stage still tolerates) are only reported.
--
-- Every row's detail carries sessionId, so a violation can be traced (and the
-- pgTAP oracle can attribute it) to its session.
--
-- Model variable -> table mapping (also in docs/architecture/tla/README.md):
--
--   phase      sessions.phase_status
--   archived   sessions.archived_at is not null
--   stage      sessions.current_stage_id
--   ver        sessions.current_artifact_version
--   curArt     sessions.current_artifact_id (0 = null)
--   jobs       agent_jobs rows of the session (agent_jobs.session_id); attempt =
--              attempt_count, stage = stage_id. The model's "running" job is
--              the claimed statuses 'started' (legacy) and 'running', so
--              ActiveStatus is queued/started/running, exactly the predicate of
--              agent_jobs_active_session_idx.
--   runs       agent_runs rows (agent_job_id, attempt_count, status). The
--              unbound queued placeholder (model attempt 0) has
--              attempt_count null. The model's "running" run is 'started' or
--              'running'.
--   gate       session_pr_sync.pending_review_artifact_id (0 = null or no row).
--              An active review-ready hold always holds the same artifact, so
--              it is covered by the gate.
--   maxVer,    session_artifacts versions; no invariant reads them.
--   nArt
--   wk         worker claims live in process memory and worker_heartbeats; no
--              model invariant reads them. The UnsweptStalledJob operational
--              check covers abandoned claims.
--
-- ApprovedIsTerminal is deliberately not checked: Linear Rework
-- (apply_linear_session_transition) re-runs an approved, unarchived session.
--
-- Scope notes for features the model leaves out:
--   * Factory workflows (internal.factory_workflow_executions, with their
--     delegated children and repository validation sessions) dispatch their
--     members' work from durable workflow obligations. Pausing retires running
--     attempts without parking the session (cancel_session_job_attempts with
--     p_park_phase_status false), after resume maintenance requeues each
--     obligation in turn, and canceling optional branch work leaves the
--     delegated child in progress, so a member of a running or paused
--     workflow can be in progress with no active job. Those members are exempt from
--     NoStrandedInProgress; members of a paused workflow are also exempt from
--     StaleQueuedJob. Cancel parks its members, so they are checked.
--   * Runs without agent_job_id predate the job queue and belong to no model
--     job; NoReviewWhileGenerating and RunningRunHasRunningJob read job-owned
--     runs only.
--   * NoReviewWhileGenerating ignores the model's attempt > 0 conjunct: a
--     placeholder run is only ever queued, so any started or running run is
--     a generation (legacy runs without an attempt included).
--
-- Operational thresholds, and where they come from:
--   * StaleQueuedJob: a queued job that has been ready to claim for more than
--     1 hour (two default attempt timeouts, DEFAULT_WORKER_JOB_TIMEOUT_MS = 30
--     minutes in src/env/worker.ts). Ready means after its retry backoff
--     (scheduled_at) and its last requeue (updated_at).
--   * UnsweptStalledJob: a claimed job that the stall sweep should already
--     have recovered. src/worker/stall-detector.ts fails an attempt once no
--     heartbeat fresher than FRESH_WORKER_HEARTBEAT_MS (60 seconds) lists it
--     and its activity is older than the stall timeout (pinned
--     agent.stallTimeoutMs, else workspace stall_timeout_ms, else 15 minutes
--     as in src/worker/config.ts), unless its checkpoint publication is still
--     before its deadline. The check adds a 5-minute sweep allowance: Node
--     sweeps every 30 seconds and Cloudflare once per 60-second maintenance
--     tick, but Cloudflare runs maintenance steps serially with a 5-minute
--     step timeout, so a slow earlier step can delay the sweep by that much.
--   * OverdueCheckpointPublication: a pending or claimed publication more than
--     the same 5-minute allowance past its deadline_at. The checkpoint
--     publication drain marks such rows stale on its next pass.
--   * RetryLimitExceeded: effective attempts above max_retries + 1. Effective
--     attempts exclude release-only deferral credits
--     (internal.session_job_release_deferrals) and workflow resume restarts,
--     which fail_session_job_attempt and control_factory_workflow_lifecycle
--     do not count as retries. max_retries resolves like the stall detector:
--     pinned agent.maxRetries (0 for benchmark trials), else workspace
--     max_retries, else 3. An unpinned job is skipped when the workspace
--     setting changed after the job was created: the limit it ran under is
--     unknown.
--   * RepairBudgetExceeded: sessions.execution_repair_attempts above the
--     pinned execution_policy_revisions maxRepairAttempts.
--
-- The stall detector's pinned recovery settings for one job (at most one row;
-- rows 1 keeps the planner's estimate, and with it the JIT decision, honest).
-- A pinned definition that can no longer be read raises in
-- internal.pinned_session_execution_definition; the monitor then falls back to
-- the workspace setting instead of failing every other check.
create function internal.runtime_invariant_recovery_settings(p_job_id uuid)
returns table(stall_timeout_ms integer, max_retries integer)
language plpgsql stable security invoker rows 1 set search_path = '' as $$
begin
  return query
    select settings.stall_timeout_ms, settings.max_retries
    from public.pinned_job_recovery_settings settings
    where settings.job_id = p_job_id;
exception when others then
  return;
end;
$$;
revoke all on function internal.runtime_invariant_recovery_settings(uuid) from public, anon, authenticated, service_role;

-- jit = off: the query is a union of small indexed probes; compiling it costs
-- far more than running it.
create function internal.runtime_invariant_violations()
returns table(check_name text, entity_id uuid, detail jsonb)
language sql stable security definer set search_path = '' set jit = off as $$
  with workflow_sessions as (
    select workflow.root_session_id as session_id, workflow.lifecycle_status
    from internal.factory_workflow_executions workflow
    union
    select delegation.child_session_id, workflow.lifecycle_status
    from internal.factory_workflow_delegations delegation
    join internal.factory_workflow_executions workflow on workflow.root_session_id = delegation.root_session_id
    union
    select validation.session_id, workflow.lifecycle_status
    from internal.factory_workflow_repository_validation_jobs validation
    join internal.factory_workflow_executions workflow on workflow.root_session_id = validation.root_session_id
  )
  -- OneActiveJob == Cardinality(ActiveJobs) <= 1
  select 'OneActiveJob', job.session_id,
    jsonb_build_object('sessionId', job.session_id, 'workspaceIds', jsonb_agg(distinct job.workspace_id),
      'jobIds', jsonb_agg(job.id order by job.id))
  from public.agent_jobs job
  where job.status in ('queued', 'started', 'running')
  group by job.session_id
  having count(*) > 1

  union all
  -- ReviewHasArtifact == phase = "awaiting_review" => curArt # 0
  select 'ReviewHasArtifact', session.id,
    jsonb_build_object('sessionId', session.id, 'workspaceId', session.workspace_id, 'stageId', session.current_stage_id,
      'artifactVersion', session.current_artifact_version, 'archived', session.archived_at is not null)
  from public.sessions session
  where session.phase_status = 'awaiting_review' and session.current_artifact_id is null

  union all
  -- NoStrandedInProgress ==
  --   (phase = "in_progress" /\ ~archived) => (ActiveJobs # {} \/ gate # 0)
  select 'NoStrandedInProgress', session.id,
    jsonb_build_object('sessionId', session.id, 'workspaceId', session.workspace_id, 'stageId', session.current_stage_id,
      'artifactId', session.current_artifact_id, 'updatedAt', session.updated_at)
  from public.sessions session
  where session.phase_status = 'in_progress' and session.archived_at is null
    and not exists (
      select 1 from public.agent_jobs job
      where job.session_id = session.id and job.status in ('queued', 'started', 'running'))
    and not exists (
      select 1 from public.session_pr_sync sync
      where sync.session_id = session.id and sync.pending_review_artifact_id is not null)
    and not exists (select 1 from workflow_sessions member
      where member.session_id = session.id and member.lifecycle_status in ('running', 'paused'))

  union all
  -- FrozenHasNoWork == (archived \/ phase = "approved") => ActiveJobs = {}
  select 'FrozenHasNoWork', session.id,
    jsonb_build_object('sessionId', session.id, 'workspaceId', session.workspace_id, 'phase', session.phase_status,
      'archived', session.archived_at is not null,
      'jobIds', (select jsonb_agg(job.id order by job.id) from public.agent_jobs job
        where job.session_id = session.id and job.status in ('queued', 'started', 'running')))
  from public.sessions session
  where (session.archived_at is not null or session.phase_status = 'approved')
    and exists (
      select 1 from public.agent_jobs job
      where job.session_id = session.id and job.status in ('queued', 'started', 'running'))

  union all
  -- NoReviewWhileGenerating == phase = "awaiting_review" =>
  --   ~\E r \in RunIds : runs[r].attempt > 0 /\ runs[r].status = "running"
  select 'NoReviewWhileGenerating', session.id,
    jsonb_build_object('sessionId', session.id, 'workspaceId', session.workspace_id, 'artifactId', session.current_artifact_id,
      'runIds', (select jsonb_agg(run.id order by run.id) from public.agent_runs run
        where run.session_id = session.id and run.agent_job_id is not null and run.status in ('started', 'running')))
  from public.sessions session
  where session.phase_status = 'awaiting_review'
    and exists (
      select 1 from public.agent_runs run
      where run.session_id = session.id and run.agent_job_id is not null and run.status in ('started', 'running'))

  union all
  -- SuccessJobHasSuccessRun == \A j : jobs[j].status = "success" =>
  --   \E r \in RunsOf(j) : runs[r].attempt = jobs[j].attempt /\ runs[r].status = "success"
  -- The placeholder's null attempt_count is the model's attempt 0.
  select 'SuccessJobHasSuccessRun', job.id,
    jsonb_build_object('workspaceId', job.workspace_id, 'sessionId', job.session_id,
      'attemptCount', job.attempt_count, 'finishedAt', job.finished_at)
  from public.agent_jobs job
  where job.status = 'success'
    and not exists (
      select 1 from public.agent_runs run
      where run.agent_job_id = job.id and coalesce(run.attempt_count, 0) = job.attempt_count
        and run.status = 'success')

  union all
  -- RunningRunHasRunningJob == \A r : runs[r].status = "running" =>
  --   jobs[runs[r].job].status = "running"
  select 'RunningRunHasRunningJob', run.id,
    jsonb_build_object('workspaceId', run.workspace_id, 'sessionId', run.session_id,
      'jobId', run.agent_job_id, 'runStatus', run.status, 'attemptCount', run.attempt_count,
      'jobStatus', (select job.status from public.agent_jobs job where job.id = run.agent_job_id))
  from public.agent_runs run
  where run.status in ('started', 'running') and run.agent_job_id is not null
    and not exists (
      select 1 from public.agent_jobs job
      where job.id = run.agent_job_id and job.status in ('started', 'running'))

  union all
  -- Operational: a queued job ready to claim for more than an hour.
  select 'StaleQueuedJob', job.id,
    jsonb_build_object('workspaceId', job.workspace_id, 'sessionId', job.session_id,
      'readySince', ready.since, 'attemptCount', job.attempt_count)
  from public.agent_jobs job
  cross join lateral (
    select greatest(job.created_at, job.updated_at, coalesce(job.scheduled_at, job.created_at)) as since
  ) ready
  where job.status = 'queued' and ready.since < now() - interval '1 hour'
    and not exists (select 1 from workflow_sessions member
      where member.session_id = job.session_id and member.lifecycle_status = 'paused')

  union all
  -- Operational: a claimed job the stall sweep should already have recovered.
  select 'UnsweptStalledJob', job.id,
    jsonb_build_object('workspaceId', job.workspace_id, 'sessionId', job.session_id,
      'attemptCount', job.attempt_count, 'runId', owned.id, 'runStatus', owned.status,
      'lastActivityAt', activity.at, 'lastHeartbeatAt', beat.at, 'stallTimeoutMs', stall.ms)
  from public.agent_jobs job
  left join lateral (
    select run.id, run.status, run.last_activity_at, run.created_at
    from public.agent_runs run
    where run.agent_job_id = job.id and run.attempt_count = job.attempt_count
  ) owned on true
  left join lateral internal.runtime_invariant_recovery_settings(job.id) pinned on true
  left join lateral (
    select setting.value::bigint as ms
    from public.workspace_agent_config config
    cross join lateral (select case when jsonb_typeof(config.value_json) = 'number'
      then (config.value_json #>> '{}')::numeric end as value) setting
    where config.workspace_id = job.workspace_id and config.key = 'stall_timeout_ms'
      and setting.value between 1 and 1e12 and setting.value = trunc(setting.value)
    order by config.updated_at desc
    limit 1
  ) configured on true
  cross join lateral (select coalesce(pinned.stall_timeout_ms, configured.ms, 900000) as ms) stall
  cross join lateral (
    select case when owned.id is null then coalesce(job.started_at, job.created_at)
      else coalesce(owned.last_activity_at, owned.created_at) end as at
  ) activity
  left join lateral (
    select max(heartbeat.last_heartbeat_at) as at from public.worker_heartbeats heartbeat
    where job.id = any(heartbeat.active_job_ids)
  ) beat on true
  where job.status in ('started', 'running')
    and now() > greatest(activity.at + stall.ms * interval '1 millisecond',
      coalesce(beat.at + interval '60 seconds', '-infinity'::timestamptz)) + interval '5 minutes'
    and not exists (
      select 1 from public.session_checkpoint_publications publication
      where publication.run_id = owned.id and publication.status in ('pending', 'claimed')
        and publication.deadline_at > now())

  union all
  -- Operational: a checkpoint publication left pending past its deadline.
  select 'OverdueCheckpointPublication', publication.run_id,
    jsonb_build_object('workspaceId', publication.workspace_id, 'sessionId', publication.session_id,
      'jobId', publication.job_id, 'attemptCount', publication.attempt_count,
      'status', publication.status, 'deadlineAt', publication.deadline_at)
  from public.session_checkpoint_publications publication
  where publication.status in ('pending', 'claimed')
    and publication.deadline_at < now() - interval '5 minutes'

  union all
  -- Operational: more claims than the retry policy allows.
  select 'RetryLimitExceeded', job.id,
    jsonb_build_object('workspaceId', job.workspace_id, 'sessionId', job.session_id,
      'attemptCount', job.attempt_count, 'effectiveAttempts', effective.attempts,
      'maxRetries', retries.max_retries)
  from public.agent_jobs job
  left join lateral internal.runtime_invariant_recovery_settings(job.id) pinned on true
  left join lateral (
    select setting.value::integer as max_retries, config.updated_at
    from public.workspace_agent_config config
    cross join lateral (select case when jsonb_typeof(config.value_json) = 'number'
      then (config.value_json #>> '{}')::numeric end as value) setting
    where config.workspace_id = job.workspace_id and config.key = 'max_retries'
      and setting.value between 0 and 1000000 and setting.value = trunc(setting.value)
    order by config.updated_at desc
    limit 1
  ) configured on true
  cross join lateral (select coalesce(pinned.max_retries, configured.max_retries, 3) as max_retries) retries
  cross join lateral (
    select job.attempt_count
      - (select count(*) from internal.session_job_release_deferrals deferral
          where deferral.job_id = job.id and deferral.attempt_count <= job.attempt_count)
      - (select count(*) from internal.factory_workflow_lifecycle_commands command
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(command.receipt -> 'resumed') = 'array'
              then command.receipt -> 'resumed' else '[]'::jsonb end) resumed(entry)
          where command.action = 'resume' and resumed.entry ->> 'jobId' = job.id::text) as attempts
  ) effective
  where job.attempt_count > 1 and effective.attempts > retries.max_retries + 1
    -- Without a pinned limit, the workspace setting is only known to have
    -- governed the job if it has not changed since the job was created.
    and (pinned.max_retries is not null or configured.updated_at is null
      or configured.updated_at <= job.created_at)

  union all
  -- Operational: more reserved repairs than the pinned execution policy allows.
  select 'RepairBudgetExceeded', session.id,
    jsonb_build_object('sessionId', session.id, 'workspaceId', session.workspace_id,
      'executionPolicyRevisionId', session.execution_policy_revision_id,
      'reservedRepairs', session.execution_repair_attempts,
      'maxRepairAttempts', (policy.requirements ->> 'maxRepairAttempts')::integer)
  from public.sessions session
  join public.execution_policy_revisions policy on policy.id = session.execution_policy_revision_id
  where session.execution_repair_attempts > 0
    and session.execution_repair_attempts > (policy.requirements ->> 'maxRepairAttempts')::integer
$$;
revoke all on function internal.runtime_invariant_violations() from public, anon, authenticated, service_role;
grant execute on function internal.runtime_invariant_violations() to service_role;
comment on function internal.runtime_invariant_violations() is
  'Read-only. One row per current violation of a SessionLifecycle.tla invariant or an operational check. See docs/architecture/tla/README.md.';

-- One open row per (check, entity). A violation that disappears is resolved;
-- if it comes back it opens a new row and is reported again.
create table internal.invariant_violations (
  id bigint generated always as identity primary key,
  check_name text not null check (check_name ~ '^[A-Z][A-Za-z]{1,63}$'),
  entity_id uuid not null,
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  resolved_at timestamptz
);
create unique index invariant_violations_open_idx
  on internal.invariant_violations(check_name, entity_id) where resolved_at is null;
create index invariant_violations_resolved_idx
  on internal.invariant_violations(resolved_at) where resolved_at is not null;
alter table internal.invariant_violations enable row level security;
revoke all on internal.invariant_violations from public, anon, authenticated, service_role;
comment on table internal.invariant_violations is
  'Runtime invariant monitor ledger written only by public.record_runtime_invariant_violations(). Resolved rows are pruned after 30 days.';

-- Called by the Node and Cloudflare maintenance loops. Records the current
-- violations, resolves the ones that disappeared, prunes old resolved rows,
-- and returns only the violations seen for the first time. It never changes a
-- lifecycle row, so a violation cannot block any other work.
create function public.record_runtime_invariant_violations()
returns table(check_name text, entity_id uuid, detail jsonb, first_seen_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  observed_at timestamptz := clock_timestamp();
  observed jsonb;
  opened record;
begin
  perform internal.assert_checkpoint_publication_service();
  -- Self-conflicting and weaker than any lifecycle lock: concurrent monitors
  -- run one after another, and readers of the ledger are never blocked.
  lock table internal.invariant_violations in share row exclusive mode;

  select coalesce(jsonb_agg(jsonb_build_object('c', latest.check_name, 'e', latest.entity_id,
      'd', latest.detail)), '[]'::jsonb)
  into observed
  from (
    select distinct on (violation.check_name, violation.entity_id)
      violation.check_name, violation.entity_id, violation.detail
    from internal.runtime_invariant_violations() violation
    where violation.entity_id is not null
    order by violation.check_name, violation.entity_id
  ) latest;

  update internal.invariant_violations known set resolved_at = observed_at
  where known.resolved_at is null
    and not exists (
      select 1 from jsonb_to_recordset(observed) seen(c text, e uuid)
      where seen.c = known.check_name and seen.e = known.entity_id);

  update internal.invariant_violations known set detail = seen.d, last_seen_at = observed_at
  from jsonb_to_recordset(observed) seen(c text, e uuid, d jsonb)
  where known.resolved_at is null and known.check_name = seen.c and known.entity_id = seen.e;

  for opened in
    insert into internal.invariant_violations as known
      (check_name, entity_id, detail, first_seen_at, last_seen_at)
    select seen.c, seen.e, seen.d, observed_at, observed_at
    from jsonb_to_recordset(observed) seen(c text, e uuid, d jsonb)
    where not exists (
      select 1 from internal.invariant_violations open_row
      where open_row.resolved_at is null and open_row.check_name = seen.c
        and open_row.entity_id = seen.e)
    returning known.check_name, known.entity_id, known.detail, known.first_seen_at
  loop
    check_name := opened.check_name;
    entity_id := opened.entity_id;
    detail := opened.detail;
    first_seen_at := opened.first_seen_at;
    return next;
  end loop;

  delete from internal.invariant_violations old_row
  where old_row.resolved_at < observed_at - interval '30 days';
end;
$$;
revoke all on function public.record_runtime_invariant_violations() from public, anon, authenticated, service_role;
grant execute on function public.record_runtime_invariant_violations() to service_role;
comment on function public.record_runtime_invariant_violations() is
  'Service-only runtime invariant monitor: upserts current violations, resolves vanished ones, returns new ones.';
