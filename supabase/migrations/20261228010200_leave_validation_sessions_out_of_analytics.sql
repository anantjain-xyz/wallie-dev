-- Migration: leave_validation_sessions_out_of_analytics
--
-- A workflow that joins several repositories checks each joined tree in a job of
-- its own, and a job needs a session. Nobody requested, reviews or approves that
-- session and it can never publish a pull request, but it was treated like any
-- other: it stayed "not merged yet" in request-to-merge and request-to-deployment
-- for good, added phase time, and appeared in every session list.
--
-- - `rebuild_factory_flow_session` no longer projects a repository validation, so
--   every flow metric leaves it out. The observations stay as recorded. The
--   validation's marker is written after its session in the same transaction, so
--   only the projection, which runs later, can tell them apart.
-- - `list_sidebar_sessions`, `list_bot_owner_sessions` and the `sessions` operation
--   of `project_factory_session_read` (the factory API) leave it out.
--
-- The session stays readable by its number: the workflow timeline links to it.
-- Signatures, options and grants are unchanged.

set lock_timeout = '5s';

create function internal.repository_validation_session_ids(p_workspace_id uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(marker.session_id), '{}'::uuid[])
  from internal.factory_workflow_executions workflow
  join internal.factory_workflow_repository_validation_jobs marker
    on marker.root_session_id = workflow.root_session_id
  where workflow.workspace_id = p_workspace_id
    -- This function bypasses RLS, so it names only sessions the caller can read.
    and workflow.factory_id = any ((select internal.current_user_factory_ids())::uuid[])
$$;

comment on function internal.repository_validation_session_ids(uuid) is
  'The sessions of a workspace, in factories the caller can access, that only run a workflow''s repository validation. Session lists leave them out. Read it once per call, not once per row.';

revoke all on function internal.repository_validation_session_ids(uuid) from public;
grant execute on function internal.repository_validation_session_ids(uuid) to authenticated, service_role;

create or replace function internal.rebuild_factory_flow_session(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid, p_snapshot_at timestamp with time zone) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  request internal.factory_outcome_observations%rowtype;
  last_observed_at timestamptz;
  unfinished text[];
begin
  -- A repository validation is work inside a workflow, not a request: it has no
  -- merge or deployment of its own. Segments go with the projected session.
  if exists (select 1 from internal.factory_workflow_repository_validation_jobs marker
      where marker.session_id = p_session_id) then
    delete from internal.factory_flow_projection_sessions where session_id = p_session_id;
    return;
  end if;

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

create or replace function public.list_sidebar_sessions(
  p_workspace_id uuid,
  p_limit integer default 30,
  p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null
) returns jsonb
    language plpgsql stable security invoker
    set search_path to ''
    as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_member_id uuid;
  v_validation_ids uuid[];
  v_pinned jsonb := '[]'::jsonb;
  v_recent jsonb;
  v_has_more boolean;
begin
  if (p_cursor_updated_at is null) <> (p_cursor_id is null) then
    raise exception 'A cursor needs both updated_at and id.' using errcode = '22023';
  end if;
  if auth.uid() is null or p_workspace_id is null then
    return jsonb_build_object('pinned', '[]'::jsonb, 'recent', '[]'::jsonb, 'hasMore', false);
  end if;

  select member.id into v_member_id
  from public.workspace_members member
  where member.workspace_id = p_workspace_id
    and member.user_id = auth.uid()
    and member.kind = 'human'
    and member.is_active;
  if not found then
    return jsonb_build_object('pinned', '[]'::jsonb, 'recent', '[]'::jsonb, 'hasMore', false);
  end if;

  select coalesce(jsonb_agg(pinned.item order by pinned.pinned_at desc, pinned.id desc), '[]'::jsonb)
    into v_pinned
  from (
    select session.id, pin.pinned_at,
      jsonb_build_object(
        'id', session.id, 'number', session.number, 'title', session.title,
        'factoryId', session.factory_id, 'phaseStatus', session.phase_status,
        'updatedAt', session.updated_at, 'pinnedAt', pin.pinned_at
      ) as item
    from public.session_pins pin
    join public.sessions session on session.id = pin.session_id
    where pin.workspace_id = p_workspace_id
      and pin.member_id = v_member_id
      and session.workspace_id = p_workspace_id
      and session.archived_at is null
      and session.execution_purpose = 'production'
  ) pinned;

  v_validation_ids := internal.repository_validation_session_ids(p_workspace_id);

  with page as (
    select session.id, session.updated_at,
      jsonb_build_object(
        'id', session.id, 'number', session.number, 'title', session.title,
        'factoryId', session.factory_id, 'phaseStatus', session.phase_status,
        'updatedAt', session.updated_at, 'pinnedAt', null
      ) as item
    from public.sessions session
    where session.workspace_id = p_workspace_id
      and session.archived_at is null
      and session.execution_purpose = 'production'
      and session.id <> all (v_validation_ids)
      and (
        p_cursor_updated_at is null
        or (session.updated_at, session.id) < (p_cursor_updated_at, p_cursor_id)
      )
      and not exists (
        select 1 from public.session_pins pin
        where pin.member_id = v_member_id and pin.session_id = session.id
      )
    order by session.updated_at desc, session.id desc
    limit v_limit + 1
  ), numbered as (
    select page.*, row_number() over (order by page.updated_at desc, page.id desc) as position
    from page
  )
  select
    coalesce(jsonb_agg(numbered.item order by numbered.position)
      filter (where numbered.position <= v_limit), '[]'::jsonb),
    count(*) > v_limit
    into v_recent, v_has_more
  from numbered;

  return jsonb_build_object('pinned', v_pinned, 'recent', v_recent, 'hasMore', v_has_more);
end;
$$;

create or replace function public.list_bot_owner_sessions(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_status text default null,
  p_search text default null,
  p_factory_slug text default null,
  p_include_archived boolean default false,
  p_limit integer default 10
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $_$
declare
  owner public.workspace_members;
  workspace_slug text;
  factory_ids uuid[];
  validation_ids uuid[];
  row_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
  search_raw text := nullif(btrim(left(coalesce(p_search, ''), 200), E' \t\r\n'), '');
  search_digits text;
  search_number integer;
  search_query tsquery;
  search_like text;
  page_rows jsonb;
  more boolean;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_status is not null and p_status not in ('in_progress', 'awaiting_review', 'approved', 'rejected', 'failed') then
    raise exception 'Unknown session status filter.' using errcode = '22023';
  end if;

  if search_raw ~ '^#?[0-9]+$' then
    search_digits := ltrim(ltrim(search_raw, '#'), '0');
    -- Bound the cast first: large input stays text search.
    if length(search_digits) between 1 and 10 then
      if search_digits::bigint <= 2147483647 then
        search_number := search_digits::integer;
        search_raw := search_digits;
      end if;
    end if;
  end if;
  if search_raw is not null then
    search_query := websearch_to_tsquery('simple', search_raw);
    search_like := '%' || replace(replace(replace(lower(search_raw), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select w.slug into strict workspace_slug from public.workspaces w where w.id = owner.workspace_id;
  select coalesce(array_agg(f.id), '{}'::uuid[]) into factory_ids
  from public.factories f
  where f.workspace_id = owner.workspace_id
    and (p_factory_slug is null or f.slug = p_factory_slug)
    and internal.member_can_access_factory(f.workspace_id, f.id, owner.id);

  validation_ids := internal.repository_validation_session_ids(owner.workspace_id);

  with matching as (
    select s.id, s.workspace_id, s.factory_id, s.number, s.title, s.phase_status, s.current_stage_id,
      s.archived_at, s.linear_issue_id, s.updated_at,
      coalesce(s.number = search_number, false) as exact_number,
      latest.status as latest_run_status,
      internal.bot_session_display_status(s.phase_status, latest.status) as display_status
    from public.sessions s
    left join lateral (
      select run.status from public.agent_runs run
      where run.workspace_id = s.workspace_id and run.session_id = s.id
      order by run.created_at desc, run.id desc
      limit 1
    ) latest on true
    where s.workspace_id = owner.workspace_id
      and s.factory_id = any(factory_ids)
      and s.execution_purpose = 'production'
      and s.id <> all (validation_ids)
      and (coalesce(p_include_archived, false) or s.archived_at is null)
      and (
        search_raw is null
        or s.number = search_number
        or s.search_document @@ search_query
        or s.search_text like search_like escape '\'
      )
  ), page as (
    select matching.*, row_number() over (
      order by matching.exact_number desc, matching.updated_at desc, matching.id desc) as rn
    from matching
    where p_status is null or matching.display_status = p_status
    order by matching.exact_number desc, matching.updated_at desc, matching.id desc
    limit row_limit + 1
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', page.id,
      'number', page.number,
      'title', left(page.title, 200),
      'path', '/w/' || workspace_slug || '/sessions/' || page.number,
      'factory', jsonb_build_object('slug', f.slug, 'name', f.name),
      'stage', case when stage.id is null then null
        else jsonb_build_object('slug', stage.slug, 'name', stage.name, 'position', stage.position) end,
      'phase_status', page.phase_status,
      'status', page.display_status,
      'latest_run_status', page.latest_run_status,
      'archived', page.archived_at is not null,
      'linear_issue_id', page.linear_issue_id,
      'pull_request', pr.pull_request,
      'updated_at', page.updated_at
    ) order by page.rn) filter (where page.rn <= row_limit), '[]'::jsonb),
    coalesce(bool_or(page.rn > row_limit), false)
  into page_rows, more
  from page
  join public.factories f on f.id = page.factory_id and f.workspace_id = page.workspace_id
  left join public.pipeline_stages stage on stage.id = page.current_stage_id
  left join lateral (
    select jsonb_build_object(
      'url', spr.pull_request_url, 'number', spr.pull_request_number,
      'state', spr.pull_request_state, 'is_draft', spr.is_draft
    ) as pull_request
    from public.session_pull_requests spr
    left join public.github_repositories repo on repo.id = spr.github_repository_id
      and repo.workspace_id = spr.workspace_id and repo.factory_id = page.factory_id
    where spr.workspace_id = page.workspace_id and spr.session_id = page.id
      and (spr.github_repository_id is null or repo.id is not null)
    order by spr.created_at desc, spr.id desc
    limit 1
  ) pr on true;

  return jsonb_build_object('sessions', page_rows, 'has_more', more);
end;
$_$;

CREATE OR REPLACE FUNCTION internal.project_factory_session_read(p_workspace_id uuid, p_factory_id uuid, p_repository_id uuid, p_operation public.factory_session_read_operation, p_session_id uuid, p_run_id uuid, p_artifact_id uuid, p_limit integer, p_before_session_number integer, p_before_created_at timestamp with time zone, p_before_id uuid, p_conversation_direction text, p_conversation_sequence integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    SET plan_cache_mode TO 'force_custom_plan'
    AS $$
declare
  target public.sessions;
  result jsonb;
  workspace_slug text;
  forward boolean := p_conversation_direction = 'after';
begin
  if p_session_id is not null then
    select (session.admitted_session).* into target from internal.factory_session_read_owners session
    where (session.id, session.workspace_id, session.factory_id, session.github_repository_id) =
      (p_session_id, p_workspace_id, p_factory_id, p_repository_id);
    if not found then return jsonb_build_object('status', 'not_found'); end if;
  end if;

  case p_operation
    when 'sessions' then
      with candidates as materialized (
        select session.admitted_session as item, session.number from internal.factory_session_read_owners session
        where (session.workspace_id, session.factory_id, session.github_repository_id) =
          (p_workspace_id, p_factory_id, p_repository_id)
          and (p_before_session_number is null or session.number < p_before_session_number)
          and session.id <> all ((select internal.repository_validation_session_ids(p_workspace_id))::uuid[])
        order by session.number desc limit p_limit + 1
      ), page as materialized (
        select * from candidates order by number desc limit p_limit
      )
      select jsonb_build_object(
        'items', coalesce(jsonb_agg(internal.factory_session_read_summary(item) order by number desc), '[]'::jsonb),
        'nextCursor', case when (select count(*) from candidates) > p_limit then jsonb_build_object('number', min(number)) end
      ) into result from page;

    when 'session' then
      result := internal.factory_session_read_summary(target);

    when 'conversation' then
      if not exists (
        select 1 from public.session_conversations conversation
        where (conversation.session_id, conversation.workspace_id, conversation.factory_id) =
          (target.id, target.workspace_id, target.factory_id)
      ) then return jsonb_build_object('status', 'unavailable'); end if;

      with candidates as materialized (
        (select message.* from public.session_conversation_messages message
        where not forward and (message.session_id, message.workspace_id, message.factory_id) =
          (target.id, target.workspace_id, target.factory_id)
          and (p_conversation_sequence is null or message.sequence < p_conversation_sequence)
        order by message.sequence desc limit p_limit + 1)
        union all
        (select message.* from public.session_conversation_messages message
        where forward and (message.session_id, message.workspace_id, message.factory_id) =
          (target.id, target.workspace_id, target.factory_id)
          and (p_conversation_sequence is null or message.sequence > p_conversation_sequence)
        order by message.sequence limit p_limit + 1)
      ), page as materialized (
        select * from candidates
        order by case when forward then sequence else -sequence end limit p_limit
      )
      select jsonb_build_object(
        'sessionId', target.id, 'sessionNumber', target.number,
        'items', coalesce(jsonb_agg(jsonb_build_object(
          'sequence', page.sequence,
          'kind', page.kind,
          'authorKind', page.author_kind,
          'authorLabel', page.author_label,
          'createdAt', page.created_at,
          'bodyMarkdown', page.body_md,
          'bodyTruncated', page.body_truncated,
          'runId', page.run_id,
          'attemptCount', page.attempt_count,
          'artifactId', page.artifact_id,
          'source', case when source.id is not null then internal.factory_session_read_source(source) end
        ) order by page.sequence), '[]'::jsonb),
        'nextCursor', case when (select count(*) from candidates) > p_limit
          then jsonb_build_object('sequence', case when forward then max(page.sequence) else min(page.sequence) end) end,
        'sourceLinks', (
          select coalesce(jsonb_agg(internal.factory_session_read_source(links.item) order by links.created_at, links.id), '[]'::jsonb)
          from (
            select source as item, source.created_at, source.id from public.session_conversation_sources source
            where (source.session_id, source.workspace_id, source.factory_id) = (target.id, target.workspace_id, target.factory_id)
            order by source.created_at, source.id limit 50
          ) links
        )
      ) into result from page
      left join public.session_conversation_sources source on
        (source.id, source.session_id, source.workspace_id, source.factory_id) =
        (page.source_id, page.session_id, page.workspace_id, page.factory_id);

    when 'runs' then
      with candidates as materialized (
        select run as item, run.created_at, run.id, session.number
        from public.agent_runs run
        join internal.factory_session_read_owners session on (session.id, session.workspace_id) = (run.session_id, run.workspace_id)
        where (session.workspace_id, session.factory_id, session.github_repository_id) =
          (p_workspace_id, p_factory_id, p_repository_id)
          and (p_session_id is null or run.session_id = p_session_id)
          and (p_before_created_at is null or (run.created_at, run.id) < (p_before_created_at, p_before_id))
        order by run.created_at desc, run.id desc limit p_limit + 1
      ), page as materialized (
        select * from candidates order by created_at desc, id desc limit p_limit
      )
      select jsonb_build_object(
        'items', coalesce(jsonb_agg(internal.factory_session_read_run(item, number, p_repository_id)
          order by created_at desc, id desc), '[]'::jsonb),
        'nextCursor', case when (select count(*) from candidates) > p_limit then (
          select jsonb_build_object('createdAt', tail.created_at, 'id', tail.id)
          from page tail order by tail.created_at, tail.id limit 1
        ) end
      ) into result from page;

    when 'run' then
      select internal.factory_session_read_run(run, session.number, p_repository_id) into result
      from public.agent_runs run
      join internal.factory_session_read_owners session on (session.id, session.workspace_id) = (run.session_id, run.workspace_id)
      where run.id = p_run_id and (session.workspace_id, session.factory_id, session.github_repository_id) =
        (p_workspace_id, p_factory_id, p_repository_id)
        and (p_session_id is null or run.session_id = p_session_id);

    when 'artifact' then
      select case when artifact.stage_id is not null and producer.run_id is not null
        and jsonb_typeof(artifact.artifact_json) = 'string' and octet_length(artifact.artifact_json #>> '{}') <= 1048576
        then jsonb_build_object(
          'id', artifact.id,
          'sessionId', session.id,
          'sessionNumber', session.number,
          'stageId', artifact.stage_id,
          'stageSlug', artifact.stage_slug,
          'version', artifact.version,
          'createdAt', artifact.created_at,
          'bodyMarkdown', artifact.artifact_json #>> '{}',
          'provenance', jsonb_build_object(
            'runId', producer.run_id, 'attemptCount', producer.attempt_count,
            'checkpointRunId', producer.run_id, 'commitSha', producer.commit_sha
          )
        ) end into result
      from public.session_artifacts artifact
      join internal.factory_session_read_owners session on
        (session.id, session.workspace_id) = (artifact.session_id, artifact.workspace_id)
      left join lateral internal.factory_session_artifact_producer(artifact, p_repository_id) producer on true
      where artifact.id = p_artifact_id
        and (session.workspace_id, session.factory_id, session.github_repository_id) = (p_workspace_id, p_factory_id, p_repository_id)
        and (p_session_id is null or artifact.session_id = p_session_id)
        and (p_run_id is null or producer.run_id = p_run_id);
      if found and result is null then return jsonb_build_object('status', 'unavailable'); end if;
  end case;

  if result is null then return jsonb_build_object('status', 'not_found'); end if;
  select workspace.slug into strict workspace_slug from public.workspaces workspace where workspace.id = p_workspace_id;
  return jsonb_build_object('status', 'ok', 'workspaceSlug', workspace_slug, 'data', result);
end;
$$;

-- Validations projected so far: the next projection batch removes them.
insert into internal.factory_flow_projection_dirty_sessions as dirty (session_id, workspace_id, factory_id, queued_at)
select projected.session_id, projected.workspace_id, projected.factory_id, statement_timestamp()
from internal.factory_workflow_repository_validation_jobs marker
join internal.factory_flow_projection_sessions projected on projected.session_id = marker.session_id
on conflict (session_id) do update set queued_at = least(dirty.queued_at, excluded.queued_at);
