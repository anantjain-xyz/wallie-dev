-- Migration: move_linear_link_to_restarted_session
--
-- One session per workspace holds a Linear issue, and the reconciler applies the
-- issue's status to that session. A restart left the issue on the session it
-- replaced, so Rework, Done and Canceled missed the session doing the work, and
-- its final approval archived it as if it had no issue. The restart now takes the
-- issue over. The replaced sessions keep the issue URL, and Done and Canceled
-- still end them.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.restart_session_once_with_first_job(target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text, source_session_id uuid, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_attachment_ids uuid[], session_linear_issue_id text DEFAULT NULL::text, session_linear_issue_url text DEFAULT NULL::text, session_github_repository_id uuid DEFAULT NULL::uuid, selected_pipeline_id uuid DEFAULT NULL::uuid, selected_stage_ids uuid[] DEFAULT NULL::uuid[]) RETURNS TABLE(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  result record;
  same_issue boolean;
  holder_session_id uuid;
  source_uses_pin boolean;
  source_repository_id uuid;
begin
  -- Share the existing creation-request lock so ordinary creation and an
  -- explicit restart cannot both commit under one request ID.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'session-create:' || target_workspace_id::text || ':' || creator_member_id::text
      || ':' || target_request_id::text, 0));
  select * into result from public.find_session_creation_request(
    target_workspace_id, creator_member_id, target_request_id, target_request_hash);
  if found then
    if not exists (
      select 1 from public.session_restart_lineages lineage
      where (lineage.workspace_id, lineage.session_id, lineage.source_session_id) =
        (target_workspace_id, result.session_id, restart_session_once_with_first_job.source_session_id)
    ) then
      raise exception 'This creation request was already used for different session input' using errcode = 'P0005';
    end if;
  else
    perform internal.lock_factory_session_creation_attachments(target_workspace_id, creator_member_id, session_attachment_ids);
    perform internal.assert_workspace_accepts_work(target_workspace_id);
    -- The source is about this issue if it holds the issue, or if a restart
    -- recorded that it received the issue or gave it up.
    select session_linear_issue_id is not null and (source.linear_issue_id is not distinct from session_linear_issue_id
        or exists (
          select 1 from public.session_restart_lineages prior
          where (prior.workspace_id, prior.linear_issue_context_id) = (source.workspace_id, session_linear_issue_id)
            and source.id in (prior.session_id, prior.source_session_id)
        )), source.execute_pinned_definition,
      case when source.execute_pinned_definition then admission.github_repository_id end
    into same_issue, source_uses_pin, source_repository_id
    from public.sessions source
    left join public.session_factory_admission_inputs admission
      on (admission.session_id, admission.workspace_id, admission.factory_id, admission.definition_revision_id) =
      (source.id, source.workspace_id, source.factory_id, source.factory_definition_revision_id)
    where (source.workspace_id, source.id) =
      (target_workspace_id, restart_session_once_with_first_job.source_session_id)
      and exists (
        select 1 from public.workspace_members creator
        where creator.id = restart_session_once_with_first_job.creator_member_id
          and creator.workspace_id = source.workspace_id
          and creator.kind = 'human' and creator.is_active
          and (
            creator.role in ('owner', 'admin')
            or exists (
              select 1 from public.factory_members member
              where (member.workspace_id, member.factory_id, member.member_id) =
                (source.workspace_id, source.factory_id, creator.id)
                and member.revoked_at is null
            )
          )
      )
    for key share of source;
    if not found then
      raise exception 'Source session is unavailable in this workspace.' using errcode = 'PT404';
    end if;
    if source_uses_pin and session_github_repository_id is null and source_repository_id is null then
      raise exception 'The source session writable repository is unavailable. Choose a writable repository.' using errcode = 'P0003';
    end if;
    select * into strict result from public.create_session_once_with_first_job(
      target_workspace_id, creator_member_id, target_request_id, target_request_hash,
      session_title, session_prompt_md, agent_model_provider, agent_model_name, session_attachment_ids,
      case when same_issue then null else session_linear_issue_id end,
      session_linear_issue_url, coalesce(session_github_repository_id, source_repository_id),
      selected_pipeline_id, selected_stage_ids);
    insert into public.session_restart_lineages (session_id, workspace_id, source_session_id, linear_issue_context_id)
    values (result.session_id, target_workspace_id, restart_session_once_with_first_job.source_session_id,
      case when same_issue then session_linear_issue_id end);
    if same_issue then
      insert into internal.session_linear_transition_receipts(session_id, baseline_at)
      select fresh.id, fresh.created_at from public.sessions fresh where fresh.id = result.session_id;
      -- One session holds an issue, and the issue's status moves that session, so
      -- the link follows the work. Creation numbers a workspace's sessions one at
      -- a time, so no other session can take the issue between this read and the
      -- commit. It takes its locks before this session lock, as transitions do.
      -- A holder outside this issue's restarts keeps it.
      select holder.id into holder_session_id from public.sessions holder
      where (holder.workspace_id, holder.linear_issue_id) = (target_workspace_id, session_linear_issue_id);
      if holder_session_id is null or exists (
        select 1 from public.session_restart_lineages restart
        where (restart.workspace_id, restart.linear_issue_context_id) = (target_workspace_id, session_linear_issue_id)
          and holder_session_id in (restart.session_id, restart.source_session_id)
      ) then
        update public.sessions holder set linear_issue_id = null where holder.id = holder_session_id;
        update public.sessions fresh set linear_issue_id = session_linear_issue_id where fresh.id = result.session_id;
      end if;
    end if;
  end if;
  return query select result.session_id::uuid, result.session_number::integer,
    result.workspace_slug::text, result.job_id::uuid, result.run_id::uuid;
end;
$$;

CREATE OR REPLACE FUNCTION public.apply_observed_linear_session_transition(p_workspace_id uuid, p_observation jsonb, p_expected_session_updated_at timestamp with time zone, p_expected_routing_updated_at timestamp with time zone, p_status_name text, p_retain_terminal_span boolean, p_agent_model_provider text DEFAULT NULL::text, p_agent_model_name text DEFAULT NULL::text, p_run_type text DEFAULT 'project'::text) RETURNS TABLE(outcome text, job_ids uuid[], run_ids uuid[], job_id uuid, run_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  linked_session_id uuid;
  linked_factory_id uuid;
  linked_pipeline_id uuid;
  canonical_issue_id text;
  observed_span_id text;
  observed_started_at timestamptz;
  observed_updated_at timestamptz;
  event jsonb;
  applied record;
  earlier record;
  retired record;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_retain_terminal_span is null or not internal.valid_linked_linear_automation_observation(p_observation) then
    raise exception 'A valid linked Linear state span is required.' using errcode = '22023';
  end if;
  linked_session_id := (p_observation->>'sessionId')::uuid;
  canonical_issue_id := (p_observation->>'issueId')::uuid::text;
  observed_span_id := p_observation->>'spanId';
  observed_started_at := (p_observation->>'startedAt')::timestamptz;
  observed_updated_at := (p_observation->>'issueUpdatedAt')::timestamptz;
  if observed_started_at > observed_updated_at or not isfinite(observed_started_at) or not isfinite(observed_updated_at) then
    raise exception 'A coherent linked Linear state span is required.' using errcode = '22023';
  end if;
  <<apply_if_current>>
  begin
    select session.factory_id, session.pipeline_id into linked_factory_id, linked_pipeline_id
    from public.sessions session where (session.workspace_id, session.id) = (p_workspace_id, linked_session_id);
    if not found then exit apply_if_current; end if;
    perform 1 from public.workspaces workspace
    where workspace.id = p_workspace_id and workspace.deletion_requested_at is null for share;
    if not found then exit apply_if_current; end if;
    perform 1 from public.factories factory
    where (factory.workspace_id, factory.id) = (p_workspace_id, linked_factory_id) for no key update;
    if not found then exit apply_if_current; end if;

    -- The existing lifecycle transition takes these locks before the session.
    perform 1 from public.pipelines pipeline
    where (pipeline.workspace_id, pipeline.id) = (p_workspace_id, linked_pipeline_id) for share;
    if not found then exit apply_if_current; end if;
    perform 1 from public.workspace_linear_routing routing
    where (routing.workspace_id, routing.updated_at) = (p_workspace_id, p_expected_routing_updated_at) for share;
    if not found then exit apply_if_current; end if;
    perform 1 from public.sessions session
    where (session.workspace_id, session.factory_id, session.id, session.pipeline_id, session.updated_at) =
      (p_workspace_id, linked_factory_id, linked_session_id, linked_pipeline_id, p_expected_session_updated_at)
      and session.linear_issue_id = p_observation->>'linkedIssueId' and session.archived_at is null
      and session.phase_status in ('in_progress', 'awaiting_review', 'approved', 'rejected')
    for no key update;
    if not found then exit apply_if_current; end if;

    if exists (
      select 1 from internal.issue_automation_span_watermarks watermark
      join internal.issue_automation_state_spans span
        using (workspace_id, factory_id, source_namespace, source_issue_id, source_span_id)
      where (watermark.workspace_id, watermark.factory_id, watermark.source_namespace, watermark.source_issue_id) =
        (p_workspace_id, linked_factory_id, 'linear.issue-state', canonical_issue_id)
        and (observed_started_at < span.started_at or observed_updated_at < watermark.source_updated_at
          or (observed_started_at = span.started_at and observed_updated_at = watermark.source_updated_at
            and observed_span_id <> span.source_span_id)
          or (observed_span_id = span.source_span_id and (observed_started_at, p_observation->>'stateId')
            is distinct from (span.started_at, span.event->>'stateId')))
    ) then exit apply_if_current; end if;

    if p_retain_terminal_span then
      event := internal.normalize_factory_automation_event(jsonb_build_object(
        'kind', 'issue-state', 'stateId', p_observation->'stateId',
        'teamId', p_observation->'teamId', 'projectId', p_observation->'projectId'
      ));
      perform internal.record_issue_automation_state_span(p_workspace_id, linked_factory_id, 'linear.issue-state',
        canonical_issue_id, observed_span_id, observed_started_at, observed_updated_at, event, true);
      if not exists (
        select 1 from internal.issue_automation_span_watermarks watermark
        where (watermark.workspace_id, watermark.factory_id, watermark.source_namespace, watermark.source_issue_id,
          watermark.source_span_id, watermark.source_updated_at) = (p_workspace_id, linked_factory_id, 'linear.issue-state',
          canonical_issue_id, observed_span_id, observed_updated_at)
      ) then exit apply_if_current; end if;
    end if;

    if p_retain_terminal_span and exists (
      select 1 from public.session_restart_lineages restart
      join public.sessions restarted on restarted.id = restart.session_id
      join internal.session_linear_transition_receipts receipt on receipt.session_id = restart.session_id
      where (restart.workspace_id, restart.session_id, restart.linear_issue_context_id) =
        (p_workspace_id, linked_session_id, p_observation->>'linkedIssueId')
        and observed_started_at <= receipt.baseline_at and restarted.phase_status <> 'approved'
    ) then
      -- Someone restarted work on an issue that was already Done or Canceled. That
      -- status must not stop the new work. Once approved, the session has finished.
      select 'observed'::text as outcome, '{}'::uuid[] as job_ids, '{}'::uuid[] as run_ids,
        null::uuid as job_id, null::uuid as run_id into applied;
    else
      select * into strict applied from public.apply_linear_session_transition(linked_session_id, p_workspace_id,
        p_observation->>'linkedIssueId', p_expected_session_updated_at, p_expected_routing_updated_at, observed_span_id,
        observed_started_at, p_observation->>'stateId', observed_updated_at, p_status_name, p_agent_model_provider,
        p_agent_model_name, p_run_type);
    end if;

    -- When Done or Canceled ends this session or starts its landing, it also ends the
    -- sessions that restarts replaced on the way to it. Landing ends in an approval, not
    -- in another status, so this is the last status that can reach them. Follow only the
    -- restarts connected to this session: others can mention an issue they never held.
    -- Each keeps its own baseline and span, so a status ends it at most once.
    if p_retain_terminal_span and applied.outcome in ('completed', 'archived', 'routed') then
      for earlier in
        with recursive related(session_id) as (
          select linked_session_id
          union
          select case when restart.session_id = related.session_id then restart.source_session_id else restart.session_id end
          from related join public.session_restart_lineages restart
            on related.session_id in (restart.session_id, restart.source_session_id)
          where (restart.workspace_id, restart.linear_issue_context_id) =
            (p_workspace_id, p_observation->>'linkedIssueId')
        )
        select session.id from related join public.sessions session on session.id = related.session_id
        left join internal.session_linear_transition_receipts receipt on receipt.session_id = session.id
        where session.workspace_id = p_workspace_id and session.id <> linked_session_id
          and session.linear_issue_id is null and session.archived_at is null
          and observed_started_at > coalesce(receipt.baseline_at, session.created_at)
          and receipt.source_span_id is distinct from observed_span_id
        order by session.id
      loop
        select * into strict retired from public.archive_session_job_attempts(earlier.id, p_workspace_id,
          'Linear issue moved to "' || p_status_name || '".', applied.outcome = 'completed');
        applied.job_ids := applied.job_ids || retired.job_ids;
        applied.run_ids := applied.run_ids || retired.run_ids;
        insert into internal.session_linear_transition_receipts as receipt (session_id, baseline_at, source_span_id,
          source_started_at, source_state_id, issue_updated_at)
        select session.id, session.created_at, observed_span_id, observed_started_at, p_observation->>'stateId',
          observed_updated_at from public.sessions session where session.id = earlier.id
        on conflict on constraint session_linear_transition_receipts_pkey do update
          set source_span_id = excluded.source_span_id, source_started_at = excluded.source_started_at,
            source_state_id = excluded.source_state_id, issue_updated_at = excluded.issue_updated_at,
            routing_config = null, observed_at = now();
      end loop;
    end if;

    return query select applied.outcome::text, applied.job_ids::uuid[], applied.run_ids::uuid[],
      applied.job_id::uuid, applied.run_id::uuid;
    return;
  end apply_if_current;

  return query select 'stale'::text, '{}'::uuid[], '{}'::uuid[], null::uuid, null::uuid;
end;
$$;

-- Sessions restarted before this migration. Only a status set from now on acts on them.
insert into internal.session_linear_transition_receipts(session_id, baseline_at)
select restart.session_id, clock_timestamp() from public.session_restart_lineages restart
where restart.linear_issue_context_id is not null
on conflict (session_id) do nothing;

-- Give each issue to its newest restarted session if that session is still open.
do $$
declare newest record; holder_session_id uuid;
begin
  for newest in
    select latest.* from (
      select distinct on (restart.workspace_id, restart.linear_issue_context_id)
        restart.workspace_id, restart.linear_issue_context_id as issue_id, session.id as session_id,
        session.archived_at, session.phase_status
      from public.session_restart_lineages restart
      join public.sessions session on session.id = restart.session_id
      where restart.linear_issue_context_id is not null
      order by restart.workspace_id, restart.linear_issue_context_id, session.number desc
    ) latest
    where latest.archived_at is null and latest.phase_status <> 'approved'
  loop
    select holder.id into holder_session_id from public.sessions holder
    where (holder.workspace_id, holder.linear_issue_id) = (newest.workspace_id, newest.issue_id);
    if holder_session_id is null or exists (
      select 1 from public.session_restart_lineages restart
      where (restart.workspace_id, restart.linear_issue_context_id) = (newest.workspace_id, newest.issue_id)
        and holder_session_id in (restart.session_id, restart.source_session_id)
    ) then
      update public.sessions holder set linear_issue_id = null where holder.id = holder_session_id;
      update public.sessions session set linear_issue_id = newest.issue_id where session.id = newest.session_id;
    end if;
  end loop;
end;
$$;
