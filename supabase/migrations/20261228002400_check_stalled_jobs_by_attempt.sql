-- Migration: check_stalled_jobs_by_attempt
--
-- The `UnsweptStalledJob` check skipped a claimed job while any fresh worker
-- heartbeat listed its job id. A worker can still be unwinding attempt 1 after
-- another worker claimed attempt 2 and crashed, so attempt 1's heartbeat hid the
-- abandoned attempt 2.
--
-- Workers now also write the exact attempts they hold, as "<job id>:<attempt>"
-- strings, to `worker_heartbeats.metadata.activeAttempts`. This check reads them the
-- way the stall sweep does. A heartbeat without that list comes from an older
-- worker and still covers every attempt of the jobs it lists. Nothing else in
-- the body changed.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.runtime_invariant_violations() RETURNS TABLE(check_name text, entity_id uuid, detail jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    SET jit TO 'off'
    AS $$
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
      -- An older worker lists job ids only and vouches for every attempt of them.
      and case when jsonb_typeof(heartbeat.metadata -> 'activeAttempts') = 'array'
        then (heartbeat.metadata -> 'activeAttempts') ? (job.id::text || ':' || job.attempt_count::text)
        else true end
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
