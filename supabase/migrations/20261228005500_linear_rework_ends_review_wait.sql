set lock_timeout = '5s';

-- A Linear Rework ends the review it interrupts. Moving an issue to Rework (or
-- to another status that reruns a stage) sets the waiting artifact aside with no
-- approval, feedback or cancellation, so its review interval had no end and
-- Analytics reported the whole wait as unknown. The rerun it queues is that end.
-- The phases and their precedence are unchanged, so this stays revision 2 of
-- workflow_flow.
create or replace function internal.factory_flow_observed_intervals(p_session_id uuid) RETURNS TABLE(phase text, started_at timestamp with time zone, ended_at timestamp with time zone, start_id uuid, end_id uuid)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with facts as materialized (
    select observation.* from internal.factory_outcome_observations observation
    where observation.session_id = p_session_id
  ), set_aside as materialized (
    -- A Linear status such as Rework reruns a stage without a decision on the
    -- artifact that waits in review. The next queued job then ends the wait.
    -- An automatic repair (comment_retry) replaces an artifact that was held
    -- back from review, and retained history can lack the job that came next.
    select ready.artifact_id, rerun.id
    from facts ready
    cross join lateral (
      select fact.id, fact.trigger_type from facts fact
      where fact.event_type = 'job.queued' and fact.occurred_at > ready.occurred_at
        -- A workflow join integrates into the parent and returns to the same review.
        and not exists (select 1 from internal.factory_workflow_join_jobs integration where integration.job_id = fact.job_id)
      order by fact.occurred_at, fact.id limit 1
    ) rerun
    where ready.event_type = 'review.ready' and ready.capture_mode = 'live'
      and rerun.trigger_type is distinct from 'comment_retry'
      and not exists (
        select 1 from facts decision where decision.artifact_id = ready.artifact_id
          and decision.event_type in ('review.approved', 'review.changes_requested')
      )
  )
  select 'queued', queued.occurred_at, endpoint.occurred_at, queued.id, endpoint.id
  from facts queued
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.job_id = queued.job_id and fact.occurred_at >= queued.occurred_at and (
      (fact.event_type = 'run.started' and fact.attempt_count = queued.attempt_count)
      or (queued.capture_mode = 'live' and (
        (fact.event_type = 'job.queued' and fact.attempt_count = queued.attempt_count + 1)
        or (fact.event_type = 'job.finished' and fact.status in ('canceled', 'error')
          and coalesce(fact.attempt_count, 0) in (queued.attempt_count - 1, queued.attempt_count))
      ))
    )
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where queued.event_type = 'job.queued'

  union all
  select 'active', started.occurred_at, endpoint.occurred_at, started.id, endpoint.id
  from facts started
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.event_type = 'run.finished' and (fact.run_id, fact.attempt_count) =
      (started.run_id, started.attempt_count) and fact.occurred_at >= started.occurred_at
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where started.event_type = 'run.started'

  union all
  select 'review', ready.occurred_at, endpoint.occurred_at, ready.id, endpoint.id
  from facts ready
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.occurred_at >= ready.occurred_at and (
      (fact.artifact_id = ready.artifact_id and fact.event_type in ('review.approved', 'review.changes_requested'))
      or (fact.event_type = 'session.canceled' and fact.run_id = ready.run_id)
      or fact.id in (select rerun.id from set_aside rerun where rerun.artifact_id = ready.artifact_id)
    )
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where ready.event_type = 'review.ready'

  union all
  select 'blocked', requested.occurred_at, endpoint.occurred_at, requested.id, endpoint.id
  from facts requested
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.occurred_at >= requested.occurred_at and (
      (fact.event_type = 'review.clarification_answered' and (fact.source_kind, fact.source_key) =
        (requested.source_kind, requested.source_key))
      or (fact.event_type = 'session.canceled' and fact.run_id = requested.run_id)
      or fact.id in (select rerun.id from set_aside rerun where rerun.artifact_id = requested.artifact_id)
    )
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where requested.event_type = 'review.clarification_requested'

  union all
  select 'delivery', approval.occurred_at, endpoint.occurred_at, approval.id, endpoint.id
  from facts approval
  left join lateral (
    select fact.id, fact.occurred_at from internal.current_factory_canonical_pull_request_merges merge
    join facts fact on fact.event_type = 'pull_request.merged'
      and fact.source_kind = 'github_canonical_pull_request' and fact.source_key = merge.observation_id::text
    where (merge.workspace_id, merge.factory_id, merge.session_id) =
      (approval.workspace_id, approval.factory_id, approval.session_id)
      and merge.status = 'observed'
      and merge.merged_at >= approval.occurred_at and merge.merged_at <= merge.observed_at
    order by merge.merged_at, merge.id limit 1
  ) endpoint on true
  where approval.event_type = 'review.approved' and approval.status = 'approved'
    and not exists (
      select 1 from internal.current_factory_canonical_pull_request_merges delivered
      where (delivered.workspace_id, delivered.factory_id, delivered.session_id) =
        (approval.workspace_id, approval.factory_id, approval.session_id)
        and delivered.status = 'observed'
        and delivered.merged_at <= approval.occurred_at and delivered.merged_at <= delivered.observed_at
    )

  -- A live request waits in the queue from creation until its first job is
  -- queued, or until the first later execution or review evidence.
  union all
  select 'queued', created.occurred_at, endpoint.occurred_at, created.id, endpoint.id
  from facts created
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.occurred_at >= created.occurred_at
      and fact.event_type in ('job.queued', 'run.started', 'review.ready', 'session.canceled')
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where created.event_type = 'session.created' and created.capture_mode = 'live'

  -- Publication: a successful run stays active until its artifact is ready for
  -- review, unless the review was already ready before the run finished.
  union all
  select 'active', finished.occurred_at, endpoint.occurred_at, finished.id, endpoint.id
  from facts finished
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.occurred_at >= finished.occurred_at and fact.id <> finished.id and (
      fact.event_type in ('review.ready', 'job.queued', 'session.canceled')
      or (fact.event_type = 'job.finished' and fact.job_id = finished.job_id
        and fact.status in ('canceled', 'error'))
    )
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where finished.event_type = 'run.finished' and finished.status = 'success'
    and not exists (
      select 1 from facts ready
      where ready.event_type = 'review.ready' and ready.run_id = finished.run_id
        and ready.occurred_at < finished.occurred_at
    )

  -- A failed job waits for a person until any job is queued again or the
  -- session is canceled.
  union all
  select 'failed', failure.occurred_at, endpoint.occurred_at, failure.id, endpoint.id
  from facts failure
  left join lateral (
    select fact.id, fact.occurred_at from facts fact
    where fact.occurred_at >= failure.occurred_at and fact.event_type in ('job.queued', 'session.canceled')
    order by fact.occurred_at, fact.id limit 1
  ) endpoint on true
  where failure.event_type = 'job.finished' and failure.status = 'error'
$$;

-- Measure the waits that already ended this way. The projection worker rebuilds
-- these sessions in bounded batches.
insert into internal.factory_flow_projection_dirty_sessions as dirty (session_id, workspace_id, factory_id, queued_at)
select distinct ready.session_id, ready.workspace_id, ready.factory_id, statement_timestamp()
from internal.factory_outcome_observations ready
where ready.event_type = 'review.ready' and ready.capture_mode = 'live' and ready.session_id is not null
  and not exists (
    select 1 from internal.factory_outcome_observations decision
    where (decision.session_id, decision.workspace_id, decision.factory_id) =
        (ready.session_id, ready.workspace_id, ready.factory_id)
      and decision.artifact_id = ready.artifact_id
      and decision.event_type in ('review.approved', 'review.changes_requested')
  )
  and exists (
    select 1 from internal.factory_outcome_observations rerun
    where (rerun.session_id, rerun.workspace_id, rerun.factory_id) =
        (ready.session_id, ready.workspace_id, ready.factory_id)
      and rerun.event_type = 'job.queued' and rerun.occurred_at > ready.occurred_at
      and rerun.trigger_type is distinct from 'comment_retry'
      and not exists (select 1 from internal.factory_workflow_join_jobs integration where integration.job_id = rerun.job_id)
  )
on conflict (session_id) do update set queued_at = least(dirty.queued_at, excluded.queued_at);
