set lock_timeout = '5s';

-- Retry Run binds only feedback of the current review cycle. A Linear Rework
-- restarts sessions.rejection_count but keeps the immutable batches of earlier
-- cycles, so matching the count alone could find several batches, which refuses
-- every retry, or one that no longer applies.
create or replace function internal.bind_manual_retry_feedback(p_job_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare job public.agent_jobs; owner public.sessions; candidates uuid[];
begin
  -- Called only after the owned start has locked session, job and executions.
  if exists(select 1 from public.artifact_feedback_batch_jobs where job_id=p_job_id) then return; end if;
  select * into strict job from public.agent_jobs where id=p_job_id;
  if job.trigger_type<>'manual_retry' then return; end if;
  select * into strict owner from public.sessions where id=job.session_id and workspace_id=job.workspace_id;
  select array_agg(b.id) into candidates from public.artifact_feedback_batches b
    where b.workspace_id=job.workspace_id and b.session_id=job.session_id and b.stage_id=job.stage_id
      and b.rejection_count=owner.rejection_count and b.artifact_version<=owner.current_artifact_version
      -- Every rejection records this row and a Linear reroute deletes it, so it
      -- marks the current review cycle. rejection_count restarts with a cycle.
      and exists (select 1 from public.session_artifact_feedback feedback
        where feedback.session_id=b.session_id and feedback.stage_id=b.stage_id
          and feedback.target_version=b.artifact_version)
      and not exists (select 1 from public.session_review_repairs repair
        where repair.session_id=b.session_id and repair.workspace_id=b.workspace_id
          and repair.stage_id=b.stage_id and repair.job_id is not null
          and repair.artifact_version>b.artifact_version);
  if cardinality(candidates)>1 then
    raise exception 'Feedback generation is ambiguous.' using errcode='23514';
  end if;
  if cardinality(candidates)=1 then
    insert into public.artifact_feedback_batch_jobs(job_id,batch_id,workspace_id,session_id)
      values(job.id,candidates[1],job.workspace_id,job.session_id);
  end if;
end;
$function$;

-- The transition runs with its caller's rights and checks only whether a scope
-- was accepted for the session.
grant select (session_id) on internal.factory_workflow_accepted_scopes to service_role;

-- A Linear status mapped to Todo or In Progress is only recorded while a finished
-- artifact waits for its review to open. Rework, landing, Done and Canceled still
-- replace or end that work.
create or replace function public.apply_linear_session_transition(p_session_id uuid, p_workspace_id uuid, p_linear_issue_id text, p_expected_session_updated_at timestamp with time zone, p_expected_routing_updated_at timestamp with time zone, p_source_span_id text, p_source_started_at timestamp with time zone, p_source_state_id text, p_source_issue_updated_at timestamp with time zone, p_status_name text, p_agent_model_provider text DEFAULT NULL::text, p_agent_model_name text DEFAULT NULL::text, p_run_type text DEFAULT 'project'::text)
 RETURNS TABLE(outcome text, job_ids uuid[], run_ids uuid[], job_id uuid, run_id uuid)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  s public.sessions%rowtype;
  config public.workspace_linear_routing%rowtype;
  receipt internal.session_linear_transition_receipts%rowtype;
  target public.pipeline_stages%rowtype;
  pipeline_id uuid;
  session_factory_id uuid;
  stage_routing public.factory_linear_stage_routing%rowtype;
  config_key jsonb;
  route_key text;
  candidate text;
  target_slug text;
  target_id uuid;
  prior_target_id uuid;
  normalized_name text := internal.normalize_linear_status_name(p_status_name);
  canceled_jobs uuid[] := '{}';
  canceled_runs uuid[] := '{}';
  queued_job uuid;
  queued_run uuid;
  result text := 'observed';
  initial_baseline boolean;
  code text;
  policy public.execution_policy_revisions;
  max_repairs integer;
  review_pending boolean;
begin
  if nullif(btrim(p_source_span_id), '') is null or nullif(btrim(p_source_state_id), '') is null
     or nullif(normalized_name, '') is null or p_source_started_at is null or p_source_issue_updated_at is null
     or p_source_started_at > p_source_issue_updated_at then
    raise exception 'A coherent Linear state span is required' using errcode = '22023';
  end if;
  select session.pipeline_id, session.factory_id into pipeline_id, session_factory_id from public.sessions session
  where session.id = p_session_id and session.workspace_id = p_workspace_id;
  if not found then return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return; end if;
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform 1 from public.pipelines pipeline where pipeline.id = pipeline_id and pipeline.workspace_id = p_workspace_id for share;
  select * into config from public.workspace_linear_routing where workspace_id = p_workspace_id for share;
  if not found then raise exception 'Linear routing configuration is missing' using errcode = '55000'; end if;
  if config.updated_at is distinct from p_expected_routing_updated_at then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  -- Stage targets belong to the session's factory. Every write to a factory's
  -- stage routing advances the workspace row's updated_at (see
  -- internal.advance_workspace_linear_routing_version), so the shared lock and
  -- snapshot check above also cover this read. A factory without a row uses
  -- the defaults: rework at `build`, no landing stage.
  select * into stage_routing from public.factory_linear_stage_routing routing
  where (routing.workspace_id, routing.factory_id) = (p_workspace_id, session_factory_id);
  if not found then
    stage_routing.rework_stage_slug := 'build';
  end if;
  foreach candidate in array array['backlog','todo','in_progress','in_review','rework','merging','done','canceled'] loop
    if jsonb_typeof(config.status_mappings -> candidate) is distinct from 'array'
       or jsonb_array_length(config.status_mappings -> candidate) = 0 then
      raise exception 'Linear routing configuration is invalid' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(config.status_mappings -> candidate) value
      where jsonb_typeof(value) <> 'string' or btrim(value #>> '{}') = '') then
      raise exception 'Linear routing configuration is invalid' using errcode = '22023';
    end if;
    if route_key is null and exists (
      select 1 from jsonb_array_elements_text(config.status_mappings -> candidate) name
      where internal.normalize_linear_status_name(name) = normalized_name
    ) then route_key := candidate; end if;
  end loop;
  if route_key = 'rework' then
    target_slug := stage_routing.rework_stage_slug;
    target_id := stage_routing.rework_stage_id;
  elsif route_key in ('merging','done') then
    target_slug := stage_routing.land_stage_slug;
    target_id := stage_routing.land_stage_id;
  end if;
  config_key := jsonb_build_object('route', route_key, 'target', case
    when target_id is not null then jsonb_build_object('stageId', target_id)
    else to_jsonb(target_slug) end);
  select * into s from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if s.pipeline_id is distinct from pipeline_id or s.linear_issue_id is distinct from p_linear_issue_id
     or ((s.updated_at is distinct from p_expected_session_updated_at or s.archived_at is not null)
         and not (s.archived_at is not null and route_key = 'done')) then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  insert into internal.session_linear_transition_receipts(session_id, baseline_at)
  values(s.id, s.created_at) on conflict do nothing;
  select * into receipt from internal.session_linear_transition_receipts where session_id = s.id;
  if receipt.source_started_at is not null and (
      p_source_started_at < receipt.source_started_at
      or p_source_issue_updated_at < receipt.issue_updated_at
      or (p_source_started_at = receipt.source_started_at and p_source_span_id <> receipt.source_span_id
          and p_source_issue_updated_at <= receipt.issue_updated_at)
    ) then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  if receipt.source_span_id = p_source_span_id and (receipt.source_state_id is distinct from p_source_state_id
      or receipt.source_started_at is distinct from p_source_started_at) then
    raise exception 'Linear state span identity changed' using errcode = '22023';
  end if;
  if receipt.source_span_id = p_source_span_id then
    if target_id is not null and receipt.routing_config->>'route' = route_key
      and jsonb_typeof(receipt.routing_config->'target') = 'string' then
      -- Recording a stable ID for the same stage must not re-arm the span.
      prior_target_id := (internal.resolve_linear_session_stage(s, receipt.routing_config->>'target')).id;
    end if;
    if receipt.routing_config = config_key or prior_target_id = target_id then
      update internal.session_linear_transition_receipts set issue_updated_at = p_source_issue_updated_at,
        routing_config = config_key, observed_at = now() where session_id = s.id;
      return query select 'duplicate', canceled_jobs, canceled_runs, queued_job, queued_run; return;
    end if;
  end if;
  initial_baseline := receipt.source_span_id is null and p_source_started_at <= receipt.baseline_at;
  if target_id is not null or target_slug is not null then
    if target_id is not null then
      select stage.* into target from internal.session_execution_stages(s) stage
      join public.session_selected_stages selected on selected.stage_id=stage.id and selected.session_id=s.id
      where stage.id=target_id;
    else
      target := internal.resolve_linear_session_stage(s, target_slug);
    end if;
    if target.id is null and (route_key <> 'done' or s.execute_pinned_definition or target_id is not null) then
      return query select 'missing_stage', canceled_jobs, canceled_runs, queued_job, queued_run; return;
    end if;
  end if;
  if s.archived_at is not null and target.id is not null then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  -- A published artifact behind the pending-review gate is finished work: a
  -- status that only continues the stage must not generate it again. Opening the
  -- review updates the session row locked above, so this read cannot race it.
  review_pending := s.phase_status = 'in_progress' and exists (
    select 1 from public.session_pr_sync sync
    where sync.session_id = s.id and sync.pending_review_artifact_id = s.current_artifact_id);
  -- The first approval of a triage session freezes its accepted scope for the
  -- workflow it starts. A rerun could never be approved, so refuse the move and
  -- keep the approval. Approval locks the same session row before it records the
  -- scope, so this read cannot race it.
  if not initial_baseline and target.id is not null and exists (
    select 1 from internal.factory_workflow_accepted_scopes accepted where accepted.session_id = s.id) then
    update internal.session_linear_transition_receipts set source_span_id = p_source_span_id,
      source_started_at = p_source_started_at, source_state_id = p_source_state_id,
      issue_updated_at = p_source_issue_updated_at, routing_config = config_key, observed_at = now()
    where session_id = s.id;
    return query select 'scope_accepted', canceled_jobs, canceled_runs, queued_job, queued_run;
    return;
  end if;
  -- Refuse exhausted work before canceling jobs or deleting review history.
  if not initial_baseline and (target.id is not null or (route_key in('todo','in_progress')
      and s.phase_status in('in_progress','rejected') and not review_pending)) then
    code:=internal.refresh_session_execution_exhaustion(s.id,s.workspace_id);
    if code is null and route_key='rework' and s.execution_policy_revision_id is not null then
      select * into policy from public.execution_policy_revisions where id=s.execution_policy_revision_id;
      max_repairs:=(policy.requirements->>'maxRepairAttempts')::integer;
      if s.execution_repair_attempts>=max_repairs then
        code:=internal.exhaust_session_execution(s.id,'repair_attempts',s.execution_repair_attempts+1,max_repairs);
      end if;
    end if;
    if code is not null then
      update internal.session_linear_transition_receipts set source_span_id=p_source_span_id,
        source_started_at=p_source_started_at,source_state_id=p_source_state_id,
        issue_updated_at=p_source_issue_updated_at,routing_config=config_key,observed_at=now()
      where session_id=s.id;
      return query select 'exhausted',canceled_jobs,canceled_runs,queued_job,queued_run;
      return;
    end if;
  end if;
  if route_key = 'canceled' or (route_key = 'done' and target.id is null) then
    select archived.job_ids, archived.run_ids into canceled_jobs, canceled_runs
    from public.archive_session_job_attempts(s.id, s.workspace_id,
      'Linear issue moved to "' || p_status_name || '".', route_key = 'done') archived;
    result := case when route_key = 'done' then 'completed' else 'archived' end;
  elsif not initial_baseline and target.id is not null then
    begin
      select canceled.job_ids, canceled.run_ids into canceled_jobs, canceled_runs
      from public.cancel_session_job_attempts(s.id, s.workspace_id,
        'Linear issue moved to "' || p_status_name || '".', null, false) canceled;
      delete from public.session_artifact_feedback feedback using internal.session_execution_stages(s) stage
      where feedback.session_id = s.id and feedback.stage_id = stage.id
        and stage.pipeline_id = s.pipeline_id and stage.position >= target.position;
      delete from public.session_phase_completions completion using internal.session_execution_stages(s) stage
      where completion.session_id = s.id and completion.stage_id = stage.id
        and stage.pipeline_id = s.pipeline_id and stage.position >= target.position;
      update public.sessions set current_stage_id = target.id, current_artifact_id = null,
        current_artifact_version = coalesce((select max(version) from public.session_artifacts
          where session_id = s.id and stage_id = target.id), 0),
        phase_status = 'rejected', rejection_count = 0 where id = s.id;
      select queued.job_id, queued.run_id into queued_job, queued_run
      from public.enqueue_session_job_with_run(s.id,s.workspace_id,target.id,null,
        case when route_key='rework' then 'manual_retry'::public.agent_trigger_type else 'assignment'::public.agent_trigger_type end,
        p_agent_model_provider,p_agent_model_name,p_run_type) queued;
      if queued_job is null then raise exception 'Linear execution budget admission refused' using errcode='P429B'; end if;
      if queued_run is null then raise exception 'Linear replacement needs an atomic queued run' using errcode = '55000'; end if;
      result := 'routed';
    exception when sqlstate 'P429B' then
      -- The inner subtransaction restores the original stage, feedback,
      -- completions and active work. Recompute and persist the reason outside it.
      canceled_jobs:='{}'; canceled_runs:='{}'; queued_job:=null; queued_run:=null;
      code:=internal.refresh_session_execution_exhaustion(s.id,s.workspace_id);
      if code is null and route_key='rework' and s.execution_policy_revision_id is not null then
        select * into policy from public.execution_policy_revisions where id=s.execution_policy_revision_id;
        max_repairs:=(policy.requirements->>'maxRepairAttempts')::integer;
        if s.execution_repair_attempts>=max_repairs then
          code:=internal.exhaust_session_execution(s.id,'repair_attempts',s.execution_repair_attempts+1,max_repairs);
        end if;
      end if;
      if code is null then raise; end if;
      result := 'exhausted';
    end;
  elsif not initial_baseline and route_key in ('todo','in_progress')
      and s.phase_status in ('in_progress','rejected') and not review_pending then
    select queued.job_id, queued.run_id into queued_job, queued_run
    from public.enqueue_session_job_with_run(s.id,s.workspace_id,s.current_stage_id,null,'manual_retry',
      p_agent_model_provider,p_agent_model_name,p_run_type) queued;
    result := case when queued_job is null then 'exhausted' else 'queued' end;
  end if;
  update internal.session_linear_transition_receipts set source_span_id = p_source_span_id,
    source_started_at = p_source_started_at, source_state_id = p_source_state_id,
    issue_updated_at = p_source_issue_updated_at, routing_config = config_key, observed_at = now()
  where session_id = s.id;
  return query select result, canceled_jobs, canceled_runs, queued_job, queued_run;
end;
$function$;

-- Concurrent pins by one member count and insert in turn, so they cannot pass
-- the limit of 50 together.
create or replace function public.set_session_pin(p_session_id uuid, p_pinned boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_workspace_id uuid;
  v_factory_id uuid;
  v_member_id uuid;
  v_pinned_at timestamptz;
  v_live_pins integer;
begin
  if p_pinned is null then
    raise exception 'Choose whether to pin the session.' using errcode = '22023';
  end if;
  if auth.uid() is null or p_session_id is null then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  select session.workspace_id, session.factory_id
    into v_workspace_id, v_factory_id
  from public.sessions session
  where session.id = p_session_id
    and session.execution_purpose = 'production';
  if not found or not internal.can_access_factory(v_workspace_id, v_factory_id) then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  select member.id into v_member_id
  from public.workspace_members member
  where member.workspace_id = v_workspace_id
    and member.user_id = auth.uid()
    and member.kind = 'human'
    and member.is_active;
  if not found then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  if p_pinned then
    -- One pin per member at a time, so the count below sees every earlier pin.
    -- A separate statement: the count needs a snapshot taken after the wait.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('session_pins:' || v_member_id::text, 0));
    if not exists (
      select 1 from public.session_pins pin
      where pin.member_id = v_member_id and pin.session_id = p_session_id
    ) then
      select count(*) into v_live_pins
      from public.session_pins pin
      join public.sessions session on session.id = pin.session_id
      where pin.member_id = v_member_id
        and pin.workspace_id = v_workspace_id
        and session.archived_at is null
        and session.execution_purpose = 'production'
        and internal.can_access_factory(session.workspace_id, session.factory_id);
      if v_live_pins >= 50 then
        raise exception 'You can pin up to 50 sessions. Unpin one first.' using errcode = 'PT409';
      end if;
    end if;
    insert into public.session_pins (member_id, session_id, workspace_id)
    values (v_member_id, p_session_id, v_workspace_id)
    on conflict (member_id, session_id) do nothing;
    select pin.pinned_at into strict v_pinned_at
    from public.session_pins pin
    where pin.member_id = v_member_id and pin.session_id = p_session_id;
  else
    delete from public.session_pins pin
    where pin.member_id = v_member_id and pin.session_id = p_session_id;
  end if;

  return jsonb_build_object('sessionId', p_session_id, 'pinnedAt', v_pinned_at);
end;
$function$;
