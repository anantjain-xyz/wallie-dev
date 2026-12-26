-- Migration: skip_full_workspaces_in_job_claim
--
-- `claim_next_agent_job` visits the ready queued jobs in claim order. For every
-- job of a workspace already at its concurrency limit it repeated the row locks,
-- the settings lookup and a count of running jobs that reads the workspace's whole
-- active queue, so a backlog of N jobs in one full workspace cost about N x N
-- reads. With several thousand queued jobs a claim took seconds and could reach
-- the 8 s statement timeout, and then no job queued behind that backlog started.
--
-- The claim now remembers a workspace it found full and skips that workspace's
-- remaining jobs in the same call, without locking them. The call already holds
-- the workspace's advisory lock, so no other claim can fill or reorder the
-- workspace meanwhile. If a job finishes or the limit is raised during the call,
-- the next poll uses the slot. Claim order, limits and the slot kept free from
-- benchmarks are unchanged, and so is the rest of the body.

set lock_timeout = '5s';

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
  full_workspaces uuid[] := '{}';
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
    -- A full workspace blocks all of its queued jobs, so check it once per call.
    if candidate.workspace_id = any(full_workspaces) then continue; end if;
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
    else
      select active_provider into selected_provider
      from public.workspace_sandbox_settings where workspace_id = candidate.workspace_id;
      selected_provider := coalesce(selected_provider, 'vercel');
    end if;

    -- The limit is a workspace setting. A pinned revision's
    -- agent.concurrencyLimit is historical and no longer read.
    select value_json::integer into configured_limit
    from public.workspace_agent_config
    where workspace_id = candidate.workspace_id
      and key = 'concurrency_limit'
      and jsonb_typeof(value_json) = 'number';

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
    if running_count >= effective_limit then
      full_workspaces := full_workspaces || candidate.workspace_id;
      continue;
    end if;
    if session_owner.execution_purpose = 'benchmark' then
      if effective_limit > 1 and running_count >= effective_limit - 1 then continue; end if;

      -- Ready production work in the workspace drains before another
      -- benchmark claim.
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
