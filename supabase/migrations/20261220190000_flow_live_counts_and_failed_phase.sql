-- Migration: flow_live_counts_and_failed_phase
--
-- Two Analytics fixes on the workflow flow projection.
--
-- 1. "Sessions there now" counts (coverage.openRequests) read each cohort
--    session's live state instead of the projection's open intervals. Archive,
--    Linear Done/Canceled/Rework, cancellation and superseded artifacts close
--    no review interval, so the old counts claimed work was waiting while the
--    Inbox was empty. The Inbox and the Analytics review count now share one
--    predicate, internal.factory_live_review_targets, and only the Inbox adds
--    the per-viewer approver check.
--
-- 2. A new `failed` phase covers the wait after a job fails until any job is
--    queued again (usually a member's manual retry) or the session is
--    canceled. Two seams that fell into `unknown` are also placed: a live
--    request is queued from creation until its first job is queued, and a
--    successful run stays active until its artifact is ready for review.
--
-- The phase change is a new `workflow_flow` metric revision (2). Every
-- projected session is marked dirty so the projection worker re-derives its
-- segments in bounded batches; nothing is rebuilt inline here. Session, job
-- and run RPCs are unchanged, so the TLA+ session lifecycle model is not
-- affected.

set lock_timeout = '5s';

insert into internal.factory_outcome_metric_revisions (metric_key, revision, definition) values (
  'workflow_flow', 2,
  '{"unit": "seconds", "segments": ["queued", "active", "failed", "blocked", "review", "delivery"], "population": "admitted_sessions", "missingBounds": "unknown", "openRequests": "live_session_state", "observationSources": ["lifecycle"]}'
);

-- The phase check is replaced by a wider one that only adds `failed`, so
-- every guarantee the old check made still holds. The next migration
-- validates it outside this transaction.
-- squawk-ignore ban-drop-constraint
alter table internal.factory_flow_projection_segments drop constraint factory_flow_projection_segments_phase_check;
alter table internal.factory_flow_projection_segments
  add constraint factory_flow_projection_segments_phase_check check (phase = any (array[
    'queued'::text, 'active'::text, 'failed'::text, 'blocked'::text, 'review'::text, 'delivery'::text, 'unknown'::text
  ])) not valid;

-- The current review targets of one factory: unarchived sessions awaiting
-- review on a selected stage with their current artifact, and any pending
-- clarification on it. Callers add their own viewer check.
create function internal.factory_live_review_targets(p_workspace_id uuid, p_factory_id uuid)
returns table(target_session public.sessions, artifact_id uuid, artifact_version integer, stage_id uuid,
  stage_slug text, clarification_id uuid, occurred_at timestamp with time zone)
    language sql stable
    set search_path to ''
    as $$
  select session, artifact.id, artifact.version, artifact.stage_id, artifact.stage_slug,
    question.id, coalesce(question.created_at, artifact.created_at)
  from public.sessions session
  join public.session_selected_stages selected_stage
    on (selected_stage.workspace_id, selected_stage.session_id, selected_stage.stage_id) =
      (session.workspace_id, session.id, session.current_stage_id)
  join public.session_artifacts artifact
    on (artifact.workspace_id, artifact.session_id, artifact.id, artifact.stage_id, artifact.version) =
      (session.workspace_id, session.id, session.current_artifact_id, session.current_stage_id, session.current_artifact_version)
  left join public.session_specification_clarifications question
    on (question.workspace_id, question.factory_id, question.session_id, question.stage_id, question.artifact_id, question.artifact_version) =
      (session.workspace_id, session.factory_id, session.id, session.specification_stage_id, artifact.id, artifact.version)
    and question.stage_id = session.current_stage_id and question.status = 'pending'
  where (session.workspace_id, session.factory_id) = (p_workspace_id, p_factory_id)
    and session.archived_at is null and session.phase_status = 'awaiting_review'
    and session.current_artifact_id is not null
$$;

revoke all on function internal.factory_live_review_targets(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.get_factory_inbox(p_workspace_id uuid, p_factory_id uuid DEFAULT NULL::uuid, p_before_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_artifact_id uuid DEFAULT NULL::uuid, p_kind text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (p_before_at is null) <> (p_before_artifact_id is null)
    or (p_before_at is not null and not isfinite(p_before_at)) then
    raise exception 'Invalid Inbox cursor.' using errcode = '22023';
  end if;

  if p_kind is not null and p_kind not in ('review', 'clarification') then
    raise exception 'Invalid Inbox kind.' using errcode = '22023';
  end if;

  return (
    with actor as materialized (
      select member
      from public.workspace_members member
      join public.workspaces workspace on workspace.id = member.workspace_id
      where workspace.id = p_workspace_id and workspace.deletion_requested_at is null
        and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
    ), factories as materialized (
      select factory.id, factory.name
      from public.factories factory
      where factory.workspace_id = p_workspace_id
        and (p_factory_id is null or factory.id = p_factory_id)
        and internal.can_access_factory(p_workspace_id, factory.id)
    ), current_targets as materialized (
      select target.target_session as session, (target.target_session).id as session_id,
        (target.target_session).number as number, (target.target_session).title as title, factory.id as factory_id,
        factory.name as factory_name, target.artifact_id, target.artifact_version as version,
        target.stage_id, target.stage_slug, (target.target_session).artifact_review_revision as artifact_review_revision,
        target.clarification_id, target.occurred_at
      from factories factory
      cross join lateral internal.factory_live_review_targets(p_workspace_id, factory.id) target
      cross join actor
      where case when target.clarification_id is not null then true
          else internal.can_review_session_stage((target.target_session).id, p_workspace_id,
            (target.target_session).current_stage_id, actor.member) end
    ), counts as (
      select count(*) filter (where clarification_id is null) as review,
        count(*) filter (where clarification_id is not null) as clarification
      from current_targets
    ), page as materialized (
      select *
      from current_targets target
      where (p_kind is null or (target.clarification_id is null) = (p_kind = 'review'))
        and (p_before_at is null or (target.occurred_at, target.artifact_id) < (p_before_at, p_before_artifact_id))
      order by target.occurred_at desc, target.artifact_id desc
      limit 26
    ), items as (
      select coalesce(jsonb_agg(jsonb_build_object(
        'sessionId', target.session_id, 'sessionNumber', target.number, 'title', target.title,
        'factoryId', target.factory_id, 'factoryName', target.factory_name,
        'stageId', target.stage_id, 'stageSlug', target.stage_slug,
        'stageName', coalesce(stage.name, target.stage_slug), 'artifactId', target.artifact_id,
        'artifactVersion', target.version, 'reviewRevision', target.artifact_review_revision,
        'clarificationId', target.clarification_id,
        'kind', case when target.clarification_id is null then 'review' else 'clarification' end,
        'sourceLabel', coalesce(source.author_label, 'Wallie'),
        'occurredAt', target.occurred_at,
        'hasBlockingFeedback', exists (
          select 1 from public.artifact_review_threads thread
          where thread.workspace_id = p_workspace_id and thread.session_id = target.session_id
            and thread.kind = 'blocking' and thread.status = 'open'
        )
      ) order by target.occurred_at desc, target.artifact_id desc), '[]'::jsonb) as payload
      from (
        select * from page order by occurred_at desc, artifact_id desc limit 25
      ) target
      left join lateral internal.session_execution_stages(target.session) stage on stage.id = target.stage_id
      left join lateral (
        select message.author_label from public.session_conversation_messages message
        where message.session_id = target.session_id and message.artifact_id = target.artifact_id
          and message.kind = 'review_ready'
        order by message.sequence desc limit 1
      ) source on true
    )
    select jsonb_build_object(
      'items', items.payload,
      'counts', jsonb_build_object('review', counts.review, 'clarification', counts.clarification),
      'next', case when (select count(*) from page) = 26 then (
        select jsonb_build_object('occurredAt', target.occurred_at, 'artifactId', target.artifact_id)
        from page target order by target.occurred_at desc, target.artifact_id desc offset 24 limit 1
      ) end
    )
    from actor cross join counts cross join items
    where p_factory_id is null or exists (select 1 from factories)
  );
end;
$$;

create or replace function public.get_factory_inbox_counts(p_workspace_id uuid, p_factory_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  return (
    with actor as materialized (
      select member
      from public.workspace_members member
      join public.workspaces workspace on workspace.id = member.workspace_id
      where workspace.id = p_workspace_id and workspace.deletion_requested_at is null
        and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
    ), factories as materialized (
      select factory.id
      from public.factories factory
      where factory.workspace_id = p_workspace_id
        and factory.status = 'active'
        and (p_factory_id is null or factory.id = p_factory_id)
        and internal.can_access_factory(p_workspace_id, factory.id)
    ), current_targets as materialized (
      select target.clarification_id
      from factories factory
      cross join lateral internal.factory_live_review_targets(p_workspace_id, factory.id) target
      cross join actor
      where case when target.clarification_id is not null then true
          else internal.can_review_session_stage((target.target_session).id, p_workspace_id,
            (target.target_session).current_stage_id, actor.member) end
    ), counts as (
      select count(*) filter (where clarification_id is null) as review,
        count(*) filter (where clarification_id is not null) as clarification
      from current_targets
    )
    select jsonb_build_object('review', counts.review, 'clarification', counts.clarification)
    from actor cross join counts
    where p_factory_id is null or exists (select 1 from factories)
  );
end;
$$;

create or replace function internal.factory_flow_observed_intervals(p_session_id uuid) RETURNS TABLE(phase text, started_at timestamp with time zone, ended_at timestamp with time zone, start_id uuid, end_id uuid)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with facts as materialized (
    select observation.* from internal.factory_outcome_observations observation
    where observation.session_id = p_session_id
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

create or replace function internal.rebuild_factory_flow_session(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid, p_snapshot_at timestamp with time zone) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  request internal.factory_outcome_observations%rowtype;
  last_observed_at timestamptz;
  unfinished text[];
begin
  select fact.* into request from internal.factory_outcome_observations fact
  where (fact.session_id, fact.workspace_id, fact.factory_id) = (p_session_id, p_workspace_id, p_factory_id)
    and fact.event_type = 'session.created'
  order by fact.occurred_at, fact.id limit 1;
  select max(fact.observed_at) into last_observed_at from internal.factory_outcome_observations fact
  where (fact.session_id, fact.workspace_id, fact.factory_id) = (p_session_id, p_workspace_id, p_factory_id);
  select coalesce(array_agg(distinct interval.phase order by interval.phase), '{}'::text[]) into unfinished
  from internal.factory_flow_observed_intervals(p_session_id) interval
  where interval.ended_at is null;

  insert into internal.factory_flow_projection_sessions (
    session_id, workspace_id, factory_id, requested_at, request_observation_id,
    last_observation_at, source_snapshot_at, open_phases
  ) values (
    p_session_id, p_workspace_id, p_factory_id, request.occurred_at, request.id,
    last_observed_at, p_snapshot_at, unfinished
  ) on conflict (session_id) do update set
    requested_at = excluded.requested_at, request_observation_id = excluded.request_observation_id,
    last_observation_at = excluded.last_observation_at, source_snapshot_at = excluded.source_snapshot_at,
    open_phases = excluded.open_phases;

  delete from internal.factory_flow_projection_segments where session_id = p_session_id;
  -- Sweep all observed boundaries. Nested clarification and execution spans
  -- take precedence over a failure wait, which outranks review. Spans with no
  -- observed phase stay unknown and every edge retains its source IDs.
  insert into internal.factory_flow_projection_segments (
    session_id, workspace_id, factory_id, phase, started_at, ended_at, observation_ids
  )
  with candidates as materialized (
    select interval.* from internal.factory_flow_observed_intervals(p_session_id) interval
    where interval.ended_at > interval.started_at
  ), boundary_observations as (
    select fact.occurred_at as edge, fact.id as observation_id
    from internal.factory_outcome_observations fact
    where fact.session_id = p_session_id and fact.event_type in (
      'session.created', 'session.canceled', 'job.queued', 'job.finished', 'run.started', 'run.finished',
      'review.ready', 'review.approved', 'review.changes_requested',
      'review.clarification_requested', 'review.clarification_answered'
    )
    union all
    select candidate.ended_at, candidate.end_id
    from candidates candidate where candidate.phase = 'delivery'
  ), points as (
    select boundary.edge,
      array_agg(distinct boundary.observation_id order by boundary.observation_id) as edge_ids
    from boundary_observations boundary group by boundary.edge
  ), subintervals as (
    select edge, edge_ids, lead(edge) over (order by edge) as next_edge,
      lead(edge_ids) over (order by edge) as next_edge_ids
    from points
  )
  select p_session_id, p_workspace_id, p_factory_id, coalesce(chosen.phase, 'unknown'), span.edge, span.next_edge,
    array(
      select distinct value
      from unnest(span.edge_ids || span.next_edge_ids ||
        case when chosen.start_id is null then '{}'::uuid[] else array[chosen.start_id, chosen.end_id] end) value
      order by value
    )
  from subintervals span
  left join lateral (
    select candidate.* from candidates candidate
    where candidate.started_at <= span.edge and candidate.ended_at >= span.next_edge
    order by array_position(array['active', 'blocked', 'failed', 'review', 'queued', 'delivery'], candidate.phase),
      candidate.started_at, candidate.start_id limit 1
  ) chosen on true
  where span.next_edge is not null;
end;
$$;

create or replace function internal.get_factory_flow_summary(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_environment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  summary jsonb;
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, p_environment);
  with phases(phase) as (
    values ('queued'), ('active'), ('failed'), ('blocked'), ('review'), ('delivery'), ('unknown')
  ), flow as (
    select segment.phase, count(*) as segments, count(distinct segment.session_id) as sessions,
      sum(extract(epoch from least(segment.ended_at, p_to) - greatest(segment.started_at, p_from))) as seconds
    from internal.factory_flow_projection_segments segment
    where (segment.workspace_id, segment.factory_id) = (p_workspace_id, p_factory_id)
      and segment.started_at < p_to and segment.ended_at > p_from
    group by segment.phase
  ), review_targets as materialized (
    -- The Inbox predicate without its per-viewer approver check.
    select (target.target_session).id as session_id,
      bool_or(target.clarification_id is not null) as clarification
    from internal.factory_live_review_targets(p_workspace_id, p_factory_id) target
    group by (target.target_session).id
  ), live_cohort as (
    -- "Now" counts read each cohort session's live state, not the projection's
    -- open intervals: archive, Linear transitions, cancellation and superseded
    -- artifacts leave intervals open without a closing observation.
    select case
        when review.clarification then 'blocked'
        when review.session_id is not null then 'review'
        when active_job.status = 'queued' then 'queued'
        when active_job.status is not null then 'active'
        when session.phase_status = 'approved' and not exists (
            select 1 from internal.current_factory_canonical_pull_request_merges merge
            where (merge.workspace_id, merge.factory_id, merge.session_id) =
              (session.workspace_id, session.factory_id, session.id)
          ) and coalesce((
            select epoch.pr_state from public.session_pr_epochs epoch
            where (epoch.workspace_id, epoch.session_id) = (session.workspace_id, session.id)
            order by epoch.epoch_number desc limit 1
          ), 'open') not in ('merged', 'closed') then 'delivery'
        when latest_job.status = 'error' then 'failed'
      end as phase
    from internal.factory_flow_projection_sessions request
    join public.sessions session on (session.id, session.workspace_id, session.factory_id) =
      (request.session_id, request.workspace_id, request.factory_id)
    left join review_targets review on review.session_id = session.id
    left join lateral (
      select job.status from public.agent_jobs job
      where (job.workspace_id, job.session_id) = (session.workspace_id, session.id)
        and job.status in ('queued', 'started', 'running')
      order by job.created_at desc, job.id desc limit 1
    ) active_job on true
    left join lateral (
      select job.status from public.agent_jobs job
      where (job.workspace_id, job.session_id) = (session.workspace_id, session.id)
      order by job.created_at desc, job.id desc limit 1
    ) latest_job on true
    where (request.workspace_id, request.factory_id) = (p_workspace_id, p_factory_id)
      and request.requested_at >= p_from and request.requested_at < p_to
      and session.archived_at is null
  ), open_requests as (
    select live_cohort.phase, count(*) as sessions
    from live_cohort where live_cohort.phase is not null
    group by live_cohort.phase
  ), coverage as (
    select max(live_from) filter (where source = 'lifecycle') as lifecycle_from,
      max(live_from) filter (where source = 'pull_requests') as pull_requests_from,
      max(live_from) filter (where source = 'deployments') as deployments_from
    from internal.factory_outcome_capture_coverage
  ), delivery as (
    select timing.kind, timing.status, extract(epoch from timing.delivered_at - sample.requested_at) as seconds
    from internal.factory_flow_delivery_samples(p_workspace_id, p_factory_id, p_from, p_to, p_environment) sample
    cross join lateral (values ('merge', sample.merge_status, sample.merged_at),
      ('deployment', sample.deployment_status, sample.deployed_at)) timing(kind, status, delivered_at)
  ), distributions as (
    select kind.name, count(delivery.status) as total,
      count(*) filter (where delivery.status = 'measured') as measured,
      count(*) filter (where delivery.status = 'censored') as censored,
      count(*) filter (where delivery.status = 'unknown') as unknown,
      case when count(delivery.seconds) > 0 then jsonb_build_object(
        'minSeconds', min(delivery.seconds),
        'p50Seconds', percentile_cont(0.5) within group (order by delivery.seconds::double precision),
        'p95Seconds', percentile_cont(0.95) within group (order by delivery.seconds::double precision),
        'maxSeconds', max(delivery.seconds)
      ) end as distribution
    from (values ('merge'), ('deployment')) kind(name)
    left join delivery on delivery.kind = kind.name
    group by kind.name
  )
  select jsonb_build_object(
    'window', jsonb_build_object('from', p_from, 'to', p_to, 'deploymentEnvironment', p_environment),
    'metricRevisions', jsonb_build_object('workflow_flow', 2, 'request_to_merge', 1, 'request_to_deployment', 1),
    'coverage', jsonb_build_object(
      'lifecycleFrom', coverage.lifecycle_from,
      'pullRequestsFrom', coverage.pull_requests_from,
      'deploymentsFrom', coverage.deployments_from,
      'lifecycleWindowCovered', coalesce(p_from >= coverage.lifecycle_from and p_to <= statement_timestamp(), false),
      'deploymentProviderCompleteness', 'unknown',
      'openRequests', (
        select jsonb_object_agg(phases.phase, coalesce(open_requests.sessions, 0))
        from phases left join open_requests using (phase)
      ),
      -- Sessions created in the window with no retained creation observation:
      -- they predate lifecycle recording, so no phase can be placed.
      'unplacedSessions', (
        select count(*) from internal.factory_flow_projection_sessions request
        join public.sessions session on (session.id, session.workspace_id, session.factory_id) =
          (request.session_id, request.workspace_id, request.factory_id)
        where (request.workspace_id, request.factory_id) = (p_workspace_id, p_factory_id)
          and request.requested_at is null
          and session.created_at >= p_from and session.created_at < p_to
      )
    ),
    'freshness', jsonb_build_object(
      'status', case when watermark.status = 'failed' then 'failed'
        when exists (
          select 1 from internal.factory_flow_projection_dirty_sessions dirty
          where (dirty.workspace_id, dirty.factory_id) = (p_workspace_id, p_factory_id)
        ) then 'building'
        else coalesce(watermark.status, 'unavailable') end,
      'lastSuccessAt', watermark.last_success_at,
      'sourceSnapshotAt', watermark.source_snapshot_at,
      'evaluatedAt', statement_timestamp()
    ),
    'flow', (
      select jsonb_object_agg(phases.phase, jsonb_build_object(
        'seconds', coalesce(flow.seconds, 0), 'segments', coalesce(flow.segments, 0),
        'sessions', coalesce(flow.sessions, 0)
      ))
      from phases left join flow using (phase)
    )
  ) || (
    select jsonb_object_agg(distributions.name, to_jsonb(distributions) - 'name')
    from distributions
  ) into summary
  from coverage
  left join internal.factory_outcome_projection_watermarks watermark on
    (watermark.workspace_id, watermark.factory_id, watermark.metric_key, watermark.metric_revision) =
    (p_workspace_id, p_factory_id, 'workflow_flow', 2);
  return summary;
end;
$$;

create or replace function internal.next_factory_flow_projection_scope(p_available_at timestamp with time zone) RETURNS TABLE(workspace_id uuid, factory_id uuid)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with next_dirty as (
    select dirty.workspace_id, dirty.factory_id, dirty.queued_at as available_since
    from internal.factory_flow_projection_dirty_sessions dirty
    join public.workspaces workspace on workspace.id = dirty.workspace_id
    left join internal.factory_flow_projection_controls control
      on (control.workspace_id, control.factory_id) = (dirty.workspace_id, dirty.factory_id)
    where workspace.deletion_requested_at is null and control.paused_at is null and control.retry_after is null
    order by dirty.queued_at, dirty.session_id limit 1
  ), next_rebuild as (
    select control.workspace_id, control.factory_id,
      greatest(control.rebuild_requested_at, watermark.last_attempt_at) as available_since
    from internal.factory_flow_projection_controls control
    join public.workspaces workspace on workspace.id = control.workspace_id
    left join internal.factory_outcome_projection_watermarks watermark
      on (watermark.workspace_id, watermark.factory_id, watermark.metric_key, watermark.metric_revision) =
        (control.workspace_id, control.factory_id, 'workflow_flow', 2)
    where workspace.deletion_requested_at is null and control.rebuild_completed_at is null
      and control.rebuild_requested_at is not null and control.paused_at is null
      and control.retry_after is null
    order by available_since, control.workspace_id, control.factory_id limit 1
  ), next_retry as (
    -- Retry eligibility can expire between worker ticks. Order retry work by
    -- when it became eligible again so older healthy work still progresses.
    select control.workspace_id, control.factory_id, control.retry_after as available_since
    from internal.factory_flow_projection_controls control
    join public.workspaces workspace on workspace.id = control.workspace_id
    where workspace.deletion_requested_at is null and control.paused_at is null and control.retry_after <= p_available_at
      and ((control.rebuild_requested_at is not null and control.rebuild_completed_at is null) or exists (
        select 1 from internal.factory_flow_projection_dirty_sessions dirty
        where (dirty.workspace_id, dirty.factory_id) = (control.workspace_id, control.factory_id)
      ))
    order by control.retry_after, control.workspace_id, control.factory_id limit 1
  )
  select candidate.workspace_id, candidate.factory_id
  from (select * from next_dirty union all select * from next_rebuild union all select * from next_retry) candidate
  order by candidate.available_since, candidate.workspace_id, candidate.factory_id limit 1
$$;

create or replace function public.get_factory_flow_projection_health(p_workspace_id uuid, p_factory_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare as_of timestamptz := statement_timestamp(); result jsonb;
begin
  if not internal.can_access_factory(p_workspace_id, p_factory_id) then
    raise exception 'Factory flow projection is unavailable.' using errcode = 'PT404';
  end if;
  select jsonb_build_object(
    'status', case when control.paused_at is not null then 'paused'
      when control.failed_at is not null or watermark.status = 'failed' then 'failed'
      when pending.queued_at is not null or (control.rebuild_requested_at is not null and control.rebuild_completed_at is null)
        then 'building'
      else coalesce(watermark.status, 'unavailable') end,
    'canManage', internal.can_manage_factory(p_workspace_id, p_factory_id),
    'paused', control.paused_at is not null, 'pausedAt', control.paused_at,
    'oldestPendingAt', pending.queued_at,
    'lagSeconds', case when pending.queued_at is not null
      then greatest(0, extract(epoch from as_of - pending.queued_at)) end,
    'lastAttemptAt', watermark.last_attempt_at, 'lastSuccessAt', watermark.last_success_at,
    'sourceSnapshotAt', watermark.source_snapshot_at,
    'failedAt', control.failed_at, 'retryAfter', control.retry_after,
    'failedAttempts', coalesce(control.failed_attempts, 0),
    'rebuild', jsonb_build_object(
      'state', case when control.rebuild_requested_at is null then 'idle'
        when control.rebuild_completed_at is not null then 'completed'
        when num_nonnulls(control.rebuild_after_session_id, control.rebuild_enumerated_at) > 0 then 'building'
        else 'queued' end,
      'requestedAt', control.rebuild_requested_at, 'completedAt', control.rebuild_completed_at),
    'evaluatedAt', as_of
  ) into result
  from public.factories factory
  join public.workspaces workspace on workspace.id = factory.workspace_id
  left join internal.factory_flow_projection_controls control
    on (control.workspace_id, control.factory_id) = (factory.workspace_id, factory.id)
  left join internal.factory_outcome_projection_watermarks watermark
    on (watermark.workspace_id, watermark.factory_id, watermark.metric_key, watermark.metric_revision) =
      (factory.workspace_id, factory.id, 'workflow_flow', 2)
  left join lateral (
    select dirty.queued_at from internal.factory_flow_projection_dirty_sessions dirty
    where (dirty.workspace_id, dirty.factory_id) = (factory.workspace_id, factory.id)
    order by dirty.queued_at, dirty.session_id limit 1
  ) pending on true
  where (factory.workspace_id, factory.id) = (p_workspace_id, p_factory_id)
    and workspace.deletion_requested_at is null;
  if result is null then raise exception 'Factory flow projection is unavailable.' using errcode = 'PT404'; end if;
  return result;
end;
$$;

create or replace function public.process_factory_flow_projection(p_limit integer DEFAULT 25) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  owner record;
  work record;
  operation internal.factory_flow_projection_controls;
  snapshot_at timestamptz := clock_timestamp();
  finish_at timestamptz;
  processed integer := 0;
  enqueued integer;
  last_enqueued uuid;
  rebuilding boolean;
  complete boolean := false;
  outcome text := 'building';
begin
  perform internal.assert_checkpoint_publication_service();
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Invalid factory flow projection batch size.' using errcode = '22023';
  end if;
  select * into owner from internal.next_factory_flow_projection_scope(snapshot_at);
  if not found then return jsonb_build_object('processed', 0, 'hasMore', false); end if;
  if not pg_try_advisory_xact_lock(internal.factory_flow_projection_lock_key(owner.workspace_id, owner.factory_id)) then
    return jsonb_build_object('processed', 0, 'hasMore', true);
  end if;
  perform 1 from public.workspaces workspace
  where workspace.id = owner.workspace_id and workspace.deletion_requested_at is null for share;
  if not found then return jsonb_build_object('processed', 0, 'hasMore', true); end if;

  -- A concurrent pause or failure can land between candidate selection and the lock.
  select control.* into operation from internal.factory_flow_projection_controls control
  where (control.workspace_id, control.factory_id) = (owner.workspace_id, owner.factory_id);
  if operation.paused_at is not null or operation.retry_after > snapshot_at then
    return jsonb_build_object('processed', 0, 'hasMore',
      exists (select 1 from internal.next_factory_flow_projection_scope(clock_timestamp())));
  end if;
  rebuilding := operation.rebuild_requested_at is not null and operation.rebuild_completed_at is null;

  -- Failure rolls back only this batch. The durable cursor, prior coherent
  -- snapshot and dirty source keys remain intact for a later retry.
  begin
    if rebuilding and operation.rebuild_enumerated_at is null then
      with batch as materialized (
        select session.id from public.sessions session
        where (session.workspace_id, session.factory_id) = (owner.workspace_id, owner.factory_id)
          and (operation.rebuild_after_session_id is null or session.id > operation.rebuild_after_session_id)
        order by session.id limit p_limit
      ), queued as (
        insert into internal.factory_flow_projection_dirty_sessions as dirty (session_id, workspace_id, factory_id, queued_at)
        select batch.id, owner.workspace_id, owner.factory_id, snapshot_at from batch
        on conflict (session_id) do update set queued_at = least(dirty.queued_at, excluded.queued_at)
        returning session_id
      )
      select count(*)::integer, (array_agg(session_id order by session_id desc))[1]
        into enqueued, last_enqueued from queued;
      update internal.factory_flow_projection_controls control set
        rebuild_after_session_id = coalesce(last_enqueued, operation.rebuild_after_session_id),
        rebuild_enumerated_at = case when enqueued < p_limit then clock_timestamp() end
      where (control.workspace_id, control.factory_id) = (owner.workspace_id, owner.factory_id)
      returning control.* into operation;
    end if;

    for work in
      select dirty.session_id from internal.factory_flow_projection_dirty_sessions dirty
      where (dirty.workspace_id, dirty.factory_id) = (owner.workspace_id, owner.factory_id)
      order by dirty.queued_at, dirty.session_id limit p_limit for update skip locked
    loop
      perform internal.rebuild_factory_flow_session(owner.workspace_id, owner.factory_id, work.session_id, snapshot_at);
      delete from internal.factory_flow_projection_dirty_sessions where session_id = work.session_id;
      processed := processed + 1;
    end loop;

    complete := (not rebuilding or operation.rebuild_enumerated_at is not null) and not exists (
      select 1 from internal.factory_flow_projection_dirty_sessions dirty
      where (dirty.workspace_id, dirty.factory_id) = (owner.workspace_id, owner.factory_id)
    );
    finish_at := clock_timestamp();
    outcome := case when complete then 'ready' else 'building' end;
    update internal.factory_flow_projection_controls control set
      failed_at = null, retry_after = null, failed_attempts = 0,
      rebuild_completed_at = case when rebuilding and complete then finish_at else control.rebuild_completed_at end
    where (control.workspace_id, control.factory_id) = (owner.workspace_id, owner.factory_id)
      and (control.failed_at is not null or (rebuilding and complete));
  exception when others then
    processed := 0;
    complete := false;
    outcome := 'failed';
    finish_at := clock_timestamp();
    insert into internal.factory_flow_projection_controls as control
      (workspace_id, factory_id, failed_at, retry_after, failed_attempts)
    values (owner.workspace_id, owner.factory_id, finish_at, finish_at + interval '5 seconds', 1)
    on conflict (workspace_id, factory_id) do update set
      failed_at = excluded.failed_at,
      retry_after = excluded.failed_at + make_interval(secs => least(900, 5 * (2 ^ least(control.failed_attempts, 8)))),
      failed_attempts = least(30, control.failed_attempts + 1);
    raise log 'Factory flow projection batch failed with SQLSTATE %.', sqlstate;
  end;

  if processed > 0 or rebuilding or outcome = 'failed' then
    insert into internal.factory_outcome_projection_watermarks as watermark (
      workspace_id, factory_id, metric_key, metric_revision, last_attempt_at, last_success_at, source_snapshot_at, status
    ) select owner.workspace_id, owner.factory_id, key,
      case key when 'workflow_flow' then 2 else 1 end, snapshot_at,
      case when complete then finish_at end, case when complete then snapshot_at end, outcome
    from unnest(array['request_to_deployment', 'request_to_merge', 'workflow_flow']) key
    on conflict (workspace_id, factory_id, metric_key, metric_revision) do update set
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = coalesce(excluded.last_success_at, watermark.last_success_at),
      source_snapshot_at = coalesce(excluded.source_snapshot_at, watermark.source_snapshot_at),
      status = excluded.status;
  end if;
  return jsonb_build_object('processed', processed, 'hasMore',
    exists (select 1 from internal.next_factory_flow_projection_scope(clock_timestamp())));
end;
$$;

create or replace function public.list_factory_flow_evidence(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_metric_key text, p_environment text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_cursor_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_session_id uuid DEFAULT NULL::uuid, p_cursor_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_facet text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  result jsonb;
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, p_environment);
  if p_metric_key is null or p_metric_key not in ('workflow_flow', 'request_to_merge', 'request_to_deployment')
    or (p_facet is not null and case when p_metric_key = 'workflow_flow'
      then p_facet not in ('queued', 'active', 'failed', 'blocked', 'review', 'delivery', 'unknown')
      else p_facet not in ('measured', 'censored', 'unknown') end)
    or p_limit is null or p_limit not between 1 and 100
    or num_nonnulls(p_cursor_at, p_cursor_session_id, p_cursor_end_at) not in (0, 3)
    or (p_cursor_at is not null and (not isfinite(p_cursor_at) or not isfinite(p_cursor_end_at)
      or (p_metric_key = 'workflow_flow' and p_cursor_at >= p_cursor_end_at)
      or (p_metric_key <> 'workflow_flow' and p_cursor_at <> p_cursor_end_at)))
  then raise exception 'Invalid factory outcome evidence cursor or metric.' using errcode = '22023'; end if;

  with page as materialized (
    select evidence.cursor_at, evidence.session_id, evidence.cursor_end_at, evidence.item
    from (
      select segment.started_at as cursor_at, segment.session_id, segment.ended_at as cursor_end_at,
        jsonb_build_object(
          'sessionId', segment.session_id, 'phase', segment.phase,
          'status', case when segment.phase = 'unknown' then 'unknown' else 'measured' end,
          'startedAt', greatest(segment.started_at, p_from), 'endedAt', least(segment.ended_at, p_to),
          'sourceStartedAt', segment.started_at, 'sourceEndedAt', segment.ended_at,
          'seconds', extract(epoch from least(segment.ended_at, p_to) - greatest(segment.started_at, p_from)),
          'observationIds', segment.observation_ids
        ) as item
      from internal.factory_flow_projection_segments segment
      where p_metric_key = 'workflow_flow' and (p_facet is null or segment.phase = p_facet)
        and (segment.workspace_id, segment.factory_id) = (p_workspace_id, p_factory_id)
        and segment.started_at < p_to and segment.ended_at > p_from
        and (p_cursor_at is null or (segment.started_at, segment.session_id, segment.ended_at) >
          (p_cursor_at, p_cursor_session_id, p_cursor_end_at))

      union all

      select sample.requested_at, sample.session_id, sample.requested_at,
        jsonb_build_object(
          'sessionId', sample.session_id, 'requestedAt', sample.requested_at,
          'requestObservationId', sample.request_observation_id, 'status', timing.status,
          'deliveredAt', timing.delivered_at, 'seconds', extract(epoch from timing.delivered_at - sample.requested_at),
          'canonicalMergeId', timing.canonical_merge_id, 'mergeObservationId', timing.merge_observation_id,
          'deploymentId', timing.deployment_id, 'deploymentObservationId', timing.deployment_observation_id,
          'deploymentEnvironment', timing.deployment_environment
        )
      from internal.factory_flow_delivery_samples(
        p_workspace_id, p_factory_id, p_from, p_to, p_environment,
        -- A delivery facet must restrict the exact sample set before pagination.
        case when p_metric_key = 'workflow_flow' then 0 when p_facet is null then p_limit + 1 end,
        p_cursor_at, p_cursor_session_id
      ) sample
      cross join lateral (
        select sample.merge_status, sample.merged_at, sample.canonical_merge_id, sample.merge_observation_id,
          null::uuid, null::uuid, null::text
        where p_metric_key = 'request_to_merge'
        union all
        select sample.deployment_status, sample.deployed_at,
          coalesce(sample.deployment_merge_id, sample.canonical_merge_id),
          coalesce(sample.deployment_merge_observation_id, sample.merge_observation_id),
          sample.deployment_id, sample.deployment_observation_id, sample.deployment_environment
        where p_metric_key = 'request_to_deployment'
      ) timing(status, delivered_at, canonical_merge_id, merge_observation_id,
        deployment_id, deployment_observation_id, deployment_environment)
      where p_facet is null or timing.status = p_facet
    ) evidence
    order by evidence.cursor_at, evidence.session_id, evidence.cursor_end_at
    limit p_limit + 1
  ), visible as materialized (
    select * from page order by cursor_at, session_id, cursor_end_at limit p_limit
  )
  select jsonb_build_object(
    'metricRevision', case when p_metric_key = 'workflow_flow' then 2 else 1 end,
    'items', coalesce(
      (select jsonb_agg(item || case when p_metric_key = 'workflow_flow' then jsonb_build_object(
          'observations', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', fact.id, 'eventType', fact.event_type, 'occurredAt', fact.occurred_at,
              'observedAt', fact.observed_at, 'jobId', fact.job_id, 'runId', fact.run_id,
              'attemptCount', fact.attempt_count, 'artifactId', fact.artifact_id
            ) order by fact.occurred_at, fact.id)
            from jsonb_array_elements_text(item->'observationIds') source(id)
            join internal.factory_outcome_observations fact on fact.id = source.id::uuid
            where (fact.workspace_id, fact.factory_id, fact.session_id) =
              (p_workspace_id, p_factory_id, visible.session_id)
          ), '[]'::jsonb)) else '{}'::jsonb end order by cursor_at, session_id, cursor_end_at) from visible),
      '[]'::jsonb
    ),
    'nextCursor', case when (select count(*) from page) > p_limit then (
      select jsonb_build_object('at', cursor_at, 'sessionId', session_id, 'endAt', cursor_end_at)
      from visible order by cursor_at desc, session_id desc, cursor_end_at desc limit 1
    ) end
  ) into result;
  return result;
end;
$$;

-- Revision 2 starts from revision 1's state. Factories with projected sessions
-- are rebuilding until the worker drains the dirty sessions queued below.
insert into internal.factory_outcome_projection_watermarks as watermark (
  workspace_id, factory_id, metric_key, metric_revision, last_attempt_at, last_success_at, source_snapshot_at, status
)
select previous.workspace_id, previous.factory_id, 'workflow_flow', 2, previous.last_attempt_at,
  case when rebuilding.pending then null else previous.last_success_at end,
  case when rebuilding.pending then null else previous.source_snapshot_at end,
  case when rebuilding.pending then 'building' else previous.status end
from internal.factory_outcome_projection_watermarks previous
cross join lateral (
  select exists (
    select 1 from internal.factory_flow_projection_sessions projected
    where (projected.workspace_id, projected.factory_id) = (previous.workspace_id, previous.factory_id)
  ) as pending
) rebuilding
where (previous.metric_key, previous.metric_revision) = ('workflow_flow', 1)
on conflict (workspace_id, factory_id, metric_key, metric_revision) do nothing;

insert into internal.factory_flow_projection_dirty_sessions as dirty (session_id, workspace_id, factory_id, queued_at)
select projected.session_id, projected.workspace_id, projected.factory_id, statement_timestamp()
from internal.factory_flow_projection_sessions projected
join public.sessions session on (session.id, session.workspace_id, session.factory_id) =
  (projected.session_id, projected.workspace_id, projected.factory_id)
on conflict (session_id) do update set queued_at = least(dirty.queued_at, excluded.queued_at);
