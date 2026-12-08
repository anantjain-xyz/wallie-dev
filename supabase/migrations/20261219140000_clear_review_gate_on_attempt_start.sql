-- Clear the pending-review gate when a new attempt starts.
--
-- A code-producing run leaves its session `in_progress` behind a
-- `session_pr_sync` pending-review gate until its pull request is
-- synchronized. Nothing is active during that wait, so a manual retry can be
-- queued and started. The start left the earlier run's gate in place, and the
-- later promotion moved the session to `awaiting_review` while the retry was
-- still running: approval was refused, the retry could not save its artifact
-- and stayed `running` until the stall detector failed it, and a rejection
-- closed the retry's job as `success` with a canceled run.
--
-- A start always belongs to a newer job than the one that set the gate, so
-- the gate it clears is for an artifact that is being replaced. Clearing it
-- also closes an open review-ready hold as `canceled` through
-- `track_session_review_hold`. Publication of the new attempt sets its own
-- gate again.
--
-- Copied exactly from 20261115223843_use_pinned_factory_stage_transitions.sql;
-- the only change is the `clear_session_pending_review` call after the phase
-- update.
CREATE OR REPLACE FUNCTION internal.start_session_job_attempt_before_release(p_job_id uuid, p_attempt_count integer, p_expected_stage_id uuid, p_expected_artifact_version integer, p_model_provider text, p_model_name text, p_run_type text, p_branch_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
declare
  s public.sessions%rowtype;
  j public.agent_jobs%rowtype;
  stage public.pipeline_stages%rowtype;
  historical_stage_id uuid;
  execution_id uuid;
begin
  if nullif(btrim(p_model_provider), '') is null or nullif(btrim(p_model_name), '') is null then
    raise exception 'Agent provider and model must not be blank' using errcode = '23514';
  end if;
  if p_run_type is null or p_run_type not in ('project', 'code') then
    raise exception 'Run type must be project or code' using errcode = '22023';
  end if;
  select owner.* into s from public.sessions owner
  join public.agent_jobs candidate on candidate.session_id = owner.id
  where candidate.id = p_job_id for no key update of owner;
  if not found then return null; end if;
  select * into j from public.agent_jobs where id = p_job_id for update;
  if not found or p_attempt_count is null or p_attempt_count <= 0
     or j.attempt_count <> p_attempt_count or j.status not in ('started', 'running')
     or j.session_id <> s.id or j.workspace_id <> s.workspace_id or s.archived_at is not null
     or s.current_stage_id is distinct from p_expected_stage_id
     or p_expected_artifact_version is null or s.current_artifact_version <> p_expected_artifact_version
     or s.phase_status not in ('in_progress', 'rejected', 'awaiting_review')
     or (j.stage_id is not null and j.stage_id <> s.current_stage_id) then return null; end if;
  select effective.* into stage from internal.session_execution_stages(s) effective
  where effective.id = s.current_stage_id;
  if not found then return null; end if;

  perform 1 from public.agent_runs where agent_job_id = j.id order by id for update;
  select stage_id into historical_stage_id from public.agent_runs
  where agent_job_id = j.id order by created_at desc, id desc limit 1;
  if historical_stage_id is not null and historical_stage_id <> stage.id then return null; end if;
  if exists (
    select 1 from public.agent_runs r where r.agent_job_id = j.id
      and (r.attempt_count = p_attempt_count
        or (r.status in ('queued', 'started', 'running')
            and (r.session_id <> s.id or r.workspace_id <> s.workspace_id
              or (r.stage_id is not null and r.stage_id <> stage.id)
              or (r.attempt_count is null and r.status <> 'queued')
              or r.attempt_count > p_attempt_count)))
  ) then return null; end if;
  -- Retrying a previously published job is not a new review request. Explicit
  -- reruns use a new job ID; a fresh job may legitimately start awaiting_review.
  if s.phase_status = 'awaiting_review' and exists (
    select 1 from public.agent_runs where agent_job_id = j.id and status = 'success'
  ) then return null; end if;
  if (select count(*) from public.agent_runs where agent_job_id = j.id
      and attempt_count is null and status = 'queued') > 1 then return null; end if;

  -- Older bound attempts have lost authority because the queue claimed a newer
  -- attempt. Never reuse their run ID or sandbox identity for the replacement.
  update public.agent_runs set status = 'error', finished_at = coalesce(finished_at, now())
  where agent_job_id = j.id and attempt_count < p_attempt_count
    and status in ('queued', 'started', 'running');
  select id into execution_id from public.agent_runs
  where agent_job_id = j.id and attempt_count is null and status = 'queued';
  update public.agent_jobs set stage_id = stage.id, stage_slug = stage.slug, stage_name = stage.name
  where id = j.id;
  if execution_id is null then
    insert into public.agent_runs(
      workspace_id, session_id, agent_job_id, triggered_by_member_id, attempt_count,
      stage_id, stage_slug, stage_name, model_provider, model_name, run_type,
      branch_name, status, started_at, last_activity_at
    ) values (
      s.workspace_id, s.id, j.id, j.requested_by_member_id, p_attempt_count,
      stage.id, stage.slug, stage.name, btrim(p_model_provider), btrim(p_model_name), p_run_type,
      p_branch_name, 'running', now(), now()
    ) returning id into execution_id;
  else
    update public.agent_runs set attempt_count = p_attempt_count,
      stage_id = stage.id, stage_slug = stage.slug, stage_name = stage.name,
      model_provider = btrim(p_model_provider), model_name = btrim(p_model_name), run_type = p_run_type,
      branch_name = p_branch_name, status = 'running', started_at = now(), last_activity_at = now()
    where id = execution_id;
  end if;
  update public.sessions set phase_status = 'in_progress' where id = s.id;
  -- A gate left by an earlier run would let PR synchronization open that
  -- run's review while this attempt is still generating its replacement.
  perform internal.clear_session_pending_review(s.id);
  return execution_id;
end;
$function$;
