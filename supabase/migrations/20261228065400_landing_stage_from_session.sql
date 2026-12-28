-- Migration: landing_stage_from_session
--
-- Final approval decided who merges the pull request, and whether to archive
-- the session, from whether the session's factory has a Linear landing stage.
-- A session can leave that stage out, or run a pipeline or an older definition
-- without it. Approving such a session queued no merge and archived it, so
-- nobody merged its pull request and Linear changes no longer reached it. Both
-- decisions now ask whether this session includes the landing stage.
--
-- Sessions approved earlier are left alone: merging old pull requests now would
-- surprise their owners.
set lock_timeout = '5s';

-- Whether this session includes the landing stage of its factory's Linear
-- stage routing. It matches the recorded stage ID, the stage's admitted label
-- or its live label. A label that names no stage in the factory, such as a
-- stage renamed since, cannot prove that the stage is missing and counts as
-- included, so Wallie never merges a pull request the factory lands itself.
create function internal.session_has_landing_stage(s public.sessions) returns boolean
  language plpgsql stable security definer
  set search_path to ''
as $$
declare
  routing public.factory_linear_stage_routing;
begin
  select * into routing from public.factory_linear_stage_routing stored
  where (stored.workspace_id, stored.factory_id) = (s.workspace_id, s.factory_id);
  if routing.land_stage_slug is null then return false; end if;
  if exists (
    select 1 from internal.session_execution_stages(s) stage
    join public.session_selected_stages selection
      on (selection.stage_id, selection.session_id, selection.workspace_id) = (stage.id, s.id, s.workspace_id)
    where stage.id = routing.land_stage_id or stage.slug = routing.land_stage_slug
      or exists (select 1 from public.pipeline_stages live
        where (live.id, live.slug) = (stage.id, routing.land_stage_slug))
  ) then return true; end if;
  return routing.land_stage_id is null and not exists (
    select 1 from public.pipeline_stages known
    join public.pipelines pipeline on (pipeline.id, pipeline.workspace_id) = (known.pipeline_id, known.workspace_id)
    where (pipeline.workspace_id, pipeline.factory_id) = (s.workspace_id, s.factory_id)
      and known.slug = routing.land_stage_slug);
end;
$$;

revoke all on function internal.session_has_landing_stage(public.sessions) from public;
grant execute on function internal.session_has_landing_stage(public.sessions) to service_role;

-- Whether a session's final approval merges its PR, apart from the PR itself:
-- a production session whose delivery policy is not analysis, whose pipeline
-- has not opted out, and which does not include its factory's landing stage.
create or replace function internal.session_merges_on_approval(s public.sessions) returns boolean
  language plpgsql stable security definer
  set search_path to ''
as $$
declare
  policy_revision_id uuid;
  delivery_mode text;
begin
  if s.id is null or s.execution_purpose <> 'production' then return false; end if;
  -- An explicit analysis policy has no PR to merge. No policy, or a code
  -- policy, merges: the canonical PR is what makes this code delivery.
  if s.execute_pinned_definition then
    policy_revision_id := s.pinned_delivery_policy_revision_id;
  else
    select p.current_revision_id into policy_revision_id from public.delivery_policies p
    where (p.pipeline_id, p.workspace_id) = (s.pipeline_id, s.workspace_id);
  end if;
  if policy_revision_id is not null then
    select r.requirements->>'deliveryMode' into delivery_mode from public.delivery_policy_revisions r
    where (r.id, r.workspace_id, r.pipeline_id) = (policy_revision_id, s.workspace_id, s.pipeline_id);
    if delivery_mode is distinct from 'code' then return false; end if;
  end if;
  if not internal.pipeline_merges_on_approval(s.pipeline_id) then return false; end if;
  -- A session with its factory's Linear landing stage lands through that stage.
  return not internal.session_has_landing_stage(s);
end;
$$;

-- Unchanged except for which linked sessions the final approval archives.
create or replace function internal.approve_session_stage_before_execution_budget(target_session_id uuid, expected_workspace_id uuid, expected_stage_id uuid, expected_artifact_id uuid, expected_version integer, approver_member_id uuid, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_expected_review_revision bigint DEFAULT NULL::bigint) RETURNS TABLE(id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text, phase_status public.pipeline_phase_status, workspace_id uuid, linear_issue_url text, archived_at timestamp with time zone, current_artifact_version integer, rejection_count integer, job_id uuid, run_id uuid, job_created boolean)
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  reviewed_session public.sessions%rowtype;
  reviewed_stage public.pipeline_stages%rowtype;
  reviewer public.workspace_members%rowtype;
  next_stage public.pipeline_stages%rowtype;
  active_job public.agent_jobs%rowtype;
  published_run public.agent_runs%rowtype;
  queued_job_id uuid;
  queued_run_id uuid;
  queued_job_created boolean := false;
  approved_at_now timestamptz := now();
  reviewed_checkpoint uuid;
  agent jsonb;
begin
  -- This lock serializes review, publication, rejection, and canonical enqueue.
  -- NO KEY UPDATE also permits a legacy producer's session FK KEY SHARE lock.
  select s.* into reviewed_session from public.sessions s
  where s.id = target_session_id and s.workspace_id = expected_workspace_id
  for no key update;
  if not found or reviewed_session.archived_at is not null
     or reviewed_session.phase_status <> 'awaiting_review'
     or reviewed_session.current_stage_id is distinct from expected_stage_id
     or reviewed_session.current_artifact_version is distinct from expected_version then
    return;
  end if;

  if reviewed_session.current_artifact_id is null then
    raise exception 'Review artifact identity is unavailable. Run this stage again before reviewing.' using errcode = '55000';
  end if;
  if reviewed_session.current_artifact_id is distinct from expected_artifact_id then return; end if;

  select stage.* into reviewed_stage from internal.session_execution_stages(reviewed_session) stage
  where stage.id = expected_stage_id;
  if not found or not exists (
    select 1 from public.session_selected_stages selection
    where selection.session_id = reviewed_session.id
      and selection.workspace_id = reviewed_session.workspace_id
      and selection.stage_id = reviewed_stage.id
  ) then return; end if;
  -- Stage/version values can recur after an external reroute. The immutable
  -- artifact identity binds the decision to the markdown the reviewer saw.
  -- Slugs are editable labels; stored artifact slugs remain publication history.
  if not exists (
    select 1 from public.session_artifacts artifact
    where artifact.id = expected_artifact_id
      and artifact.session_id = reviewed_session.id
      and artifact.workspace_id = reviewed_session.workspace_id
      and artifact.stage_id = reviewed_stage.id
      and artifact.version = expected_version
  ) then return; end if;

  select member.* into reviewer from public.workspace_members member
  where member.id = approver_member_id and member.workspace_id = expected_workspace_id
    and member.is_active and member.kind = 'human';
  if not found then return; end if;
  if coalesce(reviewed_stage.anyone_can_approve, false) then
    null;
  elsif coalesce(array_length(reviewed_stage.approver_member_ids, 1), 0) > 0 then
    if not (reviewer.id = any(reviewed_stage.approver_member_ids)) then return; end if;
  elsif reviewer.role not in ('owner', 'admin') then
    return;
  end if;

  -- Every review writer takes the same session lock. Never obtain a fresh
  -- token here on behalf of a stale client; the caller must inspect the review.
  if p_expected_review_revision is null or p_expected_review_revision < 0
     or reviewed_session.artifact_review_revision is distinct from p_expected_review_revision then
    raise exception 'Review changed. Refresh the review before approving.' using errcode='PT412';
  end if;
  -- Include original requests carried across revisions, and legacy requests
  -- on earlier stages. Producing output never changes their human disposition.
  if exists (select 1 from public.artifact_review_threads thread
    where thread.session_id=reviewed_session.id and thread.workspace_id=expected_workspace_id
      and thread.kind='blocking' and thread.status='open') then
    raise exception 'Resolve or supersede open blocking requests before approving.' using errcode='PT409';
  end if;

  reviewed_checkpoint:=internal.assert_reviewed_git_checkpoint(reviewed_session.id,expected_workspace_id,expected_artifact_id);

  -- A publishing worker may still own the session's active queue key during
  -- PR delivery. Only its exact successful attempt is safe to complete here;
  -- queued/unpublished work is a competing intent, never silently canceled.
  select job.* into active_job from public.agent_jobs job
  where job.session_id = reviewed_session.id and job.workspace_id = expected_workspace_id
    and job.status in ('queued', 'started', 'running')
  for update;
  if found then
    select run.* into published_run from public.agent_runs run
    where run.agent_job_id = active_job.id
      and run.attempt_count = active_job.attempt_count
      and run.session_id = reviewed_session.id and run.workspace_id = expected_workspace_id
      and run.stage_id = reviewed_stage.id and run.status = 'success'
    for update;
    if not found or active_job.stage_id is distinct from reviewed_stage.id
       or not public.complete_session_job_attempt(active_job.id, active_job.attempt_count, published_run.id) then
      raise exception 'Session has active work that has not published the reviewed artifact.' using errcode = '55000';
    end if;
  end if;

  -- The session lock above also serializes this existence check with approval
  -- and Linear invalidation. Retain the first valid fact for the stable stage,
  -- including its original label, without discarding legacy decision history.
  insert into public.session_phase_completions (
    session_id, workspace_id, stage_id, stage_slug, completed_at, completed_by_member_id
  )
  select reviewed_session.id, expected_workspace_id, reviewed_stage.id, reviewed_stage.slug,
    approved_at_now, reviewer.id
  where not exists (
    select 1 from public.session_phase_completions completion
    where completion.session_id = reviewed_session.id and completion.stage_id = reviewed_stage.id
  );

  select stage.* into next_stage from internal.session_execution_stages(reviewed_session) stage
  join public.session_selected_stages selection
    on selection.stage_id = stage.id and selection.session_id = reviewed_session.id
      and selection.workspace_id = expected_workspace_id
  where stage.position > reviewed_stage.position
  order by stage.position asc limit 1;

  if next_stage.id is null then
    -- Final delivery approval validates the current artifact and, when the
    -- policy requires artifact approval for delivery, independently verified
    -- current PR readiness. The session lock above already serializes this
    -- gate with every refresh enqueue/finish and review writer, so a racing
    -- new head/base, policy or review revision cannot slip a stale Ready.
    perform internal.assert_delivery_readiness_gate(reviewed_session.id, expected_workspace_id);
    update public.sessions s set phase_status = 'approved',
      -- Linear Done closes a linked session that has no landing stage, so the
      -- session stays open for it. Done cannot close a session whose landing
      -- stage is known by ID or from a pinned definition but missing: that
      -- transition reports a missing stage. Archive such a session here.
      archived_at = case when s.linear_issue_id is null or exists (
        select 1 from public.factory_linear_stage_routing routing
        where (routing.workspace_id, routing.factory_id) = (expected_workspace_id, reviewed_session.factory_id)
          and routing.land_stage_slug is not null
          and (reviewed_session.execute_pinned_definition or routing.land_stage_id is not null
            or internal.session_has_landing_stage(reviewed_session))
      ) then approved_at_now else s.archived_at end
    where s.id = reviewed_session.id;
  else
    update public.sessions s set current_stage_id = next_stage.id, current_artifact_id = null, phase_status = 'in_progress',
      current_artifact_version = coalesce((
        select max(artifact.version) from public.session_artifacts artifact
        where artifact.session_id = reviewed_session.id and artifact.stage_id = next_stage.id
      ), 0), rejection_count = 0
    where s.id = reviewed_session.id;

    if reviewed_session.execute_pinned_definition then
      agent := internal.factory_definition_stage_agent(
        internal.pinned_session_execution_definition(reviewed_session, next_stage.id), next_stage.id);
      p_agent_model_provider := agent->>'provider';
      p_agent_model_name := agent->>'model';
    end if;

    select queued.job_id, queued.run_id, queued.created
    into queued_job_id, queued_run_id, queued_job_created
    from public.enqueue_session_job_with_run(
      reviewed_session.id, expected_workspace_id, next_stage.id, reviewer.id, 'assignment',
      p_agent_model_provider, p_agent_model_name, p_run_type
    ) queued;
    if reviewed_checkpoint is not null then
      perform internal.prepare_session_job_git_input(queued_job_id,reviewed_checkpoint);
    end if;
    if queued_run_id is null then
      -- A concurrent legacy producer can win the queue-key INSERT without a
      -- run. The canonical helper holds its job lock; only queued work can be
      -- given a placeholder safely, before any worker claim/bootstrap.
      select job.* into active_job from public.agent_jobs job
      where job.id = queued_job_id and job.session_id = reviewed_session.id
        and job.workspace_id = expected_workspace_id for update;
      if not found or active_job.status <> 'queued' then
        raise exception 'Next stage job has no queued execution.' using errcode = '55000';
      end if;
      insert into public.agent_runs(
        workspace_id, session_id, agent_job_id, triggered_by_member_id,
        stage_id, stage_slug, stage_name, run_type, model_provider, model_name, status
      ) values (
        expected_workspace_id, reviewed_session.id, queued_job_id, reviewer.id,
        next_stage.id, next_stage.slug, next_stage.name, p_run_type,
        btrim(p_agent_model_provider), btrim(p_agent_model_name), 'queued'
      ) returning agent_runs.id into queued_run_id;
    end if;
  end if;

  return query select s.id, s.pipeline_id, s.current_stage_id, stage.slug, s.phase_status,
    s.workspace_id, s.linear_issue_url, s.archived_at, s.current_artifact_version, s.rejection_count,
    queued_job_id, queued_run_id, queued_job_created
  from public.sessions s join lateral internal.session_execution_stages(s) stage on stage.id = s.current_stage_id
  where s.id = reviewed_session.id;
end;
$$;
