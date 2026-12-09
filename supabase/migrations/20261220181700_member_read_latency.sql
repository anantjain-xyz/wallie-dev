-- Member read latency: stop paying per-row policy cost on rows a page never shows.
--
-- Measured as a workspace member at production scale (92 sessions, 373 runs in
-- the largest workspace), almost all of the time in the run catalog, the
-- pipeline dashboard and the session list went to the agent_runs and
-- session_pull_requests policies, internal.can_access_session(session_id):
--
-- 1. internal.can_access_session was a SQL-language definer function whose
--    query calls the SQL-language definer internal.can_access_factory. A nested
--    non-inlinable SQL function is re-planned on every call, so every
--    agent_runs or session_pull_requests row a statement looked at cost about
--    0.3 ms. It is now PL/pgSQL with the same signature, volatility, owner,
--    search_path, grants and result: the session lookup is unchanged and the
--    factory check is a bare `return` expression, so PL/pgSQL keeps its plan
--    (and the SQL helper's cached plan) for the rest of the transaction. This
--    helper backs 37 select policies; each of them gets the same answer, more
--    cheaply. internal.can_access_factory is not changed.
--
-- 2. public.list_workspace_run_catalog joined every run in the workspace to its
--    session, then sorted to take the newest page. The session is now a
--    correlated primary-key probe, so the planner walks
--    agent_runs_workspace_created_id_idx in page order and stops at the page
--    boundary. Filters, columns and order are unchanged.
--
-- 3. public.get_session_list_page joined sessions a second time and aggregated
--    pull requests and repositories for every matching session before taking
--    the page. The first read now carries the session columns, and the
--    repository join (unique by id) and pull request aggregate (one row per
--    session) run only for the page rows. Neither can add or remove a row, so
--    rows, facets, counts and order are unchanged.
--
-- 4. The latest-run lookups in the session list, the pipeline dashboard and the
--    run catalog filter agent_runs by workspace and session and take the newest
--    run. With only (session_id, created_at, id) indexed, the planner fetched
--    every run of the session and sorted, evaluating the agent_runs policy for
--    each one; for a status filter that is every run in the factory. The new
--    (workspace_id, session_id, created_at desc, id desc) index lets it read
--    the newest visible run and stop.
--
-- public.get_filtered_pipeline_dashboard_page and public.get_session_detail_page
-- are not changed: the dashboard's cost was the per-row helper and the
-- latest-run lookup, and the detail page is a security definer that does a
-- fixed number of primary-key reads.

-- Fail fast instead of waiting behind another migration or long transaction.
set local lock_timeout = '5s';

create index if not exists agent_runs_workspace_session_created_id_idx
  on public.agent_runs (workspace_id, session_id, created_at desc, id desc);

create or replace function internal.can_access_session(target_session_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  session_workspace_id uuid;
  session_factory_id uuid;
begin
  select session.workspace_id, session.factory_id
    into session_workspace_id, session_factory_id
  from public.sessions session
  where session.id = target_session_id
    and session.execution_purpose = 'production';

  if not found then
    return false;
  end if;

  -- Keep this a bare expression: PL/pgSQL evaluates it as a simple expression,
  -- so the SQL helper's plan is cached across rows instead of re-planned.
  return internal.can_access_factory(session_workspace_id, session_factory_id);
end;
$$;

comment on function internal.can_access_session(uuid) is
  'RLS helper: true when the session is a production session and the caller may access its '
  'factory (internal.can_access_factory). PL/pgSQL so the nested factory check is planned once '
  'per transaction, not once per row.';

revoke all on function internal.can_access_session(uuid) from public, anon, authenticated, service_role;
grant execute on function internal.can_access_session(uuid) to authenticated, service_role;

create or replace function public.list_workspace_run_catalog(
  p_workspace_id uuid,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null,
  p_session_id uuid default null,
  p_status public.agent_run_status default null,
  p_provider text default null,
  p_stage_id uuid default null,
  p_run_id uuid default null,
  p_limit integer default 20,
  p_factory_id uuid default null,
  p_agent_id uuid default null,
  p_agent_prompt_revision_id uuid default null
) returns table (
  run_id uuid,
  session_id uuid,
  session_number integer,
  session_title text,
  job_id uuid,
  attempt_count integer,
  stage_id uuid,
  stage_name text,
  model_provider text,
  model_name text,
  status public.agent_run_status,
  created_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  last_activity_at timestamptz,
  source_recovery_required boolean,
  has_events boolean,
  capture_ended boolean,
  capture_interrupted boolean,
  failure_receipt text,
  input_tokens bigint,
  output_tokens bigint,
  total_cost_usd numeric,
  token_provenance text,
  cost_provenance text,
  usage_finalized_at timestamptz,
  transcript_expired_at timestamptz,
  factory_id uuid,
  stage_ordinal integer,
  newer_run_id uuid
) language plpgsql stable security invoker set search_path = ''
  set plan_cache_mode = force_custom_plan as $$
begin
  if not exists(select 1 from public.workspaces w
    where w.id = p_workspace_id and w.deletion_requested_at is null) then
    raise exception 'Run catalog workspace is unavailable.' using errcode = 'P0002';
  end if;
  -- RLS applies independently to runs, sessions, messages and events. The
  -- bounded page is selected before any per-run transcript metadata lookup.
  --
  -- The session is a correlated primary-key probe (LIMIT 1 over a unique key)
  -- rather than a plain join, so the planner walks
  -- agent_runs_workspace_created_id_idx in page order and stops at the page
  -- boundary. A plain join let it hash-join and sort every run in the
  -- workspace, evaluating the agent_runs policy once per run.
  return query
  with page as materialized (
    select r.id, r.session_id, s.number, left(s.title, 200) as title,
      r.agent_job_id, r.attempt_count, r.stage_id, left(r.stage_name, 128) as stage_name,
      left(r.model_provider, 64) as model_provider, left(r.model_name, 128) as model_name,
      r.status, r.created_at, r.started_at, r.finished_at, r.last_activity_at,
      r.source_recovery_required, r.input_tokens, r.output_tokens, r.total_cost_usd,
      r.token_provenance, r.cost_provenance, r.usage_finalized_at, s.factory_id
    from public.agent_runs r
    cross join lateral (
      select session.workspace_id, session.factory_id, session.number, session.title,
        session.execute_pinned_definition, session.factory_definition_revision_id
      from public.sessions session
      where session.id = r.session_id and session.workspace_id = r.workspace_id
        and (p_factory_id is null or session.factory_id = p_factory_id)
      limit 1
    ) s
    where r.workspace_id = p_workspace_id
      and (p_session_id is null or r.session_id = p_session_id)
      and (p_status is null or r.status = p_status)
      and (p_provider is null or r.model_provider = p_provider)
      and (p_stage_id is null or r.stage_id = p_stage_id)
      and (p_run_id is null or r.id = p_run_id)
      and (
        (p_agent_id is null and p_agent_prompt_revision_id is null)
        -- Legacy rows can have a synthetic default pin. Only a revision that
        -- existed at creation on a versioned execution is attributable here.
        or (
          r.agent_id = p_agent_id and r.agent_prompt_revision_id = p_agent_prompt_revision_id
          and s.execute_pinned_definition
          and exists (
            select 1 from public.factory_agent_prompt_revisions prompt
            where (prompt.workspace_id, prompt.factory_id, prompt.agent_id, prompt.id) =
              (r.workspace_id, s.factory_id, r.agent_id, r.agent_prompt_revision_id)
              and prompt.created_at <= r.created_at
          )
          and exists (
            select 1 from public.factory_definition_revisions definition
            where (definition.workspace_id, definition.factory_id, definition.id) =
              (s.workspace_id, s.factory_id, s.factory_definition_revision_id)
              and definition.definition_json::jsonb ? 'implementationAgent'
          )
        )
      )
      and ((p_before_created_at is null and p_before_id is null)
        or (p_before_created_at is not null and p_before_id is not null
          and (r.created_at, r.id) < (p_before_created_at, p_before_id)))
    order by r.created_at desc, r.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 51)
  )
  select p.id, p.session_id, p.number, p.title, p.agent_job_id, p.attempt_count,
    p.stage_id, p.stage_name, p.model_provider, p.model_name, p.status,
    p.created_at, p.started_at, p.finished_at, p.last_activity_at, p.source_recovery_required,
    event_presence.present is true,
    capture_end.sequence is not null,
    coalesce(capture_end.status = 'interrupted', false),
    case when receipt.value->'version' = '1'::jsonb
      and (receipt.value->>'category', receipt.value->>'code') in (
        ('configuration', 'credentials'), ('configuration', 'sandbox_configuration'),
        ('configuration', 'repository_configuration'), ('configuration', 'agent_configuration'),
        ('agent_exit', 'agent_exit'), ('agent_exit', 'agent_incomplete'),
        ('timeout', 'timeout'), ('budget', 'budget'), ('publication', 'publication'), ('unknown', 'unknown'))
      then jsonb_build_object('version', 1, 'category', receipt.value->>'category',
        'code', receipt.value->>'code')::text
      else null end,
    p.input_tokens, p.output_tokens, p.total_cost_usd,
    p.token_provenance, p.cost_provenance, p.usage_finalized_at, expiry.expired_at,
    p.factory_id, stage_history.ordinal, newer.id
  from page p
  cross join lateral (
    select count(*)::integer as ordinal
    from public.agent_runs prior
    where prior.workspace_id = p_workspace_id and prior.session_id = p.session_id
      and prior.stage_id is not distinct from p.stage_id
      and (prior.created_at, prior.id) <= (p.created_at, p.id)
  ) stage_history
  left join lateral (
    select later.id
    from public.agent_runs later
    where p.status in ('error', 'canceled') and later.workspace_id = p_workspace_id
      and later.session_id = p.session_id and later.stage_id is not distinct from p.stage_id
      and (later.created_at, later.id) > (p.created_at, p.id)
    order by later.created_at, later.id
    limit 1
  ) newer on true
  left join public.agent_run_transcript_expirations expiry
    on expiry.run_id = p.id and expiry.workspace_id = p_workspace_id
  left join lateral (
    select true as present from public.agent_run_events e
    where e.agent_run_id = p.id and e.workspace_id = p_workspace_id
      and e.attempt_count = p.attempt_count
    limit 1
  ) event_presence on true
  left join lateral (
    select e.sequence, e.payload->>'status' as status
    from public.agent_run_events e
    where e.agent_run_id = p.id and e.workspace_id = p_workspace_id
      and e.attempt_count = p.attempt_count and e.kind = 'capture_end'
    order by e.sequence desc limit 1
  ) capture_end on true
  left join lateral (
    select case when octet_length(m.message_md) <= 512 then
      case when m.message_md is json object then m.message_md::jsonb else null end
      else null end as value
    from public.agent_run_messages m
    where m.agent_run_id = p.id and m.workspace_id = p_workspace_id and m.kind = 'run_failure'
    limit 1
  ) receipt on true
  order by p.created_at desc, p.id desc;
end;
$$;

revoke all on function public.list_workspace_run_catalog(uuid, timestamptz, uuid, uuid, public.agent_run_status, text, uuid, uuid, integer, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_workspace_run_catalog(uuid, timestamptz, uuid, uuid, public.agent_run_status, text, uuid, uuid, integer, uuid, uuid, uuid)
  to authenticated;

comment on function public.list_workspace_run_catalog(uuid, timestamptz, uuid, uuid, public.agent_run_status, text, uuid, uuid, integer, uuid, uuid, uuid)
  is 'Scoped run metadata only, at most 51 rows. Preserve timestamp precision in the descending created_at/id cursor; refresh the head for concurrent appends.';

create or replace function public.get_session_list_page(
  target_workspace_slug text,
  session_scope text default 'all',
  stage_filter_slug text default null,
  search_query text default null,
  page_limit integer default 50,
  cursor_updated_at timestamptz default null,
  cursor_id uuid default null,
  sort_key text default 'updated',
  cursor_number integer default null,
  target_factory_id uuid default null,
  status_filter text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_workspace_id uuid;
  v_factory_ids uuid[];
  v_limit integer := least(greatest(coalesce(page_limit, 50), 1), 100);
  v_scope text := case
    when session_scope in ('all', 'active', 'archived') then session_scope
    else 'all'
  end;
  v_sort text := case
    when sort_key in ('updated', 'oldest', 'number') then sort_key
    else 'updated'
  end;
  v_stage_slug text := nullif(stage_filter_slug, '');
  v_status text := case
    when status_filter in ('awaiting_review', 'in_progress', 'approved', 'rejected', 'failed')
      then status_filter
    else null
  end;
  v_search_raw text := nullif(
    regexp_replace(coalesce(search_query, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
  v_search_digits text := null;
  v_search_number integer := null;
  v_search_query tsquery := null;
  v_search_like_pattern text := null;
  v_rows jsonb := '[]'::jsonb;
  v_stage_facets jsonb := '[]'::jsonb;
  v_scope_facets jsonb := jsonb_build_object('active', 0, 'archived', 0, 'all', 0);
  v_has_any_session boolean := false;
  v_has_more boolean := false;
begin
  if v_search_raw ~ '^#?[0-9]+$' then
    v_search_digits := ltrim(ltrim(v_search_raw, '#'), '0');
    -- Bound the cast first: malformed and arbitrarily large input stays text search.
    if length(v_search_digits) between 1 and 10 then
      if v_search_digits::bigint <= 2147483647 then
        v_search_number := v_search_digits::integer;
        v_search_raw := v_search_digits;
      end if;
    end if;
  end if;

  if v_search_raw is not null then
    v_search_query := websearch_to_tsquery('simple', v_search_raw);
    v_search_like_pattern := '%' ||
      replace(
        replace(
          replace(lower(v_search_raw), '\', '\\'),
          '%',
          '\%'
        ),
        '_',
        '\_'
      ) ||
      '%';
  end if;

  select w.id
  into v_workspace_id
  from public.workspaces w
  join public.workspace_members wm
    on wm.workspace_id = w.id
  where w.slug = target_workspace_slug
    and wm.user_id = auth.uid()
    and wm.is_active
    and wm.kind = 'human'
  limit 1;

  if v_workspace_id is null then
    return null;
  end if;

  select coalesce(array_agg(factory.id), '{}'::uuid[])
  into v_factory_ids
  from public.factories factory
  where factory.workspace_id = v_workspace_id
    and (target_factory_id is null or factory.id = target_factory_id)
    and internal.can_access_factory(factory.workspace_id, factory.id);

  select exists (
    select 1
    from public.sessions s
    where s.workspace_id = v_workspace_id
      and s.factory_id = any(v_factory_ids)
  )
  into v_has_any_session;

  -- Every session column the page renders is carried here, so the page below
  -- reads the session once (under its RLS policy) and joins repositories and
  -- pull requests only for the rows that survive paging.
  with matching as materialized (
    select
      s.id,
      s.archived_at,
      s.created_at,
      s.current_artifact_version,
      s.current_stage_id,
      s.factory_id,
      s.github_repository_id,
      s.linear_issue_id,
      s.linear_issue_url,
      s.number,
      s.phase_status,
      s.pipeline_id,
      s.rejection_count,
      s.title,
      s.updated_at,
      s.workspace_id,
      ps.id as stage_id,
      ps.created_at as stage_created_at,
      ps.updated_at as stage_updated_at,
      ps.name as stage_name,
      ps.position as stage_position,
      ps.slug as stage_slug,
      lr.latest_run_status
    from public.sessions s
    join public.pipeline_stages ps on ps.id = s.current_stage_id
    left join lateral (
      select ar.status as latest_run_status
      from public.agent_runs ar
      where v_status is not null
        and ar.workspace_id = v_workspace_id
        and ar.session_id = s.id
      order by ar.created_at desc, ar.id desc
      limit 1
    ) lr on true
    where s.workspace_id = v_workspace_id
      and s.factory_id = any(v_factory_ids)
      and (
        v_status is null
        or v_status = 'failed'
        or s.phase_status::text = v_status
        or (v_status = 'in_progress' and s.phase_status = 'rejected')
      )
      and (
        v_search_raw is null
        or s.number = v_search_number
        or s.search_document @@ v_search_query
        or s.search_text like v_search_like_pattern escape '\'
      )
      and (
        v_status is null
        or v_status = case
          when lr.latest_run_status = 'error' then 'failed'
          when s.phase_status = 'rejected'
            and lr.latest_run_status in ('queued', 'started', 'running')
            then 'in_progress'
          else s.phase_status::text
        end
      )
  ), stage_groups as (
    select
      (array_agg(stage_name order by stage_updated_at desc, stage_created_at desc, stage_id desc))[1] as name,
      (array_agg(stage_position order by stage_updated_at desc, stage_created_at desc, stage_id desc))[1] as position,
      stage_slug as slug,
      count(*)::integer as session_count
    from matching
    where (v_scope <> 'active' or archived_at is null)
      and (v_scope <> 'archived' or archived_at is not null)
    group by stage_slug
  ), filtered as (
    select
      match.id,
      match.archived_at,
      match.created_at,
      match.current_artifact_version,
      match.current_stage_id,
      match.factory_id,
      match.github_repository_id,
      match.linear_issue_id,
      match.linear_issue_url,
      match.number,
      match.phase_status,
      match.pipeline_id,
      match.rejection_count,
      match.title,
      match.updated_at,
      match.workspace_id,
      match.stage_name as current_stage_name,
      match.stage_position as current_stage_position,
      match.stage_slug as current_stage_slug,
      match.latest_run_status as matched_run_status
    from matching match
    where (v_scope <> 'active' or match.archived_at is null)
      and (v_scope <> 'archived' or match.archived_at is not null)
      and (v_stage_slug is null or match.stage_slug = v_stage_slug)
      and (
        cursor_id is null
        or (
          v_search_number is not null
          and cursor_number = v_search_number
          and match.number <> v_search_number
        )
        or (
          coalesce(match.number = v_search_number, false)
            = coalesce(cursor_number = v_search_number, false)
          and (
            (
              v_sort = 'updated'
              and cursor_updated_at is not null
              and (
                match.updated_at < cursor_updated_at
                or (match.updated_at = cursor_updated_at and match.id < cursor_id)
              )
            )
            or (
              v_sort = 'oldest'
              and cursor_updated_at is not null
              and (
                match.updated_at > cursor_updated_at
                or (match.updated_at = cursor_updated_at and match.id > cursor_id)
              )
            )
            or (
              v_sort = 'number'
              and cursor_number is not null
              and (
                match.number < cursor_number
                or (match.number = cursor_number and match.id < cursor_id)
              )
            )
          )
        )
      )
    order by
      coalesce(match.number = v_search_number, false) desc,
      case when v_sort = 'updated' then match.updated_at end desc nulls last,
      case when v_sort = 'updated' then match.id::text end desc nulls last,
      case when v_sort = 'oldest' then match.updated_at end asc nulls last,
      case when v_sort = 'oldest' then match.id::text end asc nulls last,
      case when v_sort = 'number' then match.number end desc nulls last,
      case when v_sort = 'number' then match.id::text end desc nulls last
    limit v_limit + 1
  ),
  numbered as (
    select filtered.*, row_number() over () as rn
    from filtered
  ),
  -- Repository (unique by id) and pull request (one aggregate row) lookups
  -- cannot add or remove rows, so they run only for the page.
  with_latest_run as (
    select
      numbered.*,
      gr.full_name as repository_full_name,
      coalesce(prs.pull_request_count, 0)::integer as pull_request_count,
      coalesce(prs.pull_requests, '[]'::jsonb) as pull_requests,
      coalesce(numbered.matched_run_status, lr.latest_run_status) as latest_run_status
    from numbered
    left join public.github_repositories gr
      on gr.id = numbered.github_repository_id
     and gr.workspace_id = v_workspace_id
     and gr.factory_id = numbered.factory_id
    left join lateral (
      select
        count(*)::integer as pull_request_count,
        jsonb_agg(
          jsonb_build_object(
            'branchName', spr.branch_name,
            'id', spr.id,
            'isDraft', spr.is_draft,
            'pullRequestNumber', spr.pull_request_number,
            'pullRequestState', spr.pull_request_state,
            'pullRequestUrl', spr.pull_request_url,
            'repositoryFullName', repo.full_name,
            'repositoryHtmlUrl', repo.html_url,
            'updatedAt', spr.updated_at
          )
          order by spr.created_at desc
        ) as pull_requests
      from public.session_pull_requests spr
      left join public.github_repositories repo
        on repo.id = spr.github_repository_id
       and repo.workspace_id = v_workspace_id
       and repo.factory_id = numbered.factory_id
      where spr.workspace_id = v_workspace_id
        and spr.session_id = numbered.id
        and (spr.github_repository_id is null or repo.id is not null)
    ) prs on true
    left join lateral (
      select ar.status as latest_run_status
      from public.agent_runs ar
      where v_status is null
        and ar.workspace_id = v_workspace_id
        and ar.session_id = numbered.id
      order by ar.created_at desc, ar.id desc
      limit 1
    ) lr on true
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'archivedAt', archived_at,
          'createdAt', created_at,
          'currentArtifactVersion', current_artifact_version,
          'currentStageId', current_stage_id,
          'currentStageName', current_stage_name,
          'currentStagePosition', current_stage_position,
          'currentStageSlug', current_stage_slug,
          'id', id,
          'linearIssueId', linear_issue_id,
          'linearIssueUrl', linear_issue_url,
          'number', number,
          'phaseStatus', phase_status,
          'latestRunStatus', latest_run_status,
          'pipelineId', pipeline_id,
          'pullRequestCount', pull_request_count,
          'pullRequests', pull_requests,
          'rejectionCount', rejection_count,
          'repositoryFullName', repository_full_name,
          'title', title,
          'updatedAt', updated_at,
          'workspaceId', workspace_id
        )
        order by rn
      ) filter (where rn <= v_limit),
      '[]'::jsonb
    ),
    count(*) > v_limit,
    (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('count', session_count, 'name', name, 'position', position, 'slug', slug)
          order by position, name
        ),
        '[]'::jsonb
      )
      from stage_groups
    ),
    (
      select jsonb_build_object(
        'active', count(*) filter (where archived_at is null)::integer,
        'archived', count(*) filter (where archived_at is not null)::integer,
        'all', count(*)::integer
      )
      from matching
      where v_stage_slug is null or stage_slug = v_stage_slug
    )
  into v_rows, v_has_more, v_stage_facets, v_scope_facets
  from with_latest_run;

  if v_stage_slug is not null and not (v_stage_facets @> jsonb_build_array(jsonb_build_object('slug', v_stage_slug))) then
    select v_stage_facets || coalesce((
      select jsonb_build_array(
        jsonb_build_object('count', 0, 'name', ps.name, 'position', ps.position, 'slug', ps.slug)
      )
      from public.pipeline_stages ps
      join public.pipelines pipeline
        on pipeline.id = ps.pipeline_id
       and pipeline.workspace_id = ps.workspace_id
      where pipeline.workspace_id = v_workspace_id
        and pipeline.factory_id = any(v_factory_ids)
        and ps.slug = v_stage_slug
      order by ps.updated_at desc, ps.created_at desc, ps.id desc
      limit 1
    ), '[]'::jsonb)
    into v_stage_facets;
  end if;

  return jsonb_build_object(
    'hasAnySession', v_has_any_session,
    'hasMore', v_has_more,
    'scopeFacets', v_scope_facets,
    'sessions', v_rows,
    'stageFacets', v_stage_facets,
    'workspaceId', v_workspace_id
  );
end;
$$;

revoke all on function public.get_session_list_page(text, text, text, text, integer, timestamptz, uuid, text, integer, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_session_list_page(text, text, text, text, integer, timestamptz, uuid, text, integer, uuid, text)
  to authenticated;
