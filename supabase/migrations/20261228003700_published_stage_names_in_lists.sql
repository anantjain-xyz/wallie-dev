-- Migration: published_stage_names_in_lists
--
-- A published factory definition names its own stages, and a session runs the
-- stages of the definition it was created with. The session list and the board
-- read the live `pipeline_stages` rows instead, which a publish never renames. A
-- renamed stage kept its old name there, and a stage added in the factory editor
-- appeared as "Factory stage", the row that only reserves its id.
--
-- `get_session_list_page` now takes the name, slug and position of a pinned
-- session's stage from its definition, as the session page does, for the rows,
-- the stage filter and its counts. `get_filtered_pipeline_dashboard_page` takes
-- its lanes from the definition the factory runs now. A stage that definition no
-- longer has is named by the sessions still in it. Sessions without a pinned
-- definition keep the live names.
--
-- The board also returned no lanes for a factory other than the default one until
-- it had a session. It now returns the lanes of every factory's own pipeline, and
-- each lane says whether it is archived, because the live row cannot tell.
--
-- Both keep their signature, invoker security, search path and grants. They read
-- one definition per revision that the visible sessions use, so the last statement
-- checks access to `factory_definition_revisions` once per statement instead of
-- once per row, as 20261226190100 did for sessions. Visible rows do not change.
-- It needs a short exclusive lock on that table, held until commit.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_session_list_page(target_workspace_slug text, session_scope text DEFAULT 'all'::text, stage_filter_slug text DEFAULT NULL::text, search_query text DEFAULT NULL::text, page_limit integer DEFAULT 50, cursor_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, cursor_id uuid DEFAULT NULL::uuid, sort_key text DEFAULT 'updated'::text, cursor_number integer DEFAULT NULL::integer, target_factory_id uuid DEFAULT NULL::uuid, status_filter text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  with live_matching as materialized (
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
      case when s.execute_pinned_definition then s.factory_definition_revision_id end as pinned_revision_id,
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
  ),
  -- A pinned session runs the stages of its published definition, so it is
  -- named from there, as on the session page. Each definition is read once.
  pinned_stages as materialized (
    select
      revision.id as revision_id,
      revision.created_at,
      (stage.value ->> 'id')::uuid as stage_id,
      stage.value ->> 'name' as name,
      stage.position::integer as position,
      stage.value ->> 'slug' as slug
    from public.factory_definition_revisions revision
    cross join lateral jsonb_array_elements(revision.definition_json::jsonb -> 'stages')
      with ordinality as stage(value, position)
    where revision.workspace_id = v_workspace_id
      and revision.id = any (array(
        select distinct live.pinned_revision_id from live_matching live where live.pinned_revision_id is not null
      ))
  ),
  matching as materialized (
    select
      live.id,
      live.archived_at,
      live.created_at,
      live.current_artifact_version,
      live.current_stage_id,
      live.factory_id,
      live.github_repository_id,
      live.linear_issue_id,
      live.linear_issue_url,
      live.number,
      live.phase_status,
      live.pipeline_id,
      live.rejection_count,
      live.title,
      live.updated_at,
      live.workspace_id,
      live.stage_id,
      coalesce(pinned.created_at, live.stage_created_at) as stage_created_at,
      coalesce(pinned.created_at, live.stage_updated_at) as stage_updated_at,
      coalesce(pinned.name, live.stage_name) as stage_name,
      coalesce(pinned.position, live.stage_position) as stage_position,
      coalesce(pinned.slug, live.stage_slug) as stage_slug,
      live.latest_run_status
    from live_matching live
    left join pinned_stages pinned
      on pinned.revision_id = live.pinned_revision_id
     and pinned.stage_id = live.stage_id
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
    -- Published definitions first: a stage added by one has no other name.
    select v_stage_facets || coalesce((
      select jsonb_build_array(
        jsonb_build_object('count', 0, 'name', stage.value ->> 'name', 'position', stage.position, 'slug', stage.value ->> 'slug')
      )
      from public.factory_definition_revisions revision
      cross join lateral jsonb_array_elements(revision.definition_json::jsonb -> 'stages')
        with ordinality as stage(value, position)
      where revision.workspace_id = v_workspace_id
        and revision.factory_id = any(v_factory_ids)
        and stage.value ->> 'slug' = v_stage_slug
      order by revision.created_at desc, revision.id desc
      limit 1
    ), (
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
$function$;

CREATE OR REPLACE FUNCTION public.get_filtered_pipeline_dashboard_page(target_workspace_id uuid, target_pipeline_id uuid DEFAULT NULL::uuid, target_stage_id uuid DEFAULT NULL::uuid, page_limit integer DEFAULT 25, cursor_seen_ids uuid[] DEFAULT NULL::uuid[], target_factory_id uuid DEFAULT NULL::uuid, search_query text DEFAULT NULL::text, status_filter text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_lanes jsonb := '[]'::jsonb;
  v_factory_ids uuid[];
  v_limit integer := least(greatest(coalesce(page_limit, 25), 1), 25);
  v_seen_ids uuid[] := coalesce(cursor_seen_ids, '{}'::uuid[]);
  v_search text := nullif(lower(btrim(left(search_query, 200))), '');
begin
  if not exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = auth.uid()
      and wm.is_active
      and wm.kind = 'human'
  ) then
    return null;
  end if;

  select coalesce(array_agg(factory.id), '{}'::uuid[])
  into v_factory_ids
  from public.factories factory
  where factory.workspace_id = target_workspace_id
    and (target_factory_id is null or factory.id = target_factory_id)
    and internal.can_access_factory(factory.workspace_id, factory.id);

  if (target_pipeline_id is null) <> (target_stage_id is null) then
    raise exception 'pipeline and stage filters must be provided together';
  end if;

  -- The definition each factory runs now. New sessions follow its stages.
  with active_definitions as materialized (
    select
      revision.factory_id,
      (revision.definition_json::jsonb ->> 'pipelineId')::uuid as pipeline_id,
      revision.definition_json::jsonb -> 'stages' as stages
    from unnest(v_factory_ids) as visible(factory_id)
    cross join lateral (
      select activation.revision_id
      from public.factory_definition_activations activation
      where activation.workspace_id = target_workspace_id
        and activation.factory_id = visible.factory_id
      order by activation.activation_number desc
      limit 1
    ) latest
    join public.factory_definition_revisions revision
      on revision.workspace_id = target_workspace_id
     and revision.id = latest.revision_id
  ),
  active_stages as materialized (
    select
      definition.pipeline_id,
      (stage.value ->> 'id')::uuid as stage_id,
      stage.value ->> 'name' as name,
      stage.value ->> 'slug' as slug,
      stage.value ->> 'description' as description,
      stage.position::integer as position
    from active_definitions definition
    cross join lateral jsonb_array_elements(definition.stages) with ordinality as stage(value, position)
  ),
  -- Unarchived sessions still in a stage that the running definition no longer
  -- has: the newest definition among them names it.
  retired_stages as materialized (
    select
      newest.pipeline_id,
      newest.stage_id,
      stage.value ->> 'name' as name,
      stage.value ->> 'slug' as slug,
      stage.value ->> 'description' as description,
      stage.position::integer as position
    from (
      select distinct on (occupied.pipeline_id, occupied.stage_id)
        occupied.pipeline_id,
        occupied.stage_id,
        revision.definition_json
      from (
        select distinct
          s.pipeline_id,
          s.current_stage_id as stage_id,
          s.factory_definition_revision_id as revision_id
        from public.sessions s
        where s.workspace_id = target_workspace_id
          and s.factory_id = any(v_factory_ids)
          and s.archived_at is null
          and s.execute_pinned_definition
          and not exists (
            select 1
            from active_stages active
            where active.pipeline_id = s.pipeline_id
              and active.stage_id = s.current_stage_id
          )
      ) occupied
      join public.factory_definition_revisions revision
        on revision.workspace_id = target_workspace_id
       and revision.id = occupied.revision_id
      order by occupied.pipeline_id, occupied.stage_id, revision.created_at desc, revision.id desc
    ) newest
    cross join lateral jsonb_array_elements(newest.definition_json::jsonb -> 'stages')
      with ordinality as stage(value, position)
    where (stage.value ->> 'id')::uuid = newest.stage_id
  ),
  -- Every stage has a pipeline_stages row, but one added by a publish has only
  -- an archived row with a made-up name and slug, so a definition's stage wins.
  lane_definitions as materialized (
    select
      p.id as pipeline_id,
      p.is_default as pipeline_is_default,
      p.name as pipeline_name,
      f.name as factory_name,
      coalesce(active.description, retired.description, ps.description) as description,
      ps.id as stage_id,
      coalesce(active.name, retired.name, ps.name) as stage_name,
      coalesce(active.position, retired.position, ps.position) as position,
      coalesce(active.slug, retired.slug, ps.slug) as slug,
      -- New sessions do not reach an archived lane.
      case
        when exists (select 1 from active_stages running where running.pipeline_id = p.id)
          then active.stage_id is null
        else ps.archived_at is not null
      end as archived
    from public.pipelines p
    join public.factories f
      on f.workspace_id = p.workspace_id and f.id = p.factory_id
    join public.pipeline_stages ps
      on ps.pipeline_id = p.id
     and ps.workspace_id = target_workspace_id
    left join active_stages active
      on active.pipeline_id = p.id and active.stage_id = ps.id
    left join retired_stages retired
      on retired.pipeline_id = p.id and retired.stage_id = ps.id
    where p.workspace_id = target_workspace_id
      and p.factory_id = any(v_factory_ids)
      and (
        -- The factory's own pipeline always renders every stage, empty lanes
        -- included: the default one, the one its running definition names, or
        -- before a first publish the oldest one with stages.
        p.is_default
        or p.id in (select definition.pipeline_id from active_definitions definition)
        or (
          not f.is_default
          and not exists (
            select 1 from active_definitions definition where definition.factory_id = p.factory_id
          )
          and p.id = (
            select candidate.id
            from public.pipelines candidate
            where candidate.workspace_id = p.workspace_id
              and candidate.factory_id = p.factory_id
              and exists (
                select 1
                from public.pipeline_stages live
                where live.pipeline_id = candidate.id and live.archived_at is null
              )
            order by candidate.created_at, candidate.id
            limit 1
          )
        )
        -- Any other pipeline renders while it still has an unarchived session.
        -- The pipeline_id is part of lane identity; matching stage slugs on
        -- different pipelines never merge.
        or exists (
          select 1
          from public.sessions s
          where s.workspace_id = target_workspace_id
            and s.pipeline_id = p.id
            and s.archived_at is null
        )
      )
      and (
        target_pipeline_id is null
        or (p.id = target_pipeline_id and ps.id = target_stage_id)
      )
  ),
  snapshot_sessions as materialized (
    select
      s.created_at,
      s.current_stage_id,
      s.factory_id,
      s.id,
      s.linear_issue_id,
      s.linear_issue_url,
      s.number,
      s.phase_status,
      s.pipeline_id,
      s.rejection_count,
      s.title,
      s.updated_at,
      s.workspace_id,
      case when s.phase_status = 'awaiting_review' then 0 else 1 end as attention_rank
    from public.sessions s
    join lane_definitions ld
      on ld.pipeline_id = s.pipeline_id
     and ld.stage_id = s.current_stage_id
    where s.workspace_id = target_workspace_id
      and s.factory_id = any(v_factory_ids)
      and s.archived_at is null
  ),
  matching_sessions as materialized (
    select ss.*
    from snapshot_sessions ss
    left join lateral (
      select ar.status
      from public.agent_runs ar
      where status_filter is not null
        and ar.workspace_id = target_workspace_id
        and ar.session_id = ss.id
      order by ar.created_at desc, ar.id desc
      limit 1
    ) latest on true
    where (
      status_filter is null
      or status_filter = 'failed'
      or ss.phase_status::text = status_filter
      or (status_filter = 'in_progress' and ss.phase_status = 'rejected')
    )
    and (
      status_filter is null
      or case
        when latest.status = 'error' then 'failed'
        when ss.phase_status = 'rejected'
          and latest.status in ('queued', 'started', 'running')
          then 'in_progress'
        else ss.phase_status::text
      end = status_filter
    )
    and (
      v_search is null
      or strpos(lower(ss.title), v_search) > 0
      or strpos('#' || ss.number::text, v_search) > 0
      or strpos(lower(ss.linear_issue_id), v_search) > 0
      or exists (
        select 1
        from public.session_pull_requests spr
        left join public.github_repositories repository
          on repository.id = spr.github_repository_id
         and repository.workspace_id = target_workspace_id
         and repository.factory_id = ss.factory_id
        where spr.workspace_id = target_workspace_id
          and spr.session_id = ss.id
          and spr.pull_request_url is not null
          and (spr.github_repository_id is null or repository.id is not null)
          and strpos('pr #' || spr.pull_request_number::text, v_search) > 0
      )
    )
  ),
  active_counts as (
    select pipeline_id, current_stage_id as stage_id, count(*)::integer as active_count
    from snapshot_sessions
    group by pipeline_id, current_stage_id
  ),
  lane_counts as (
    select pipeline_id, current_stage_id as stage_id, count(*)::integer as total_count
    from matching_sessions
    group by pipeline_id, current_stage_id
  ),
  remaining_sessions as (
    select
      ss.*,
      count(*) over (
        partition by ss.pipeline_id, ss.current_stage_id
      )::integer as remaining_count,
      row_number() over (
        partition by ss.pipeline_id, ss.current_stage_id
        order by ss.attention_rank asc, ss.updated_at desc, ss.id desc
      )::integer as page_row
    from matching_sessions ss
    where not (ss.id = any(v_seen_ids))
  ),
  page_sessions as (
    select *
    from remaining_sessions
    where page_row <= v_limit
  ),
  card_rows as (
    select
      ps.*,
      lr.latest_run_id,
      lr.latest_run_status,
      coalesce(prs.pull_requests, '[]'::jsonb) as pull_requests
    from page_sessions ps
    left join lateral (
      select jsonb_agg(
        jsonb_build_object(
          'id', spr.id,
          'pullRequestNumber', spr.pull_request_number,
          'pullRequestUrl', spr.pull_request_url
        )
        order by spr.created_at desc, spr.id desc
      ) as pull_requests
      from public.session_pull_requests spr
      where spr.workspace_id = target_workspace_id
        and spr.session_id = ps.id
        and spr.pull_request_url is not null
        and (spr.github_repository_id is null or exists (
          select 1
          from public.github_repositories repository
          where repository.id = spr.github_repository_id
            and repository.workspace_id = target_workspace_id
            and repository.factory_id = ps.factory_id
        ))
    ) prs on true
    left join lateral (
      select
        ar.id as latest_run_id,
        ar.status as latest_run_status
      from public.agent_runs ar
      where ar.workspace_id = target_workspace_id
        and ar.session_id = ps.id
      order by ar.created_at desc, ar.id desc
      limit 1
    ) lr on true
  ),
  lane_pages as (
    select
      ld.*,
      coalesce(ac.active_count, 0) as active_count,
      coalesce(lc.total_count, 0) as total_count,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'createdAt', cr.created_at,
            'currentStageId', cr.current_stage_id,
            'id', cr.id,
            'latestRunId', cr.latest_run_id,
            'latestRunStatus', cr.latest_run_status,
            'linearIssueId', cr.linear_issue_id,
            'linearIssueUrl', cr.linear_issue_url,
            'number', cr.number,
            'phaseStatus', cr.phase_status,
            'pipelineId', cr.pipeline_id,
            'pullRequests', cr.pull_requests,
            'rejectionCount', cr.rejection_count,
            'title', cr.title,
            'updatedAt', cr.updated_at,
            'workspaceId', cr.workspace_id
          )
          order by cr.attention_rank asc, cr.updated_at desc, cr.id desc
        ) filter (where cr.id is not null),
        '[]'::jsonb
      ) as cards,
      case
        when coalesce(max(cr.remaining_count), 0) > v_limit then
          jsonb_build_object(
            'pipelineId', ld.pipeline_id,
            'stageId', ld.stage_id
          )
        else null
      end as next_cursor
    from lane_definitions ld
    left join active_counts ac
      on ac.pipeline_id = ld.pipeline_id
     and ac.stage_id = ld.stage_id
    left join lane_counts lc
      on lc.pipeline_id = ld.pipeline_id
     and lc.stage_id = ld.stage_id
    left join card_rows cr
      on cr.pipeline_id = ld.pipeline_id
     and cr.current_stage_id = ld.stage_id
    group by
      ld.pipeline_id,
      ld.pipeline_is_default,
      ld.pipeline_name,
      ld.factory_name,
      ld.description,
      ld.stage_id,
      ld.stage_name,
      ld.position,
      ld.slug,
      ld.archived,
      ac.active_count,
      lc.total_count
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'activeCount', lp.active_count,
        'archived', lp.archived,
        'cards', lp.cards,
        'cursor', lp.next_cursor,
        'description', lp.description,
        'factoryName', lp.factory_name,
        'id', lp.stage_id,
        'name', lp.stage_name,
        'pipeline', jsonb_build_object(
          'id', lp.pipeline_id,
          'isDefault', lp.pipeline_is_default,
          'name', lp.pipeline_name
        ),
        'position', lp.position,
        'slug', lp.slug,
        'totalCount', lp.total_count
      )
      order by
        lp.pipeline_is_default desc,
        lp.pipeline_name asc,
        lp.pipeline_id asc,
        lp.position asc,
        lp.archived asc,
        lp.stage_id asc
    ),
    '[]'::jsonb
  )
  into v_lanes
  from lane_pages lp;

  return jsonb_build_object('lanes', v_lanes);
end;
$function$;

-- factory_id alone identifies the workspace: (workspace_id, factory_id) is a
-- foreign key to factories, and factories.id is its primary key.
alter policy factory_definition_revisions_select_membership on public.factory_definition_revisions using (
  factory_id = any ((select internal.current_user_factory_ids())::uuid[])
);
