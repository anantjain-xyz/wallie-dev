-- Migration: keep_session_repository
--
-- A session outside a pinned factory definition could have no repository of its
-- own, and readers then took one from its latest pull request, the primary
-- repository profile or the onboarding selection, whatever those named at the
-- time. A session started without a repository so began to write to one linked
-- later. Readers now use only the repository the session records.
--
-- First record it for the sessions that did work in a repository found that
-- way: the one their Git lineage started in, else the one the old order gives.
-- A session with neither lineage, a pull request nor a code run was started
-- without a repository and stays without one. A lineage whose repository row is
-- gone stays without one too, because no other repository can continue it.

set lock_timeout = '5s';

create temporary table recorded_session_repositories on commit drop as
select session.id as session_id, repository.id as repository_id
from public.sessions session
left join public.session_git_roots root on root.session_id = session.id
cross join lateral (
  select candidate.id
  from (
    select root.repository_id as id, 0 as priority
    union all
    select latest.github_repository_id, 1
    from (
      select pull_request.github_repository_id
      from public.session_pull_requests pull_request
      where pull_request.session_id = session.id and pull_request.workspace_id = session.workspace_id
        and pull_request.github_repository_id is not null
      order by pull_request.created_at desc
      limit 1
    ) latest
    where root.session_id is null
    union all
    select fallback.id, fallback.priority
    from (
      select profile.github_repository_id as id, 2 as priority
      from public.workspace_repository_profiles profile
      where profile.workspace_id = session.workspace_id and profile.is_primary
      union all
      select onboarding.selected_github_repository_id, 3
      from public.workspace_onboarding onboarding
      where onboarding.workspace_id = session.workspace_id
    ) fallback
    where root.session_id is null and exists (
      select 1 from public.agent_runs run
      where run.session_id = session.id and run.run_type = 'code'
    )
  ) candidate
  join public.github_repositories available
    on (available.id, available.workspace_id, available.factory_id) =
      (candidate.id, session.workspace_id, session.factory_id)
  order by candidate.priority
  limit 1
) repository
where session.github_repository_id is null
  and not session.execute_pinned_definition
  and session.execution_purpose = 'production';

-- Session lists are ordered by updated_at, so recording the repository must not
-- count as an update.
alter table public.sessions disable trigger sessions_touch_updated_at;

update public.sessions session
set github_repository_id = recorded.repository_id
from recorded_session_repositories recorded
where session.id = recorded.session_id and session.github_repository_id is null;

alter table public.sessions enable trigger sessions_touch_updated_at;

CREATE OR REPLACE FUNCTION internal.get_session_detail_page(target_workspace_slug text, target_session_number integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_workspace_id uuid;
  v_has_any_workspace boolean;
  v_session public.sessions%rowtype;
  v_current_stage public.pipeline_stages%rowtype;
  v_creator_display_name text;
  v_stages jsonb := '[]'::jsonb;
  v_phase_completions jsonb := '[]'::jsonb;
  v_artifacts jsonb := '[]'::jsonb;
  v_pull_requests jsonb := '[]'::jsonb;
  v_effective_repository_id uuid;
  v_repository jsonb := null;
begin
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
    select exists (
      select 1
      from public.workspace_members wm
      where wm.user_id = auth.uid()
        and wm.is_active
        and wm.kind = 'human'
    )
    into v_has_any_workspace;

    return jsonb_build_object(
      'access', jsonb_build_object(
        'hasAnyWorkspace', v_has_any_workspace
      )
    );
  end if;

  select *
  into v_session
  from public.sessions s
  where s.workspace_id = v_workspace_id
    and s.number = target_session_number;

  if not found then
    return null;
  end if;

  if not internal.can_access_factory(v_session.workspace_id, v_session.factory_id) then
    return null;
  end if;

  select *
  into v_current_stage
  from internal.session_execution_stages(v_session) ps
  where ps.id = v_session.current_stage_id;

  select coalesce(
    nullif(btrim(wm.full_name), ''),
    nullif(btrim(wm.username), ''),
    nullif(btrim(wm.email), ''),
    'Unknown member'
  )
  into v_creator_display_name
  from public.workspace_members wm
  where wm.id = v_session.creator_member_id
    and wm.workspace_id = v_workspace_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'description', ps.description,
        'id', ps.id,
        'name', ps.name,
        'position', ps.position,
        'slug', ps.slug
      )
      order by ps.position asc
    ),
    '[]'::jsonb
  )
  into v_stages
  from internal.session_execution_stages(v_session) ps
  join public.session_selected_stages selection
    on selection.stage_id = ps.id
   and selection.session_id = v_session.id
   and selection.workspace_id = v_workspace_id
  where ps.pipeline_id = v_session.pipeline_id
    and ps.workspace_id = v_workspace_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'completedAt', spc.completed_at,
        'id', spc.id,
        'stageId', spc.stage_id,
        'stageSlug', spc.stage_slug
      )
      order by spc.completed_at asc
    ),
    '[]'::jsonb
  )
  into v_phase_completions
  from public.session_phase_completions spc
  where spc.session_id = v_session.id
    and spc.workspace_id = v_workspace_id;

  if v_current_stage.id is not null and v_session.current_artifact_version > 0 then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', sa.id,
          'createdAt', sa.created_at,
          'payload', sa.artifact_json,
          'stageSlug', v_current_stage.slug,
          'version', sa.version
        )
        order by sa.version desc
      ),
      '[]'::jsonb
    )
    into v_artifacts
    from public.session_artifacts sa
    where sa.session_id = v_session.id
      and sa.workspace_id = v_workspace_id
      and sa.stage_id = v_current_stage.id
      and sa.version = v_session.current_artifact_version
      and sa.id = v_session.current_artifact_id;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', spr.id,
        'pullRequestNumber', spr.pull_request_number,
        'pullRequestUrl', spr.pull_request_url
      )
      order by spr.created_at desc
    ),
    '[]'::jsonb
  )
  into v_pull_requests
  from public.session_pull_requests spr
  where spr.workspace_id = v_workspace_id
    and spr.session_id = v_session.id;

  -- Only the repository the session records. A session without one stays without
  -- one, whatever repository its workspace links or selects later.
  v_effective_repository_id := internal.session_writable_repository_id(v_session);
  select jsonb_build_object(
    'defaultBranch', repository.default_branch,
    'defaultProgrammingLanguage', repository.default_programming_language,
    'fullName', repository.full_name,
    'htmlUrl', repository.html_url,
    'id', repository.id,
    'isArchived', repository.is_archived,
    'isPrivate', repository.private
  )
  into v_repository
  from public.github_repositories repository
  where repository.id = v_effective_repository_id
    and repository.workspace_id = v_workspace_id
    and repository.factory_id = v_session.factory_id;

  return jsonb_build_object(
    'activity', jsonb_build_object(
      'repository', v_repository,
      'sessionGithubRepositoryId', v_effective_repository_id,
      'sessionId', v_session.id,
      'workspaceId', v_workspace_id
    ),
    'creatorDisplayName', v_creator_display_name,
    'session', jsonb_build_object(
      'archivedAt', v_session.archived_at,
      'artifacts', v_artifacts,
      'createdAt', v_session.created_at,
      'currentArtifactId', v_session.current_artifact_id,
      'currentArtifactVersion', v_session.current_artifact_version,
      'currentStageId', v_session.current_stage_id,
      'currentStageSlug', coalesce(v_current_stage.slug, 'unknown'),
      'id', v_session.id,
      'linearIssueId', v_session.linear_issue_id,
      'linearIssueUrl', v_session.linear_issue_url,
      'number', v_session.number,
      'phaseCompletions', v_phase_completions,
      'phaseStatus', v_session.phase_status,
      'pipeline', jsonb_build_object('stages', v_stages),
      'promptMd', v_session.prompt_md,
      'pullRequests', v_pull_requests,
      'title', v_session.title,
      'updatedAt', v_session.updated_at
    ),
    'workspaceSlug', target_workspace_slug
  );
end;
$$;
