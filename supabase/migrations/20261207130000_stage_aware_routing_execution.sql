-- Stage-aware routing on the execution paths.
--
-- The execution readers resolved routing per session: the three-argument
-- routed execution reader and the one-argument pinned definition both read the
-- session's current stage. Several paths also took a stage's runtime from the
-- one-argument pinned definition. Under a stage-scoped admission that would use
-- another stage's routing decision, or let a stage runtime beat routing.
--
-- Each function below is its live body with the smallest edit: it now resolves
-- routing for the stage it acts on (the job's, the run's, the attempt's, the
-- next stage on approval, the reviewed stage on rejection). Precedence for that
-- stage is its routing decision, then its own runtime, then definition.agent.
--
-- Session scope ignores the stage argument in every reader, so session-scoped
-- sessions (every existing and current admission) take exactly the previous
-- branches with the previous results and errors. Signatures, grants,
-- volatility and lock order are unchanged.

-- internal.effective_factory_routing_execution: in session scope only a
-- session-wide override (null stage_id) applies; a stage-specific override
-- belongs to stage scope. Every existing override has a null stage, so session
-- results are unchanged. Signature, volatility, grants and comment are kept.
create or replace function internal.effective_factory_routing_execution(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_session_id uuid,
  p_stage_id uuid default null
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when admission.routing_scope = 'stage' then (
      select coalesce(
        case when override.stage_id = decision.stage_id then override.routing_execution end,
        decision.execution, decision.canary_baseline_execution)
      from public.session_factory_stage_routing_decisions decision
      where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number) =
          (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number)
        and decision.stage_id = coalesce(p_stage_id, (select owner.current_stage_id from public.sessions owner
          where (owner.id, owner.workspace_id) = (admission.session_id, admission.workspace_id))))
    else coalesce(case when override.stage_id is null then override.routing_execution end,
      admission.routing_execution, admission.routing_canary_baseline_execution)
  end
  from public.session_factory_admission_inputs admission
  left join public.session_factory_routing_overrides override
    on (override.workspace_id, override.factory_id, override.session_id, override.activation_number) =
       (admission.workspace_id, admission.factory_id, admission.session_id, admission.activation_number)
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_workspace_id, p_factory_id, p_session_id)
$$;

-- public.claim_next_agent_job: The routed worker-runtime filter and the pinned sandbox provider use the job's stage.
CREATE OR REPLACE FUNCTION public.claim_next_agent_job(accept_benchmark_trials boolean, default_concurrency_limit integer, p_worker_runtime text)
 RETURNS SETOF agent_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate public.agent_jobs%rowtype;
  configured_limit int;
  factory_limit int;
  scheduled_trial public.factory_benchmark_schedule_trials;
  effective_limit int;
  running_count int;
  selected_provider text;
  release_state internal.git_continuity_release_control%rowtype;
  pipeline_job boolean;
  session_owner public.sessions;
  definition jsonb;
  workflow_root_id uuid;
  budget_root_id uuid;
  budget_execution internal.factory_workflow_executions;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_worker_runtime not in ('node','workerd') or p_worker_runtime is null then
    raise exception 'A supported worker runtime is required.' using errcode = '22023';
  end if;
  select * into strict release_state from internal.git_continuity_release_control where singleton for share;
  delete from public.workspace_sandbox_connection_mutations where expires_at <= now();

  for candidate in
    select ready.* from public.agent_jobs ready
    join public.sessions owner on (owner.workspace_id, owner.id) = (ready.workspace_id, ready.session_id)
    where ready.status = 'queued' and (ready.scheduled_at is null or ready.scheduled_at <= now())
      and (
        (owner.execution_purpose = 'production'
          and (not owner.execute_pinned_definition or coalesce(internal.effective_factory_routing_execution(
            owner.workspace_id, owner.factory_id, owner.id, coalesce(ready.stage_id, owner.current_stage_id))#>>'{configuration,workerRuntime}', p_worker_runtime) = p_worker_runtime)
          and (owner.pipeline_id is null or (release_state.enabled
          and exists (select 1 from public.session_git_continuity_enrollments enrolled
            where (enrolled.workspace_id, enrolled.session_id) = (owner.workspace_id, owner.id)))))
        or (accept_benchmark_trials is true and owner.execution_purpose = 'benchmark'
          and ready.attempt_count = 0 and exists (select 1 from public.factory_benchmark_trials trial
            where (trial.workspace_id, trial.session_id, trial.job_id, trial.status) =
              (owner.workspace_id, owner.id, ready.id, 'queued')
              and (trial.runner_revision = 'recorded-fixture-v1' or
                (internal.is_live_benchmark_runner(trial.runner_revision) and p_worker_runtime = 'workerd'))))
      )
    order by (owner.execution_purpose = 'benchmark'), ready.created_at, ready.id
  loop
    perform 1 from public.workspaces where id=candidate.workspace_id and deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    select * into session_owner from public.sessions
      where (workspace_id, id) = (candidate.workspace_id, candidate.session_id);
    if not found then continue; end if;
    pipeline_job := session_owner.execution_purpose = 'production' and session_owner.pipeline_id is not null;

    -- A pause or cancel owns the schedule before changing any job. Standalone
    -- fixture trials, which have no experiment reservation, keep their old path.
    if session_owner.execution_purpose = 'benchmark' then
      select scheduled.* into scheduled_trial from public.factory_benchmark_schedule_trials scheduled
      join public.factory_benchmark_trials trial on trial.id = scheduled.trial_id
      where trial.job_id = candidate.id;
      if found then
        perform 1 from public.factory_benchmark_schedules schedule
        where (schedule.workspace_id, schedule.factory_id, schedule.experiment_id) =
          (scheduled_trial.workspace_id, scheduled_trial.factory_id, scheduled_trial.experiment_id)
          and schedule.state = 'active' for share skip locked;
        if not found then continue; end if;
      end if;
    end if;

    workflow_root_id := internal.find_factory_workflow_lifecycle_root(session_owner.id);
    budget_root_id := null;
    if workflow_root_id is not null then
      perform 1 from public.factories factory
      where (factory.workspace_id, factory.id, factory.status) =
        (candidate.workspace_id, session_owner.factory_id, 'active')
      for share skip locked;
      if not found then continue; end if;
      perform 1 from public.sessions root
      where (root.id, root.workspace_id, root.factory_id) =
        (workflow_root_id, candidate.workspace_id, session_owner.factory_id)
        and (root.archived_at is null or root.phase_status = 'approved')
        and (root.id = candidate.session_id or root.phase_status <> 'rejected')
      for no key update skip locked;
      if not found then continue; end if;
      select workflow.* into budget_execution from internal.factory_workflow_executions workflow
      where workflow.root_session_id = workflow_root_id for no key update skip locked;
      if not found or budget_execution.lifecycle_status <> 'running' then continue; end if;
      if budget_execution.workflow_json::jsonb ? 'delegationPolicy' then budget_root_id := workflow_root_id; end if;
    end if;

    select * into candidate from public.agent_jobs where id = candidate.id and status = 'queued'
      and (scheduled_at is null or scheduled_at <= now()) for update skip locked;
    if not found then continue; end if;
    if not pg_try_advisory_xact_lock(hashtextextended(candidate.workspace_id::text, 0)) then continue; end if;

    definition := internal.pinned_session_execution_definition(session_owner,
      coalesce(candidate.stage_id, session_owner.current_stage_id));
    if definition is not null then
      selected_provider := definition->>'sandboxProvider';
      configured_limit := (definition #>> '{agent,concurrencyLimit}')::integer;
    else
      select active_provider into selected_provider
      from public.workspace_sandbox_settings where workspace_id = candidate.workspace_id;
      selected_provider := coalesce(selected_provider, 'vercel');

      select value_json::integer into configured_limit
      from public.workspace_agent_config
      where workspace_id = candidate.workspace_id
        and key = 'concurrency_limit'
        and jsonb_typeof(value_json) = 'number';
    end if;

    if session_owner.execution_purpose = 'benchmark' then selected_provider := 'vercel'; end if;
    if exists (
      select 1 from public.workspace_sandbox_connection_mutations
      where workspace_id = candidate.workspace_id
        and provider = selected_provider
        and expires_at > now()
    ) then continue; end if;

    effective_limit := coalesce(configured_limit, default_concurrency_limit);
    select count(*) into running_count from public.agent_jobs
    where workspace_id = candidate.workspace_id and status in ('started', 'running');
    if running_count >= effective_limit then continue; end if;
    if session_owner.execution_purpose = 'benchmark' then
      if effective_limit > 1 and running_count >= effective_limit - 1 then continue; end if;

      -- A pinned production job can have a smaller limit than today's
      -- workspace default. Drain existing benchmark claims for that workspace.
      if exists (
        select 1 from public.agent_jobs waiting
        join public.sessions owner on (owner.workspace_id, owner.id) = (waiting.workspace_id, waiting.session_id)
        where waiting.workspace_id = candidate.workspace_id and waiting.status = 'queued'
          and (waiting.scheduled_at is null or waiting.scheduled_at <= now())
          and owner.execution_purpose = 'production'
          and not exists (
            select 1 from internal.factory_workflow_executions parked
            where parked.root_session_id = internal.find_factory_workflow_lifecycle_root(owner.id)
              and parked.lifecycle_status <> 'running'
          )
          and (owner.pipeline_id is null or (release_state.enabled
            and exists (select 1 from public.session_git_continuity_enrollments enrolled
              where (enrolled.workspace_id, enrolled.session_id) = (owner.workspace_id, owner.id))))
      ) then continue; end if;

      select min(schedule.factory_concurrency_limit) into factory_limit
      from public.factory_benchmark_schedules schedule
      where (schedule.workspace_id, schedule.factory_id) = (candidate.workspace_id, session_owner.factory_id)
        and schedule.state = 'active'
        and exists (
          select 1 from public.factory_benchmark_schedule_trials scheduled
          join public.factory_benchmark_trials outstanding
            on (outstanding.id, outstanding.run_id) = (scheduled.trial_id, scheduled.run_id)
          where (scheduled.workspace_id, scheduled.factory_id, scheduled.experiment_id) =
            (schedule.workspace_id, schedule.factory_id, schedule.experiment_id)
            and outstanding.status in ('queued', 'running')
        );
      if factory_limit is not null and (select count(*)
        from public.factory_benchmark_trials trial join public.agent_jobs running on running.id = trial.job_id
        where (trial.workspace_id, trial.factory_id) = (candidate.workspace_id, session_owner.factory_id)
          and running.status in ('started', 'running')) >= factory_limit
      then continue; end if;
    end if;

    if budget_root_id is not null and not internal.reserve_factory_workflow_attempt(
      budget_execution, session_owner.id, candidate.id, candidate.attempt_count + 1
    ) then continue; end if;

    return query
    update public.agent_jobs
    set status = 'running', attempt_count = attempt_count + 1, last_error = null,
        started_at = now(), scheduled_at = null, claimed_worker_runtime = p_worker_runtime,
        git_continuity_release_revision=case when pipeline_job then release_state.revision else null end
    where id = candidate.id and status = 'queued'
    returning *;
    return;
  end loop;
  return;
end;
$function$;

-- internal.start_session_job_attempt: Stage scope validates the claim against the attempt stage's routing, or its pinned stage runtime.
CREATE OR REPLACE FUNCTION internal.start_session_job_attempt(p_job_id uuid, p_attempt_count integer, p_expected_stage_id uuid, p_expected_artifact_version integer, p_model_provider text, p_model_name text, p_run_type text, p_branch_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare control internal.git_continuity_release_control; job public.agent_jobs; session public.sessions; execution_id uuid; routing jsonb;
  stage_agent jsonb;
  stage_runtime jsonb;
  definition_agent jsonb;
  workflow_root_id uuid;
  budget_root_id uuid;
  budget_parent_id uuid;
  budget_execution internal.factory_workflow_executions;
  budget_root public.sessions;
begin
  perform internal.assert_checkpoint_publication_service();
  select * into strict control from internal.git_continuity_release_control where singleton for share;
  select * into job from public.agent_jobs where id=p_job_id;
  if not found or p_attempt_count is null or p_attempt_count<=0 or job.attempt_count<>p_attempt_count
    or job.status not in('started','running') then return null; end if;
  select * into session from public.sessions where id=job.session_id and workspace_id=job.workspace_id;
  if not found then return null; end if;
  if session.pipeline_id is not null and (not control.enabled or job.git_continuity_release_revision is distinct from control.revision
    or not exists(select 1 from public.session_git_continuity_enrollments e where e.session_id=session.id and e.workspace_id=session.workspace_id)) then
    raise exception 'Git continuity admission is paused or requires a fresh session.' using errcode='P499P';
  end if;
  perform 1 from public.workspaces where id=job.workspace_id for share;
  if not found then return null; end if;
  perform internal.assert_workspace_accepts_work(job.workspace_id);
  workflow_root_id := internal.find_factory_workflow_lifecycle_root(session.id);
  if workflow_root_id is not null then
    perform internal.lock_factory_workflow_root(workflow_root_id, session.workspace_id, session.factory_id);
    select workflow.* into budget_execution from internal.factory_workflow_executions workflow
    where workflow.root_session_id = workflow_root_id for no key update;
    if not found or budget_execution.lifecycle_status <> 'running' then return null; end if;
    if budget_execution.workflow_json::jsonb ? 'delegationPolicy' then budget_root_id := workflow_root_id; end if;
  end if;
  if budget_root_id is not null then
    select * into strict budget_root from public.sessions where id = budget_root_id;
    if budget_root.archived_at is not null and budget_root.phase_status <> 'approved' then return null; end if;
    if budget_root.id = session.id then
      perform internal.recheck_session_execution_grant(budget_root);
    else
      select origin.parent_session_id into budget_parent_id
      from (
        select marker.parent_session_id from internal.factory_workflow_delegations marker
        where (marker.root_session_id, marker.workspace_id, marker.factory_id, marker.child_session_id) =
          (budget_root_id, session.workspace_id, session.factory_id, session.id)
        union all
        select target.parent_session_id from internal.factory_workflow_repository_validation_jobs integration
        join internal.factory_workflow_repository_delivery_targets target using (root_session_id, join_id, repository_id)
        where (integration.root_session_id, target.workspace_id, target.factory_id, integration.session_id, integration.job_id) =
          (budget_root_id, session.workspace_id, session.factory_id, session.id, p_job_id)
      ) origin;
      if not found or not internal.recheck_factory_workflow_delegation_lineage(
        budget_root_id, session.workspace_id, session.factory_id, budget_parent_id
      ) then return null; end if;
    end if;
    if not internal.reserve_factory_workflow_attempt(
      budget_execution, session.id, p_job_id, p_attempt_count
    ) then return null; end if;
  end if;
  select owner.* into session from public.sessions owner
  where (owner.id, owner.workspace_id) = (job.session_id, job.workspace_id) for no key update;
  if not found then return null; end if;
  if session.execution_purpose = 'production' and session.execute_pinned_definition and exists (
    select 1 from public.session_factory_admission_inputs admission
    where (admission.workspace_id, admission.factory_id, admission.session_id, admission.routing_scope) =
      (session.workspace_id, session.factory_id, session.id, 'stage')
  ) then
    -- Stage scope: the stage the attempt runs has its own routing decision, or
    -- none. Same checks and errors as the session-scoped branch below.
    stage_runtime := internal.session_stage_runtime(session, p_expected_stage_id);
    if stage_runtime ->> 'source' = 'routing' and (job.claimed_worker_runtime, p_model_provider, p_model_name)
      is distinct from (stage_runtime ->> 'workerRuntime', stage_runtime ->> 'provider', stage_runtime ->> 'model') then
      raise exception 'The claimed attempt does not match the pinned routing configuration.' using errcode = '23514';
    end if;
    if stage_runtime ->> 'source' = 'stage' then
      select revision.definition_json::jsonb -> 'agent' into definition_agent
      from public.factory_definition_revisions revision
      where (revision.workspace_id, revision.id) = (session.workspace_id, session.factory_definition_revision_id);
      if (stage_runtime ->> 'provider', stage_runtime ->> 'model')
          is distinct from (definition_agent ->> 'provider', definition_agent ->> 'model')
        and (btrim(p_model_provider), btrim(p_model_name))
          is distinct from (stage_runtime ->> 'provider', stage_runtime ->> 'model') then
        raise exception 'This worker cannot run the stage''s pinned runtime.' using errcode = '23514';
      end if;
    end if;
  elsif session.execution_purpose = 'production' and session.execute_pinned_definition then
    routing := internal.effective_factory_routing_execution(session.workspace_id, session.factory_id, session.id);
    if routing is not null and (job.claimed_worker_runtime, p_model_provider, p_model_name) is distinct from
      (routing#>>'{configuration,workerRuntime}', routing#>>'{configuration,harness}', routing->>'modelName') then
      raise exception 'The claimed attempt does not match the pinned routing configuration.' using errcode = '23514';
    end if;
    -- Only a stage whose runtime differs from the definition's is checked here.
    -- A worker that is not stage-aware would otherwise start the definition-level
    -- model. Without an override both sides are equal and nothing is enforced.
    if routing is null then
      select internal.factory_definition_stage_agent(revision.definition_json::jsonb, session.current_stage_id),
        revision.definition_json::jsonb -> 'agent'
      into stage_agent, definition_agent
      from public.factory_definition_revisions revision
      where (revision.workspace_id, revision.id) = (session.workspace_id, session.factory_definition_revision_id);
      if found
        and (stage_agent ->> 'provider', stage_agent ->> 'model')
          is distinct from (definition_agent ->> 'provider', definition_agent ->> 'model')
        and (btrim(p_model_provider), btrim(p_model_name))
          is distinct from (stage_agent ->> 'provider', stage_agent ->> 'model') then
        raise exception 'This worker cannot run the stage''s pinned runtime.' using errcode = '23514';
      end if;
    end if;
  end if;
  perform internal.recheck_session_execution_grant(session);
  if not internal.session_execution_admissible(session.id,session.workspace_id) then return null; end if;
  execution_id:=internal.start_session_job_attempt_before_release(p_job_id,p_attempt_count,p_expected_stage_id,p_expected_artifact_version,
    p_model_provider,p_model_name,p_run_type,p_branch_name);
  if execution_id is not null then
    if budget_root_id is not null and not internal.bind_factory_workflow_attempt(
      budget_root_id, p_job_id, p_attempt_count, execution_id
    ) then
      raise exception 'The workflow attempt reservation is unavailable.' using errcode = 'PT409';
    end if;
    perform internal.bind_manual_retry_feedback(p_job_id);
  end if;
  return execution_id;
end;
$function$;

-- public.start_factory_workflow_join_attempt: A join runs the marker stage.
CREATE OR REPLACE FUNCTION public.start_factory_workflow_join_attempt(p_job_id uuid, p_workspace_id uuid, p_session_id uuid, p_attempt_count integer, p_deadline_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  marker internal.factory_workflow_join_jobs;
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_joins;
  parent public.sessions;
  captured public.agent_jobs;
  validation_input public.session_job_git_inputs;
  branch text;
  routing jsonb;
  provider text;
  model text;
  started uuid;
  deadline_at timestamptz;
  deadline_reason text;
begin
  perform internal.assert_checkpoint_publication_service();
  select * into marker from internal.factory_workflow_join_jobs where job_id=p_job_id;
  if not found then return internal.start_factory_workflow_repository_validation_attempt(
    p_job_id, p_workspace_id, p_session_id, p_attempt_count, p_deadline_at); end if;
  if (marker.workspace_id,marker.parent_session_id) is distinct from (p_workspace_id,p_session_id)
    or p_attempt_count is null or p_attempt_count<=0 or p_deadline_at is null or not isfinite(p_deadline_at)
    then return jsonb_build_object('kind','retired'); end if;

  -- Match the existing queue and start path's release -> workspace -> root
  -- locking order. The exact owner can be returned only to the claimed worker.
  perform 1 from internal.git_continuity_release_control where singleton for share;
  perform internal.lock_factory_workflow_root(marker.root_session_id,p_workspace_id,marker.factory_id);
  select * into execution from internal.factory_workflow_executions where root_session_id=marker.root_session_id for no key update;
  if not found or execution.lifecycle_status<>'running' or execution.generation<>marker.expected_generation
    then return jsonb_build_object('kind','retired'); end if;
  select * into strict manifest from internal.factory_workflow_joins where (root_session_id,join_id)=(marker.root_session_id,marker.join_id);
  if not internal.factory_workflow_join_head_is_current(manifest)
    or not internal.recheck_factory_workflow_delegation_lineage(marker.root_session_id,p_workspace_id,marker.factory_id,p_session_id)
    then return jsonb_build_object('kind','retired'); end if;
  select * into parent from public.sessions where (id,workspace_id,factory_id)=(p_session_id,p_workspace_id,marker.factory_id) for no key update;
  if not found or (parent.current_stage_id,parent.current_artifact_id,parent.current_artifact_version)
    is distinct from (marker.stage_id,marker.artifact_id,marker.artifact_version)
    then return jsonb_build_object('kind','retired'); end if;
  select * into captured from public.agent_jobs where (id,workspace_id,session_id,stage_id,attempt_count)
    =(p_job_id,p_workspace_id,p_session_id,marker.stage_id,p_attempt_count) and status in ('started','running') for update;
  if not found or internal.git_continuity_effective_attempt_count(p_job_id,p_workspace_id,p_session_id,p_attempt_count)<>1
    then return jsonb_build_object('kind','retired'); end if;
  if exists(select 1 from internal.factory_workflow_join_attempts bound
    where (bound.root_session_id,bound.join_id,bound.job_id,bound.attempt_count)=(marker.root_session_id,marker.join_id,p_job_id,p_attempt_count))
    then return jsonb_build_object('kind','started_elsewhere'); end if;

  select * into strict validation_input from public.session_job_git_inputs where job_id=p_job_id;
  if (validation_input.source_checkpoint_run_id,validation_input.repository_id,validation_input.input_sha)
    is distinct from (manifest.expected_head_run_id,manifest.repository_id,manifest.base_sha)
    then return jsonb_build_object('kind','retired'); end if;
  if p_deadline_at <= clock_timestamp() then return jsonb_build_object('kind','retired'); end if;
  routing:=internal.effective_factory_routing_execution(p_workspace_id,marker.factory_id,p_session_id,marker.stage_id);
  select model_provider,model_name into strict provider,model from public.agent_runs
  where agent_job_id=p_job_id and status='queued' and attempt_count is null;
  provider:=coalesce(routing#>>'{configuration,harness}',provider);
  model:=coalesce(routing->>'modelName',model);
  branch:='wallie/join/'||marker.join_id::text;

  started:=internal.start_session_job_attempt(p_job_id,p_attempt_count,marker.stage_id,marker.artifact_version,provider,model,'code',branch);
  if started is null then return jsonb_build_object('kind','retired'); end if;
  if started<>marker.queued_run_id then
    raise exception 'The workflow join did not start the admitted run.' using errcode='PT409';
  end if;
  perform public.pin_session_job_git_input(p_job_id,p_attempt_count,started,manifest.repository_id,validation_input.base_branch,manifest.base_sha);
  if not found or not internal.bind_factory_workflow_join_attempt(marker.root_session_id,p_workspace_id,marker.factory_id,
    execution.generation,execution.ownership_token,marker.join_id,p_job_id,p_attempt_count,started,p_deadline_at)
    then raise exception 'The workflow join attempt could not bind its exact input and deadline.' using errcode='PT409'; end if;
  select bound.deadline_at,bound.deadline_reason into strict deadline_at,deadline_reason
  from internal.factory_workflow_join_attempts bound where bound.run_id=started;
  if clock_timestamp() >= deadline_at then
    raise exception 'Workflow join attempt deadline elapsed before start.' using errcode='57014';
  end if;
  return jsonb_build_object('kind','started','rootSessionId',marker.root_session_id,'workspaceId',p_workspace_id,
    'factoryId',marker.factory_id,'parentSessionId',p_session_id,'joinId',marker.join_id,'jobId',p_job_id,'runId',started,
    'attemptCount',p_attempt_count,'generation',execution.generation,'ownershipToken',execution.ownership_token,
    'artifactVersion',marker.artifact_version,'baseSha',manifest.base_sha,'baseRef',validation_input.input_ref,
    'deadlineAt',deadline_at,'deadlineReason',deadline_reason);
end;
$function$;

-- internal.start_factory_workflow_repository_validation_attempt: Repository validation runs the subject's current stage.
CREATE OR REPLACE FUNCTION internal.start_factory_workflow_repository_validation_attempt(p_job_id uuid, p_workspace_id uuid, p_session_id uuid, p_attempt_count integer, p_deadline_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  marker internal.factory_workflow_repository_validation_jobs;
  target internal.factory_workflow_repository_delivery_targets;
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_joins;
  subject public.sessions;
  queued public.agent_runs;
  routing jsonb;
  started uuid;
  cutoff timestamptz;
  budget_cutoff timestamptz;
  blocked_by text;
  checked_at timestamptz;
  claimed_at timestamptz;
  budget record;
begin
  select * into marker from internal.factory_workflow_repository_validation_jobs where job_id = p_job_id;
  if not found then return jsonb_build_object('kind', 'ordinary'); end if;
  select * into strict target from internal.factory_workflow_repository_delivery_targets
  where (root_session_id, join_id, repository_id) = (marker.root_session_id, marker.join_id, marker.repository_id);
  if marker.session_id is distinct from p_session_id or target.workspace_id is distinct from p_workspace_id
    or p_deadline_at is null or not isfinite(p_deadline_at) or p_attempt_count is null or p_attempt_count < 1 then
    return jsonb_build_object('kind', 'retired');
  end if;

  perform 1 from internal.git_continuity_release_control where singleton for share;
  perform internal.lock_factory_workflow_root(marker.root_session_id, p_workspace_id, target.factory_id);
  select * into strict execution from internal.factory_workflow_executions
  where root_session_id = marker.root_session_id for no key update;
  if execution.lifecycle_status <> 'running' or execution.generation <> marker.admitted_generation then
    return jsonb_build_object('kind', 'retired');
  end if;
  select * into strict manifest from internal.factory_workflow_joins where (root_session_id, join_id) = (marker.root_session_id, marker.join_id);
  if exists (select 1 from internal.factory_workflow_repository_validation_attempts bound
    where bound.validation_job_id = p_job_id and bound.attempt_count = p_attempt_count) then
    return jsonb_build_object('kind', 'started_elsewhere');
  end if;
  if internal.git_continuity_effective_attempt_count(p_job_id, p_workspace_id, p_session_id, p_attempt_count) <> 1 then
    return jsonb_build_object('kind', 'retired');
  end if;
  blocked_by := internal.factory_workflow_repository_authority_blocker(execution, manifest, target);
  if blocked_by is not null then
    perform public.cancel_session_job_attempts(p_session_id, p_workspace_id, 'Repository validation authority is unavailable.',
      marker.queued_run_id);
    update internal.factory_workflow_repository_delivery_state set status = 'blocked', blocker = blocked_by
    where (root_session_id, join_id, repository_id, status) =
      (marker.root_session_id, marker.join_id, marker.repository_id, 'awaiting_validation');
    return jsonb_build_object('kind', 'retired');
  end if;

  select * into strict subject from public.sessions where (id, workspace_id, factory_id) =
    (p_session_id, p_workspace_id, target.factory_id) for no key update;
  perform internal.recheck_session_execution_grant(subject);
  if p_deadline_at <= clock_timestamp() then return jsonb_build_object('kind', 'retired'); end if;
  select job.started_at into claimed_at from public.agent_jobs job
  where (job.id, job.workspace_id, job.session_id, job.attempt_count) = (p_job_id, p_workspace_id, p_session_id, p_attempt_count)
    and job.status in ('started', 'running') for update;
  if not found then return jsonb_build_object('kind', 'retired'); end if;
  select * into strict queued from public.agent_runs where id = marker.queued_run_id;
  routing := internal.effective_factory_routing_execution(p_workspace_id, target.factory_id, p_session_id, subject.current_stage_id);
  started := internal.start_session_job_attempt(p_job_id, p_attempt_count, subject.current_stage_id, subject.current_artifact_version,
    coalesce(routing#>>'{configuration,harness}', queued.model_provider), coalesce(routing->>'modelName', queued.model_name),
    'code', 'wallie/join/' || marker.join_id::text);
  if started is null then return jsonb_build_object('kind', 'retired'); end if;
  if started <> marker.queued_run_id then raise exception 'Repository validation did not start the admitted run.' using errcode = 'PT409'; end if;
  perform public.pin_session_job_git_input(p_job_id, p_attempt_count, started, target.repository_id, target.base_branch, target.base_sha);
  if not found then raise exception 'Repository validation could not pin its exact Git input.' using errcode = 'PT409'; end if;
  checked_at := clock_timestamp();
  select * into budget from public.get_session_execution_budget(subject.id);
  if not found or budget.exhaustion_code is not null then
    raise exception 'Repository validation execution budget is exhausted.' using errcode = 'PT409';
  end if;
  budget_cutoff := checked_at + budget.remaining_execution_ms * interval '1 millisecond';
  cutoff := least(target.deadline_at, p_deadline_at, coalesce(claimed_at, checked_at) + interval '30 minutes',
    (select dispatch.deadline_at from public.worker_dispatches dispatch
      where (dispatch.job_id, dispatch.attempt_count, dispatch.workspace_id) = (p_job_id, p_attempt_count, p_workspace_id)),
    budget_cutoff);
  if cutoff <= clock_timestamp() then
    raise exception 'Repository validation could not pin its exact attempt.' using errcode = 'PT409';
  end if;
  insert into internal.factory_workflow_repository_validation_attempts
    (root_session_id, join_id, repository_id, validation_session_id, validation_job_id, validation_run_id,
      attempt_count, generation, deadline_at)
  values (marker.root_session_id, marker.join_id, marker.repository_id, p_session_id, p_job_id, started,
    p_attempt_count, execution.generation, cutoff);
  return jsonb_build_object('kind', 'repository', 'rootSessionId', marker.root_session_id, 'workspaceId', p_workspace_id,
    'factoryId', target.factory_id, 'parentSessionId', p_session_id, 'repositoryId', target.repository_id,
    'joinId', marker.join_id, 'jobId', p_job_id, 'runId', started, 'attemptCount', p_attempt_count, 'generation', execution.generation,
    'ownershipToken', execution.ownership_token, 'artifactVersion', subject.current_artifact_version, 'baseSha', target.base_sha,
    'baseRef', target.base_fetch_ref, 'baseReceiptId', target.expected_head_receipt_id, 'deadlineAt', cutoff, 'deadlineReason', case when budget_cutoff = cutoff then 'elapsed_execution' else 'worker' end);
end;
$function$;

-- internal.pin_run_factory_agent: A run pins the routing and implementation agent of its own stage.
CREATE OR REPLACE FUNCTION internal.pin_run_factory_agent()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare session_owner public.sessions; definition jsonb; snapshot jsonb; routing jsonb;
  selected_agent_id uuid; selected_revision_id uuid;
begin
  if tg_op = 'UPDATE' then
    if (new.workspace_id, new.session_id, new.agent_id, new.agent_prompt_revision_id)
      is distinct from (old.workspace_id, old.session_id, old.agent_id, old.agent_prompt_revision_id) then
      raise exception 'Run agent identity and prompt revision are immutable.' using errcode = '23514';
    end if;
  end if;
  select * into session_owner from public.sessions
  where (workspace_id, id) = (new.workspace_id, new.session_id);
  if not found then
    raise exception 'Run session is unavailable.' using errcode = '23514';
  end if;
  if session_owner.execution_purpose = 'production' and session_owner.execute_pinned_definition then
    routing := internal.effective_factory_routing_execution(session_owner.workspace_id, session_owner.factory_id, session_owner.id,
      new.stage_id);
  end if;
  if routing is not null then
    if new.status = 'queued' and new.attempt_count is null
      and (tg_op = 'INSERT' or (old.status = 'queued' and old.attempt_count is null)) then
      -- A one-task override may complete the first queued identity in the same
      -- admission transaction. Every field is read from the effective pin.
      new.model_provider := routing#>>'{configuration,harness}';
      new.model_name := routing->>'modelName';
      new.agent_id := (routing#>>'{implementationAgent,agentId}')::uuid;
      new.agent_prompt_revision_id := (routing#>>'{implementationAgent,promptRevisionId}')::uuid;
    elsif (new.model_provider, new.model_name) is distinct from
      (routing#>>'{configuration,harness}', routing->>'modelName') then
      raise exception 'Run model must match the pinned routing configuration.' using errcode = '23514';
    end if;
  elsif tg_op = 'UPDATE' then
    return new;
  end if;
  definition := internal.pinned_session_execution_definition(session_owner, new.stage_id);
  if definition ? 'implementationAgent' then
    snapshot := definition->'implementationAgent';
    perform internal.assert_factory_agent_snapshot(new.workspace_id, session_owner.factory_id, snapshot);
    selected_agent_id := (snapshot->>'agentId')::uuid;
    selected_revision_id := (snapshot->>'promptRevisionId')::uuid;
  else
    select agent.id, revision.id into selected_agent_id, selected_revision_id
    from public.factory_agents agent
    join public.factory_agent_prompt_revisions revision on revision.agent_id = agent.id and revision.revision_number = 1
    where (agent.workspace_id, agent.factory_id) = (new.workspace_id, session_owner.factory_id) and agent.is_default;
  end if;
  if selected_agent_id is null or selected_revision_id is null
    or (new.agent_id is not null and new.agent_id <> selected_agent_id)
    or (new.agent_prompt_revision_id is not null and new.agent_prompt_revision_id <> selected_revision_id) then
    raise exception 'Run agent must match the session implementation agent revision.' using errcode = '23514';
  end if;
  new.agent_id := selected_agent_id;
  new.agent_prompt_revision_id := selected_revision_id;
  return new;
end;
$function$;

-- internal.pin_attempt_model_routing_admission: Stage scope links the manifest to the attempt stage's decision, when it has one.
CREATE OR REPLACE FUNCTION internal.pin_attempt_model_routing_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  factory_id uuid;
  routing jsonb;
  expected_effort text;
begin
  -- Session scope links the admission decision. Stage scope links the decision
  -- of the attempt's stage, and nothing when that stage has none.
  select admission.session_id, case when admission.routing_scope = 'stage' then new.stage_id end, admission.factory_id
  into new.routing_decision_session_id, new.routing_decision_stage_id, factory_id
  from public.session_factory_admission_inputs admission
  join public.sessions owner on (owner.workspace_id, owner.factory_id, owner.id) =
    (admission.workspace_id, admission.factory_id, admission.session_id)
  where (admission.workspace_id, admission.session_id, admission.definition_revision_id, admission.definition_digest) =
    (new.workspace_id, new.session_id, new.definition_revision_id, new.definition_digest)
    and owner.execution_purpose = 'production' and owner.execute_pinned_definition
    and case when admission.routing_scope = 'stage' then exists (
        select 1 from public.session_factory_stage_routing_decisions decision
        where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number, decision.stage_id) =
          (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number, new.stage_id))
      else admission.routing_decision is not null end;
  if new.routing_decision_session_id is null then return new; end if;
  routing := internal.effective_factory_routing_execution(new.workspace_id, factory_id, new.session_id, new.stage_id);
  -- Codex replay and production both default to xhigh if the candidate omitted effort.
  expected_effort := case when routing#>>'{configuration,harness}' = 'codex'
    then coalesce(routing->>'effort', 'xhigh') end;
  if routing is not null and (
    (new.model_provider, new.model_name, new.worker_runtime, new.sandbox_provider, new.sandbox_connection_revision::text)
      is distinct from (routing#>>'{configuration,harness}', routing->>'modelName',
        routing#>>'{configuration,workerRuntime}', routing->>'sandboxProvider', routing->>'sandboxConnectionRevision')
    or new.agent_effort is distinct from expected_effort
    or internal.factory_connected_sandbox_revision(new.workspace_id, new.sandbox_provider)
      is distinct from new.sandbox_connection_revision
    or not exists (select 1 from public.agent_runs run
      join public.agent_jobs job on (job.workspace_id, job.session_id, job.id) = (run.workspace_id, run.session_id, run.agent_job_id)
      where (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.attempt_count, run.stage_id) =
        (new.workspace_id, new.session_id, new.run_id, new.job_id, new.attempt_count, new.stage_id)
      and (run.agent_id::text, run.agent_prompt_revision_id::text, job.claimed_worker_runtime) =
        (routing#>>'{implementationAgent,agentId}', routing#>>'{implementationAgent,promptRevisionId}',
          routing#>>'{configuration,workerRuntime}'))
  ) then
    raise exception 'The attempt manifest does not match the pinned routing configuration.' using errcode = '23514';
  end if;
  return new;
end;
$function$;

-- public.enqueue_session_job_with_run: The enqueued stage's runtime.
CREATE OR REPLACE FUNCTION public.enqueue_session_job_with_run(p_session_id uuid, p_workspace_id uuid, p_expected_stage_id uuid, p_requested_by_member_id uuid DEFAULT NULL::uuid, p_trigger_type agent_trigger_type DEFAULT 'assignment'::agent_trigger_type, p_agent_model_provider text DEFAULT NULL::text, p_agent_model_name text DEFAULT NULL::text, p_run_type text DEFAULT 'project'::text)
 RETURNS TABLE(job_id uuid, run_id uuid, created boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  current_session public.sessions%rowtype;
  current_stage public.pipeline_stages%rowtype;
  active_job public.agent_jobs%rowtype;
  existing_run public.agent_runs%rowtype;
  queued_job_id uuid;
  queued_run_id uuid;
  agent jsonb;
begin
  if p_run_type is null or p_run_type not in ('project', 'code') then
    raise exception 'Run type must be project or code' using errcode = '22023';
  end if;
  select * into current_session from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if not found then raise exception 'Session not found.' using errcode = 'P0002'; end if;
  if current_session.execute_pinned_definition then
    agent := internal.factory_definition_stage_agent(
      internal.pinned_session_execution_definition(current_session, p_expected_stage_id), p_expected_stage_id);
    p_agent_model_provider := agent->>'provider';
    p_agent_model_name := agent->>'model';
  end if;
  if nullif(btrim(p_agent_model_provider), '') is null
     or nullif(btrim(p_agent_model_name), '') is null then
    raise exception 'Agent provider and model must not be blank' using errcode = '23514';
  end if;
  if current_session.archived_at is not null then raise exception 'Session is archived.' using errcode = '55000'; end if;
  if current_session.current_stage_id is distinct from p_expected_stage_id then
    raise exception 'Session stage changed.' using errcode = '55000'; end if;
  if current_session.phase_status = 'approved' then raise exception 'Session is already complete.' using errcode = '55000'; end if;
  if p_requested_by_member_id is not null and not exists (
    select 1 from public.workspace_members member
    where member.id = p_requested_by_member_id and member.workspace_id = p_workspace_id
      and member.is_active and member.kind = 'human') then
    raise exception 'Requester is not an active workspace member.' using errcode = '42501';
  end if;
  select stage.* into current_stage from internal.session_execution_stages(current_session) stage
  where stage.id = current_session.current_stage_id;
  if not found then raise exception 'Session references a missing stage.' using errcode = 'P0002'; end if;
  select * into active_job from public.agent_jobs
  where session_id = p_session_id and workspace_id = p_workspace_id and status in ('queued', 'started', 'running') for update;
  if not found then
    begin
      insert into public.agent_jobs(
        workspace_id, session_id, requested_by_member_id, stage_id, stage_slug, stage_name,
        trigger_type, status, dedupe_key
      ) values (
        p_workspace_id, p_session_id, p_requested_by_member_id,
        current_stage.id, current_stage.slug, current_stage.name, p_trigger_type, 'queued',
        'session:' || p_session_id::text || ':active'
      ) returning id into queued_job_id;
    exception when unique_violation then
      select * into active_job from public.agent_jobs
      where session_id = p_session_id and workspace_id = p_workspace_id
        and status in ('queued', 'started', 'running') for update;
      if not found then raise; end if;
    end;
  end if;
  if active_job.id is null and queued_job_id is null then
    return query select null::uuid,null::uuid,false;
    return;
  end if;
  if active_job.id is not null then
    if active_job.stage_id is not null and active_job.stage_id <> current_stage.id then
      raise exception 'Session has an active job for a different stage.' using errcode = '55000'; end if;
    select * into existing_run from public.agent_runs where agent_job_id = active_job.id
      order by created_at desc, id desc limit 1;
    if existing_run.stage_id is not null and existing_run.stage_id <> current_stage.id then
      raise exception 'Session has an active job for a different stage.' using errcode = '55000'; end if;
    select * into existing_run from public.agent_runs
    where agent_job_id = active_job.id and status in ('queued', 'started', 'running')
    order by created_at desc, id desc limit 1;
    if existing_run.stage_id is not null and existing_run.stage_id <> current_stage.id then
      raise exception 'Session has an active job for a different stage.' using errcode = '55000'; end if;
    if active_job.status='queued' then perform internal.prepare_session_job_git_input(active_job.id); end if;
    return query select active_job.id, existing_run.id, false;
    return;
  end if;
  insert into public.agent_runs(
    workspace_id, session_id, agent_job_id, triggered_by_member_id,
    stage_id, stage_slug, stage_name, run_type, model_provider, model_name, status
  ) values (
    p_workspace_id, p_session_id, queued_job_id, p_requested_by_member_id,
    current_stage.id, current_stage.slug, current_stage.name, p_run_type,
    btrim(p_agent_model_provider), btrim(p_agent_model_name), 'queued'
  ) returning id into queued_run_id;
  perform internal.prepare_session_job_git_input(queued_job_id);
  return query select queued_job_id, queued_run_id, true;
end;
$function$;

-- internal.approve_session_stage_before_execution_budget: Approval stamps the next stage's runtime.
CREATE OR REPLACE FUNCTION internal.approve_session_stage_before_execution_budget(target_session_id uuid, expected_workspace_id uuid, expected_stage_id uuid, expected_artifact_id uuid, expected_version integer, approver_member_id uuid, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_expected_review_revision bigint DEFAULT NULL::bigint)
 RETURNS TABLE(id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text, phase_status pipeline_phase_status, workspace_id uuid, linear_issue_url text, archived_at timestamp with time zone, current_artifact_version integer, rejection_count integer, job_id uuid, run_id uuid, job_created boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
      archived_at = case when s.linear_issue_id is null or not exists (
        select 1 from public.workspace_linear_routing routing
        where routing.workspace_id = expected_workspace_id and routing.land_stage_slug is null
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
$function$;

-- internal.reject_session_stage: Rejection stamps the reviewed (current) stage's runtime.
CREATE OR REPLACE FUNCTION internal.reject_session_stage(p_session_id uuid, p_workspace_id uuid, p_artifact_version integer, p_feedback_text text, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_requested_by_member_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(session_id uuid, workspace_id uuid, current_stage_id uuid, current_artifact_version integer, phase_status pipeline_phase_status, rejection_count integer, archived_at timestamp with time zone, job_id uuid, run_id uuid, job_created boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  locked_session public.sessions%rowtype;
  reviewed_stage public.pipeline_stages%rowtype;
  active_dedupe_key text;
  created_job_id uuid;
  created_run_id uuid;
  adopted_run_status public.agent_run_status;
  adopted_existing_job boolean := false;
  agent jsonb;
begin
  if nullif(btrim(p_feedback_text), '') is null then
    raise exception 'Feedback is required' using errcode = '23514';
  end if;


  if p_run_type is null or p_run_type not in ('project', 'code') then
    raise exception 'Run type must be project or code' using errcode = '22023';
  end if;

  -- Hold the session row for the rest of the transaction. Approval's guarded
  -- update and any second rejection block here and re-check the phase after
  -- this transaction commits.
  select s.*
  into locked_session
  from public.sessions s
  where s.id = p_session_id
    and s.workspace_id = p_workspace_id
  for no key update;

  if not found then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  if locked_session.execute_pinned_definition then
    agent := internal.factory_definition_stage_agent(
      internal.pinned_session_execution_definition(locked_session, locked_session.current_stage_id),
      locked_session.current_stage_id);
    p_agent_model_provider := agent->>'provider';
    p_agent_model_name := agent->>'model';
  end if;
  if nullif(btrim(p_agent_model_provider), '') is null
     or nullif(btrim(p_agent_model_name), '') is null then
    raise exception 'Agent provider and model must not be blank' using errcode = '23514';
  end if;

  if locked_session.archived_at is not null then
    raise exception 'Session is archived.' using errcode = '55000';
  end if;

  if locked_session.phase_status <> 'awaiting_review' then
    raise exception 'Session is not awaiting review.' using errcode = '55000';
  end if;

  if locked_session.current_artifact_version <> p_artifact_version then
    raise exception 'Version mismatch: a newer version exists.' using errcode = '55000';
  end if;

  if p_requested_by_member_id is not null
     and not exists (
       select 1
       from public.workspace_members wm
       where wm.id = p_requested_by_member_id
         and wm.workspace_id = p_workspace_id
         and wm.is_active = true
     ) then
    raise exception 'Reviewer is not an active member of workspace %', p_workspace_id
      using errcode = '42501';
  end if;

  select ps.*
  into reviewed_stage
  from internal.session_execution_stages(locked_session) ps
  where ps.id = locked_session.current_stage_id;

  if not found then
    raise exception 'Session references a missing stage.' using errcode = 'P0002';
  end if;

  -- Feedback is keyed on the immutable stage id plus the reviewed version so a
  -- stage rename between generation and review cannot orphan it. Now that the
  -- rejection is atomic, an existing row can only come from a pre-RPC partial
  -- rejection (feedback landed, enqueue failed); the feedback that actually
  -- triggers the rerun replaces it so the prompt's {{attempt.feedback}} and
  -- the review history agree.
  insert into public.session_artifact_feedback (
    workspace_id,
    session_id,
    stage_id,
    stage_slug,
    target_version,
    feedback_text
  )
  values (
    p_workspace_id,
    p_session_id,
    reviewed_stage.id,
    reviewed_stage.slug,
    p_artifact_version,
    p_feedback_text
  )
  on conflict on constraint session_artifact_feedback_unique_target
  do update set feedback_text = excluded.feedback_text;

  active_dedupe_key := 'session:' || p_session_id::text || ':active';

  begin
    insert into public.agent_jobs as queued_job (
      workspace_id,
      session_id,
      requested_by_member_id,
      stage_id,
      stage_slug,
      stage_name,
      trigger_type,
      status,
      dedupe_key
    )
    values (
      p_workspace_id,
      p_session_id,
      p_requested_by_member_id,
      reviewed_stage.id,
      reviewed_stage.slug,
      reviewed_stage.name,
      'comment_retry',
      'queued',
      active_dedupe_key
    )
    returning queued_job.id into created_job_id;
  exception
    when unique_violation then
      -- The per-session active-job index already holds an active job for this
      -- session (for example a manual retry that raced the review). Adopt it:
      -- the feedback recorded above is what its rerun will read. Losing the
      -- adopted job between the violation and this lookup re-raises so the
      -- caller sees the conflict instead of a phantom job id.
      select existing_job.id
      into created_job_id
      from public.agent_jobs existing_job
      where existing_job.workspace_id = p_workspace_id
        and existing_job.session_id = p_session_id
        and existing_job.status in ('queued', 'started', 'running')
      order by existing_job.created_at desc
      limit 1;

      if created_job_id is null then
        raise;
      end if;

      adopted_existing_job := true;
  end;

  if adopted_existing_job then
    select existing_run.id, existing_run.status
    into created_run_id, adopted_run_status
    from public.agent_runs existing_run
    where existing_run.agent_job_id = created_job_id
      and existing_run.status in ('queued', 'started', 'running')
    order by existing_run.created_at desc
    limit 1;

    -- Adopt only a queued rerun (manual retry that raced review). A started
    -- or running run is the generation that just published — adopting it
    -- lets that worker mark the run/job successful while the session stays
    -- `rejected` with no work to apply the feedback. A missing live run is
    -- the success-run / still-running-job crash cut.
    if created_run_id is null or adopted_run_status is distinct from 'queued' then
      if created_run_id is not null then
        update public.agent_runs existing_run
        set status = 'canceled',
            finished_at = coalesce(existing_run.finished_at, now())
        where existing_run.id = created_run_id
          and existing_run.status in ('queued', 'started', 'running');
      end if;

      if created_run_id is not null
         or exists (
           select 1
           from public.agent_runs existing_run
           where existing_run.agent_job_id = created_job_id
             and existing_run.status = 'success'
         )
      then
        update public.agent_jobs existing_job
        set status = 'success',
            finished_at = coalesce(existing_job.finished_at, now())
        where existing_job.id = created_job_id
          and existing_job.status in ('queued', 'started', 'running');
      else
        update public.agent_jobs existing_job
        set status = 'error',
            finished_at = coalesce(existing_job.finished_at, now()),
            last_error = coalesce(
              existing_job.last_error,
              'Rejected while the active job had no live run.'
            )
        where existing_job.id = created_job_id
          and existing_job.status in ('queued', 'started', 'running');
      end if;

      adopted_existing_job := false;
      created_run_id := null;

      insert into public.agent_jobs as replacement_job (
        workspace_id,
        session_id,
        requested_by_member_id,
        stage_id,
        stage_slug,
        stage_name,
        trigger_type,
        status,
        dedupe_key
      )
      values (
        p_workspace_id,
        p_session_id,
        p_requested_by_member_id,
        reviewed_stage.id,
        reviewed_stage.slug,
        reviewed_stage.name,
        'comment_retry',
        'queued',
        active_dedupe_key
      )
      returning replacement_job.id into created_job_id;
    end if;
  end if;

  if not adopted_existing_job then
    insert into public.agent_runs as queued_run (
      workspace_id,
      session_id,
      agent_job_id,
      triggered_by_member_id,
      stage_id,
      stage_slug,
      stage_name,
      run_type,
      model_provider,
      model_name,
      status
    )
    values (
      p_workspace_id,
      p_session_id,
      created_job_id,
      p_requested_by_member_id,
      reviewed_stage.id,
      reviewed_stage.slug,
      reviewed_stage.name,
      p_run_type,
      btrim(p_agent_model_provider),
      btrim(p_agent_model_name),
      'queued'
    )
    returning queued_run.id into created_run_id;
  end if;

  update public.sessions s
  set phase_status = 'rejected',
      rejection_count = s.rejection_count + 1
  where s.id = p_session_id;

  return query
  select
    s.id,
    s.workspace_id,
    s.current_stage_id,
    s.current_artifact_version,
    s.phase_status,
    s.rejection_count,
    s.archived_at,
    created_job_id,
    created_run_id,
    not adopted_existing_job
  from public.sessions s
  where s.id = p_session_id;
end;
$function$;

-- public.resolve_factory_run_credential: The run stage's pinned definition.
CREATE OR REPLACE FUNCTION public.resolve_factory_run_credential(p_workspace_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS TABLE(encrypted_value text, binding_id uuid, binding_version bigint, material_revision bigint, service_principal_id uuid, agent_provider text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  control internal.git_continuity_release_control;
  owner public.sessions;
  job public.agent_jobs;
  run public.agent_runs;
  admission public.session_factory_admission_inputs;
  binding public.factory_secret_bindings;
  source public.workspace_secrets;
  receipt public.factory_run_credential_receipts;
  definition jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_attempt_count is null or p_attempt_count <= 0 then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;
  select * into strict control from internal.git_continuity_release_control where singleton for share;
  perform 1 from public.workspaces workspace
    where workspace.id = p_workspace_id and workspace.deletion_requested_at is null for share;
  if not found then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;
  select session.* into owner from public.sessions session
  join public.agent_jobs queued on (queued.workspace_id, queued.session_id) = (session.workspace_id, session.id)
  where queued.id = p_job_id and session.workspace_id = p_workspace_id
  for no key update of session;
  if not found or owner.archived_at is not null or owner.phase_status is distinct from 'in_progress'
    or not owner.execute_pinned_definition then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;

  -- Keep the attempt-start lock order (release, workspace, session, grant, job, run).
  perform internal.recheck_session_execution_grant(owner);
  select * into job from public.agent_jobs queued where queued.id = p_job_id for update;
  if not found or (job.workspace_id, job.session_id) is distinct from (owner.workspace_id, owner.id)
    or job.status not in ('started', 'running') or job.attempt_count is distinct from p_attempt_count
    or job.stage_id is null or job.stage_id is distinct from owner.current_stage_id then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;
  if owner.pipeline_id is not null and (not control.enabled
    or job.git_continuity_release_revision is distinct from control.revision
    or not exists (select 1 from public.session_git_continuity_enrollments enrollment
      where (enrollment.session_id, enrollment.workspace_id) = (owner.id, owner.workspace_id))) then
    raise exception 'Git continuity admission is paused or requires a fresh session.' using errcode = 'P499P';
  end if;
  select * into run from public.agent_runs active where active.id = p_run_id for update;
  if not found or run.status is distinct from 'running'
    or (run.workspace_id, run.session_id, run.agent_job_id, run.attempt_count, run.stage_id)
      is distinct from (owner.workspace_id, owner.id, job.id, p_attempt_count, job.stage_id)
    or not exists (select 1 from public.session_attempt_manifests manifest
      where (manifest.workspace_id, manifest.session_id, manifest.job_id, manifest.run_id, manifest.attempt_count) =
        (owner.workspace_id, owner.id, job.id, run.id, p_attempt_count)
        and manifest.credential_owner_member_id is null) then
    raise exception 'The worker does not own a current credential resolution attempt.' using errcode = '42501';
  end if;

  select * into admission from public.session_factory_admission_inputs input
  where (input.workspace_id, input.factory_id, input.session_id, input.definition_revision_id) =
    (owner.workspace_id, owner.factory_id, owner.id, owner.factory_definition_revision_id);
  if not found or admission.execution_grant_id is null or admission.credential_owner_service_principal_id is null then
    raise exception 'The service credential authority is unavailable.' using errcode = '42501';
  end if;
  definition := internal.pinned_session_execution_definition(owner, run.stage_id);
  binding := internal.lock_definition_credential_binding(
    owner.workspace_id, owner.factory_id, definition, admission.execution_grant_id,
    admission.credential_owner_service_principal_id);
  if (binding.factory_agent_id, binding.agent_provider, binding.agent_provider,
      internal.factory_definition_stage_agent(definition, run.stage_id)->>'model')
    is distinct from (run.agent_id, run.model_provider,
      internal.factory_definition_stage_agent(definition, run.stage_id)->>'provider', run.model_name) then
    raise exception 'The service credential authority is unavailable.' using errcode = '42501';
  end if;
  select * into strict source from public.workspace_secrets material
  where (material.workspace_id, material.id) = (binding.workspace_id, binding.workspace_secret_id);

  select * into receipt from public.factory_run_credential_receipts evidence where evidence.run_id = run.id;
  if found then
    if (receipt.workspace_id, receipt.factory_id, receipt.session_id, receipt.job_id, receipt.attempt_count,
        receipt.binding_id, receipt.binding_version, receipt.material_revision, receipt.service_principal_id, receipt.agent_provider)
      is distinct from
        (owner.workspace_id, owner.factory_id, owner.id, job.id, p_attempt_count, binding.id, binding.version,
          source.material_revision, binding.service_principal_id, binding.agent_provider) then
      raise exception 'The resolved credential changed within this attempt. Start a new attempt.' using errcode = 'PT409';
    end if;
  else
    insert into public.factory_run_credential_receipts(
      run_id, workspace_id, factory_id, session_id, job_id, attempt_count,
      binding_id, binding_version, material_revision, service_principal_id, agent_provider
    ) values (
      run.id, owner.workspace_id, owner.factory_id, owner.id, job.id, p_attempt_count,
      binding.id, binding.version, source.material_revision, binding.service_principal_id, binding.agent_provider
    );
  end if;
  return query select source.encrypted_value, binding.id, binding.version, source.material_revision,
    binding.service_principal_id, binding.agent_provider;
end;
$function$;

-- public.resolve_factory_run_mcp_credentials: Stage scope checks the run against its stage's effective runtime.
CREATE OR REPLACE FUNCTION public.resolve_factory_run_mcp_credentials(p_workspace_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS TABLE(tool_revision_id uuid, binding_id uuid, material_revision bigint, encrypted_value text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  control internal.git_continuity_release_control;
  owner public.sessions;
  job public.agent_jobs;
  run public.agent_runs;
  admission public.session_factory_admission_inputs;
  attempt public.session_attempt_manifests;
  definition jsonb;
  stage_agent jsonb;
  mcp_manifest jsonb;
  server_entry jsonb;
  revision_id uuid;
  secret_binding_id uuid;
  material public.workspace_secrets;
  prior internal.factory_run_mcp_material_pins;
  unavailable constant text := 'The worker does not own a current scoped MCP attempt.';
begin
  perform internal.assert_checkpoint_publication_service();
  if p_attempt_count is null or p_attempt_count <= 0 then
    raise exception '%', unavailable using errcode = '42501';
  end if;

  -- Match attempt-start and provider credential release lock order.
  select * into strict control from internal.git_continuity_release_control where singleton for share;
  perform 1 from public.workspaces workspace
    where workspace.id = p_workspace_id and workspace.deletion_requested_at is null for share;
  if not found then raise exception '%', unavailable using errcode = '42501'; end if;

  select session.* into owner from public.sessions session
  join public.agent_jobs queued on (queued.workspace_id, queued.session_id) = (session.workspace_id, session.id)
  where queued.id = p_job_id and session.workspace_id = p_workspace_id
  for no key update of session;
  if not found or owner.archived_at is not null or owner.phase_status is distinct from 'in_progress'
    or not owner.execute_pinned_definition then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  -- Rechecks the grant, factory, invoker, tool revisions and scoped secret
  -- bindings. The factory and exact source row locks survive to RPC commit.
  perform internal.recheck_session_execution_grant(owner);

  select * into job from public.agent_jobs queued where queued.id = p_job_id for update;
  if not found or (job.workspace_id, job.session_id) is distinct from (owner.workspace_id, owner.id)
    or job.status not in ('started', 'running') or job.attempt_count is distinct from p_attempt_count
    or job.stage_id is null or job.stage_id is distinct from owner.current_stage_id then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  if owner.pipeline_id is not null and (not control.enabled
    or job.git_continuity_release_revision is distinct from control.revision
    or not exists (select 1 from public.session_git_continuity_enrollments enrollment
      where (enrollment.session_id, enrollment.workspace_id) = (owner.id, owner.workspace_id))) then
    raise exception 'Git continuity admission is paused or requires a fresh session.' using errcode = 'P499P';
  end if;
  select * into run from public.agent_runs active where active.id = p_run_id for update;
  if not found or run.status is distinct from 'running'
    or run.model_provider not in ('codex', 'claude-code', 'opencode')
    or (run.workspace_id, run.session_id, run.agent_job_id, run.attempt_count, run.stage_id)
      is distinct from (owner.workspace_id, owner.id, job.id, p_attempt_count, job.stage_id) then
    raise exception '%', unavailable using errcode = '42501';
  end if;

  select * into admission from public.session_factory_admission_inputs input
  where (input.workspace_id, input.factory_id, input.session_id, input.definition_revision_id) =
    (owner.workspace_id, owner.factory_id, owner.id, owner.factory_definition_revision_id);
  if not found or admission.execution_grant_id is null or admission.credential_owner_service_principal_id is null then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  select * into attempt from public.session_attempt_manifests evidence where evidence.run_id = run.id;
  if not found or attempt.definition_provenance is distinct from 'pinned'
    or attempt.credential_owner_member_id is not null
    or (attempt.workspace_id, attempt.session_id, attempt.job_id, attempt.stage_id, attempt.attempt_count,
        attempt.definition_revision_id, attempt.definition_digest, attempt.model_provider, attempt.model_name)
      is distinct from (owner.workspace_id, owner.id, job.id, job.stage_id, p_attempt_count,
        admission.definition_revision_id, admission.definition_digest, run.model_provider, run.model_name) then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  select revision.definition_json::jsonb into definition from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (owner.workspace_id, owner.factory_id, attempt.definition_revision_id, attempt.definition_digest);
  mcp_manifest := definition->'mcpManifest';
  -- Stage scope: the run stage's effective runtime (routing, stage, definition).
  stage_agent := case when admission.routing_scope is distinct from 'stage'
      then internal.factory_definition_stage_agent(definition, run.stage_id)
    when mcp_manifest is not null then internal.session_stage_runtime(owner, run.stage_id) end;
  if mcp_manifest is null or to_jsonb(attempt.definition_tool_ids) is distinct from definition->'toolIds'
    or (mcp_manifest->>'agentId', stage_agent->>'provider', stage_agent->>'model')
      is distinct from (run.agent_id::text, run.model_provider, run.model_name) then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  -- The CLI credential is read first. Recheck its current binding before the
  -- last credential RPC authorizes launch, including for public MCP servers.
  perform internal.lock_definition_credential_binding(owner.workspace_id, owner.factory_id, definition,
    admission.execution_grant_id, admission.credential_owner_service_principal_id);

  for server_entry in select value from jsonb_array_elements(mcp_manifest->'servers') with ordinality as server(value, position)
      where value#>>'{auth,kind}' = 'bearer' order by position loop
    revision_id := (server_entry->>'toolRevisionId')::uuid;
    secret_binding_id := (server_entry#>>'{auth,secretBindingId}')::uuid;
    select source.* into material from public.factory_mcp_secret_bindings binding
    join public.workspace_secrets source on (source.workspace_id, source.id) = (binding.workspace_id, binding.workspace_secret_id)
    where (binding.workspace_id, binding.factory_id, binding.id, binding.execution_grant_id,
        binding.service_principal_id, binding.factory_agent_id, binding.tool_revision_id) =
      (owner.workspace_id, owner.factory_id, secret_binding_id, admission.execution_grant_id,
        admission.credential_owner_service_principal_id, run.agent_id, revision_id)
      and binding.revoked_at is null;
    if not found then raise exception '%', unavailable using errcode = '42501'; end if;

    select pin.* into prior from internal.factory_run_mcp_material_pins pin
      where pin.run_id = run.id and pin.tool_revision_id = revision_id;
    if found then
      if (prior.workspace_id, prior.session_id, prior.binding_id, prior.material_revision) is distinct from
        (owner.workspace_id, owner.id, secret_binding_id, material.material_revision) then
        raise exception 'The resolved MCP credential changed within this attempt. Start a new attempt.' using errcode = 'PT409';
      end if;
    else
      insert into internal.factory_run_mcp_material_pins(
        run_id, workspace_id, session_id, tool_revision_id, binding_id, material_revision
      ) values (run.id, owner.workspace_id, owner.id, revision_id, secret_binding_id, material.material_revision);
    end if;
    tool_revision_id := revision_id;
    binding_id := secret_binding_id;
    material_revision := material.material_revision;
    encrypted_value := material.encrypted_value;
    return next;
  end loop;
end;
$function$;
