-- Migration: factory_trial_timeout_and_list_orders
--
-- Factory reads and writes did not do what the page says:
--
-- * `internal.start_factory_benchmark_trial` cut every trial at 180 seconds. An
--   experiment accepts and records a timeout of up to 30 minutes, so a longer
--   one was ignored and the trial was recorded as timed out at the longer value.
--   The frozen timeout now sets the deadline. The dispatch deadline and the
--   session execution budget still apply, and `deadline_at` keeps the result.
--   Trials without a frozen timeout keep 180 seconds. The runners bound their
--   own work by `deadline_at`; an app version from before this change still
--   stops at 180 seconds, so the two can be deployed in either order.
-- * `public.pinned_job_recovery_settings` gave every benchmark job a 180 second
--   stall timeout and no retry. A trial reports no activity while its agent
--   runs, so a short gap in the worker heartbeat would end a longer healthy
--   trial for good. The stall timeout now covers the time the run was given.
--   180 seconds stays the minimum, and the value for a job whose trial has not
--   started.
-- * `public.read_factory_benchmark_trial_evidence` reported the frozen timeout
--   even when the run was given less. It now reports the time the run was given,
--   which also corrects trials that the 180 second limit already cut.
-- * `public.list_factory_flow_evidence` paged workflow intervals oldest first
--   while the evidence page promises the newest first. Intervals now page from
--   the newest. Delivery metrics keep their order, and the cursor its shape.
-- * `internal.factory_benchmark_comparison_projection` ordered trials by
--   configuration with tasks mixed inside. It now orders them by task, then
--   configuration, then repeat, as the trials table says. New exports use the
--   same order; an export that was already captured keeps its own.
--
-- The definitions are otherwise unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.start_factory_benchmark_trial(p_job_id uuid, p_attempt_count integer, p_deadline_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS factory_benchmark_trials
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  owner public.sessions;
  budget record;
  started_run_id uuid;
  run_started_at timestamptz;
  effective_deadline timestamptz;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_attempt_count is distinct from 1 then return null; end if;
  select * into trial from public.factory_benchmark_trials t where t.job_id = p_job_id;
  if not found then return null; end if;
  perform internal.assert_workspace_accepts_work(trial.workspace_id);
  trial := internal.lock_factory_benchmark_trial(trial.id, p_job_id);
  if trial.id is null or not exists (
    select 1 from public.agent_jobs job where job.id = trial.job_id
      and job.attempt_count = p_attempt_count and job.status in ('started','running')
  ) then return null; end if;
  if trial.status <> 'queued' then return null; end if;
  select * into strict owner from public.sessions where id = trial.session_id;
  -- A frozen trial runs for the timeout its experiment recorded. A trial that
  -- was admitted outside an experiment has none and keeps the 180 s bound.
  effective_deadline := least(
    p_deadline_at, clock_timestamp() + coalesce(
      (select frozen.timeout_ms from public.factory_benchmark_experiment_trials frozen
        where frozen.trial_id = trial.id), 180000) * interval '1 millisecond',
    (select dispatch.deadline_at from public.worker_dispatches dispatch
      where (dispatch.job_id, dispatch.attempt_count) = (p_job_id, p_attempt_count))
  );
  select * into budget from public.get_session_execution_budget(owner.id);
  if not found or budget.exhaustion_code is not null
    or (owner.execution_policy_revision_id is not null and budget.remaining_execution_ms is null)
    or coalesce(budget.remaining_execution_ms <= 0, false) then
    perform public.fail_session_job_attempt(p_job_id, p_attempt_count,
      'Benchmark trial execution budget unavailable.', false, 0);
    return null;
  end if;
  if effective_deadline <= clock_timestamp() then
    perform public.fail_session_job_attempt(p_job_id, p_attempt_count,
      'Benchmark trial deadline elapsed before start.', false, 0);
    return null;
  end if;

  started_run_id := internal.start_session_job_attempt_before_release(
    p_job_id, p_attempt_count, owner.current_stage_id, 0, 'benchmark', trial.runner_revision, 'project'
  );
  if started_run_id is distinct from trial.run_id then
    raise exception 'The isolated claim did not match the admitted run.' using errcode = 'PT409';
  end if;
  -- The shared budget charges time from the run's stored start, including
  -- sandbox setup. The pre-run balance includes any prior elapsed usage.
  select started_at into strict run_started_at from public.agent_runs where id = started_run_id;
  effective_deadline := least(effective_deadline,
    run_started_at + budget.remaining_execution_ms * interval '1 millisecond');
  if effective_deadline <= clock_timestamp() then
    perform public.fail_session_job_attempt(p_job_id, p_attempt_count,
      'Benchmark trial deadline elapsed before start.', false, 0, started_run_id);
    return null;
  end if;
  update public.factory_benchmark_trials t
  set status = 'running', attempt_count = p_attempt_count, deadline_at = effective_deadline
  where t.id = trial.id returning * into trial;
  return trial;
end;
$function$;

create or replace view public.pinned_job_recovery_settings with (security_invoker = true) as
select job.id as job_id,
  case when owner.execution_purpose = 'benchmark'
    -- greatest() ignores the null of a trial that has not started.
    then greatest(180000, ceil(extract(epoch from trial.deadline_at - run.started_at) * 1000)::integer)
    else (recipe.definition #>> '{agent,stallTimeoutMs}')::integer
  end as stall_timeout_ms,
  case when owner.execution_purpose = 'benchmark' then 0
    else (recipe.definition #>> '{agent,maxRetries}')::integer
  end as max_retries
from public.agent_jobs job
join public.sessions owner on owner.workspace_id = job.workspace_id and owner.id = job.session_id
left join public.factory_benchmark_trials trial on trial.job_id = job.id
left join public.agent_runs run on run.id = trial.run_id
cross join lateral (select internal.pinned_session_execution_definition(owner.*) as definition) recipe
where owner.execute_pinned_definition or owner.execution_purpose = 'benchmark';

CREATE OR REPLACE FUNCTION public.read_factory_benchmark_trial_evidence(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_trial_id uuid, p_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  actor_member_id uuid;
  cell record;
  facts record;
  pin public.factory_benchmark_task_inputs;
  source_match record;
  source_run public.agent_runs;
  source_checkpoint public.session_git_checkpoints;
  source_plan public.session_validation_plans;
  output_run public.agent_runs;
  output_result public.factory_benchmark_trial_results;
  output_plan public.session_validation_plans;
  delta internal.factory_benchmark_trial_diffs;
  source_availability text := 'unavailable';
  output_availability text := 'unavailable';
  withheld boolean := false;
begin
  perform internal.assert_checkpoint_publication_service();
  actor_member_id := internal.factory_benchmark_comparison_manager(p_workspace_id,p_factory_id,p_actor_user_id);
  if actor_member_id is null then raise exception 'Benchmark evidence is unavailable.' using errcode = '42501'; end if;

  select frozen as identity,task as revision,source_task.source_run_id,source_task.source_session_id,candidate as configuration,
    suite.suite_id,suite.id as suite_revision_id,suite.revision_number as suite_revision_number,suite.name as suite_name,
    experiment.policy_revision_id,experiment.policy_digest
  into cell from public.factory_benchmark_experiment_trials frozen
  join public.factory_benchmark_experiments experiment on (experiment.workspace_id,experiment.factory_id,experiment.id) =
    (frozen.workspace_id,frozen.factory_id,frozen.experiment_id)
  join public.factory_benchmark_suite_revisions suite on (suite.workspace_id,suite.factory_id,suite.id) =
    (experiment.workspace_id,experiment.factory_id,experiment.suite_revision_id)
  join public.factory_benchmark_task_revisions task on (task.workspace_id,task.factory_id,task.task_id,task.id) =
    (frozen.workspace_id,frozen.factory_id,frozen.task_id,frozen.task_revision_id)
  join public.factory_benchmark_tasks source_task on (source_task.workspace_id,source_task.factory_id,source_task.id) =
    (task.workspace_id,task.factory_id,task.task_id)
  join public.factory_benchmark_experiment_candidates candidate on (candidate.workspace_id,candidate.factory_id,
      candidate.experiment_id,candidate.candidate_key) =
    (frozen.workspace_id,frozen.factory_id,frozen.experiment_id,frozen.candidate_key)
  where (frozen.workspace_id,frozen.factory_id,frozen.experiment_id,frozen.trial_id) =
    (p_workspace_id,p_factory_id,p_experiment_id,p_trial_id);
  if not found then raise exception 'Benchmark trial is unavailable.' using errcode = 'P0002'; end if;

  select input.* into pin from public.factory_benchmark_task_inputs input
  where (input.workspace_id,input.factory_id,input.task_id,input.source_session_id,input.source_run_id) =
    (p_workspace_id,p_factory_id,(cell.identity).task_id,cell.source_session_id,cell.source_run_id);
  begin
    select owner as session,run as attempt into source_match
    from public.sessions owner join public.agent_runs run on (run.workspace_id,run.session_id,run.id,run.agent_job_id,run.attempt_count) =
      (pin.workspace_id,pin.source_session_id,pin.source_run_id,pin.source_job_id,pin.source_attempt_count)
    where (owner.workspace_id,owner.factory_id,owner.id,owner.factory_definition_revision_id) =
      (pin.workspace_id,pin.factory_id,pin.source_session_id,pin.definition_revision_id)
      and owner.execution_purpose = 'production' and run.status in ('success','error','canceled') and run.finished_at is not null
    for share of owner,run nowait;
    if found then
      if exists (select 1 from public.session_retained_content_erasures erased
        where (erased.workspace_id,erased.factory_id,erased.session_id) = (p_workspace_id,p_factory_id,pin.source_session_id))
        or not internal.can_read_factory_benchmark_source(source_match.session)
      then
        source_availability := 'withheld';
      else
        source_availability := 'available';
        source_run := source_match.attempt;
        select checkpoint.* into source_checkpoint from public.session_git_checkpoints checkpoint
        where (checkpoint.workspace_id,checkpoint.session_id,checkpoint.run_id,checkpoint.job_id,checkpoint.attempt_count,checkpoint.repository_id) =
          (p_workspace_id,pin.source_session_id,pin.source_run_id,pin.source_job_id,pin.source_attempt_count,pin.repository_id);
        select plan.* into source_plan from public.session_validation_plans plan
        where (plan.workspace_id,plan.session_id,plan.run_id,plan.job_id,plan.attempt_count,plan.repository_id,plan.commit_sha) =
          (p_workspace_id,pin.source_session_id,pin.source_run_id,pin.source_job_id,pin.source_attempt_count,pin.repository_id,source_checkpoint.output_sha);
      end if;
    end if;
  exception when lock_not_available then
    source_availability := 'unavailable';
  end;

  -- Resolve the public disposition and exact evidence in one statement snapshot.
  select disposition,reason,admitted,started,fact.started_at,fact.deadline_at,run as attempted_run,result as adopted_result,
    (output_session.id is not null and erased.session_id is not null) as output_erased
  into facts from internal.factory_benchmark_comparison_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,statement_timestamp()) fact
  left join public.factory_benchmark_trials trial on (trial.workspace_id,trial.factory_id,trial.id,trial.run_id) =
    (p_workspace_id,p_factory_id,fact.trial_id,fact.run_id)
  left join public.sessions output_session on (output_session.workspace_id,output_session.factory_id,output_session.id) =
    (trial.workspace_id,trial.factory_id,trial.session_id) and output_session.execution_purpose = 'benchmark'
  left join public.agent_runs run on (run.workspace_id,run.session_id,run.agent_job_id,run.id,run.attempt_count) =
    (trial.workspace_id,output_session.id,trial.job_id,trial.run_id,trial.attempt_count) and run.started_at is not null
  left join public.factory_benchmark_trial_results result on (result.workspace_id,result.factory_id,result.trial_id,result.run_id) =
    (trial.workspace_id,trial.factory_id,trial.id,run.id) and run.status = 'success' and trial.status = 'success'
    and result.input_commit_sha = pin.checkout_sha
  left join public.session_retained_content_erasures erased on (erased.workspace_id,erased.factory_id,erased.session_id) =
    (output_session.workspace_id,output_session.factory_id,output_session.id)
  where fact.trial_id = p_trial_id;

  withheld := source_availability = 'withheld' or coalesce(facts.output_erased,false);
  if withheld then
    output_availability := 'withheld';
  elsif source_availability = 'available' then
    output_run := facts.attempted_run;
    output_result := facts.adopted_result;
    if output_result.trial_id is not null then
      output_availability := 'available';
      select plan.* into output_plan from public.session_validation_plans plan
      where (plan.workspace_id,plan.session_id,plan.run_id,plan.job_id,plan.attempt_count,plan.repository_id,
          plan.commit_sha,plan.validation_tree_sha) =
        (p_workspace_id,output_run.session_id,output_run.id,output_run.agent_job_id,output_run.attempt_count,pin.repository_id,
          output_result.output_commit_sha,output_result.output_tree_sha);
      select staged.* into delta from internal.factory_benchmark_trial_diffs staged
      where (staged.workspace_id,staged.factory_id,staged.trial_id,staged.job_id,staged.run_id,staged.attempt_count,
          staged.input_commit_sha,staged.input_tree_sha,staged.output_commit_sha,staged.output_tree_sha) =
        (p_workspace_id,p_factory_id,p_trial_id,output_run.agent_job_id,output_run.id,output_run.attempt_count,
          output_result.input_commit_sha,output_result.input_tree_sha,output_result.output_commit_sha,output_result.output_tree_sha);
    end if;
  end if;
  if internal.factory_benchmark_comparison_manager(p_workspace_id,p_factory_id,p_actor_user_id) is distinct from actor_member_id
  then raise exception 'Benchmark evidence is unavailable.' using errcode = '42501'; end if;

  return jsonb_build_object('workspaceId',p_workspace_id,'factoryId',p_factory_id,'experimentId',p_experiment_id,
    'suite',jsonb_build_object('id',cell.suite_id,'revisionId',cell.suite_revision_id,'revisionNumber',cell.suite_revision_number,'name',cell.suite_name),
    'trial',jsonb_build_object('id',p_trial_id,'repetition',(cell.identity).repetition,'seed',(cell.identity).seed,
      -- The time the run was given. It equals the frozen timeout unless the
      -- dispatch deadline, the execution budget or an older 180 s limit was earlier.
      'timeoutMs',case when facts.deadline_at <= facts.started_at + ((cell.identity).timeout_ms - 1000) * interval '1 millisecond'
        then greatest(1,round(extract(epoch from facts.deadline_at - facts.started_at)))::integer * 1000
        else (cell.identity).timeout_ms end,
      'eligibility',(cell.identity).replay_eligibility,'eligibilityReason',(cell.identity).eligibility_reason,
      'status',facts.disposition,'reason',facts.reason,'admitted',facts.admitted,'started',facts.started),
    'task',jsonb_build_object('id',(cell.revision).task_id,'revisionId',(cell.revision).id,'revisionNumber',(cell.revision).revision_number,
      'name',(cell.revision).name,'acceptanceCriteria',case when source_availability = 'available'
        then left((cell.revision).acceptance_criteria,20000) end,
      'acceptanceTruncated',source_availability = 'available' and char_length((cell.revision).acceptance_criteria) > 20000,
      'tags',(cell.revision).tags),
    'candidate',jsonb_build_object('key',(cell.configuration).candidate_key,'position',(cell.configuration).comparison_position,
      'definitionRevisionId',(cell.configuration).definition_revision_id,'definitionDigest',(cell.configuration).definition_digest,
      'harness',(cell.configuration).harness,'model',(cell.configuration).model,'workerRuntime',(cell.configuration).worker_runtime,
      'sandboxProvider',(cell.configuration).sandbox_provider),
    'frozenInputs',jsonb_build_object('policyRevisionId',cell.policy_revision_id,'policyDigest',cell.policy_digest,
      'checkoutSha',pin.checkout_sha,'inputSha',pin.input_sha,'sourceDefinitionRevisionId',pin.definition_revision_id,
      'sourceDefinitionDigest',pin.definition_digest,'contextManifestSha256',pin.context_manifest_sha256),
    'source',jsonb_build_object('availability',source_availability,'owner',internal.factory_benchmark_evidence_owner(source_run,
      source_checkpoint.output_sha,source_plan.validation_tree_sha),'mediaPlanMatched',source_plan.run_id is not null,
      'transcriptExpiredAt',internal.factory_benchmark_evidence_transcript_expired_at(source_run)),
    'output',jsonb_build_object('availability',output_availability,'owner',internal.factory_benchmark_evidence_owner(output_run,
      output_result.output_commit_sha,output_result.output_tree_sha),'mediaPlanMatched',output_plan.run_id is not null,
      'transcriptExpiredAt',internal.factory_benchmark_evidence_transcript_expired_at(output_run),
      'inputCommitSha',output_result.input_commit_sha,'inputTreeSha',output_result.input_tree_sha,'resultDigest',output_result.result_digest,
      'validation',case when (output_result.validation->>'commitSha',output_result.validation->>'treeSha') =
          (output_result.output_commit_sha,output_result.output_tree_sha)
        then jsonb_build_object('key',output_result.validation->>'key','status',output_result.validation->>'status',
          'commitSha',output_result.output_commit_sha,'treeSha',output_result.output_tree_sha) end),
    'diff',jsonb_build_object('availability',case when withheld then 'withheld' when delta.trial_id is not null then 'available' else 'unavailable' end,
      'patch',delta.patch,'sha256',delta.patch_sha256),
    'scores',internal.read_factory_benchmark_trial_score_evidence(p_workspace_id,p_factory_id,p_experiment_id,p_trial_id,
      facts.disposition,output_result,withheld));
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_factory_flow_evidence(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_metric_key text, p_environment text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_cursor_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_session_id uuid DEFAULT NULL::uuid, p_cursor_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_facet text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result jsonb;
begin
  perform internal.require_factory_flow_window(p_workspace_id, p_factory_id, p_from, p_to, p_environment);
  if p_metric_key is null or p_metric_key not in ('workflow_flow', 'request_to_merge', 'request_to_deployment')
    or (p_facet is not null and case when p_metric_key = 'workflow_flow'
      then p_facet not in ('queued', 'active', 'failed', 'blocked', 'review', 'delivery', 'unknown')
      else p_facet not in ('measured', 'censored', 'unknown') end)
    or p_limit is null or p_limit not between 1 and 100
    or num_nonnulls(p_cursor_at, p_cursor_session_id, p_cursor_end_at) not in (0, 3)
    or (p_cursor_at is not null and (not isfinite(p_cursor_at) or not isfinite(p_cursor_end_at)
      or (p_metric_key = 'workflow_flow' and p_cursor_at >= p_cursor_end_at)
      or (p_metric_key <> 'workflow_flow' and p_cursor_at <> p_cursor_end_at)))
  then raise exception 'Invalid factory outcome evidence cursor or metric.' using errcode = '22023'; end if;

  with page as materialized (
    select evidence.sort_key, evidence.cursor_at, evidence.session_id, evidence.cursor_end_at, evidence.item
    from (
      -- Workflow intervals are listed newest first; delivery samples follow the
      -- request order that internal.factory_flow_delivery_samples pages by.
      select -extract(epoch from segment.started_at) as sort_key,
        segment.started_at as cursor_at, segment.session_id, segment.ended_at as cursor_end_at,
        jsonb_build_object(
          'sessionId', segment.session_id, 'phase', segment.phase,
          'status', case when segment.phase = 'unknown' then 'unknown' else 'measured' end,
          'startedAt', greatest(segment.started_at, p_from), 'endedAt', least(segment.ended_at, p_to),
          'sourceStartedAt', segment.started_at, 'sourceEndedAt', segment.ended_at,
          'seconds', extract(epoch from least(segment.ended_at, p_to) - greatest(segment.started_at, p_from)),
          'observationIds', segment.observation_ids
        ) as item
      from internal.factory_flow_projection_segments segment
      where p_metric_key = 'workflow_flow' and (p_facet is null or segment.phase = p_facet)
        and (segment.workspace_id, segment.factory_id) = (p_workspace_id, p_factory_id)
        and segment.started_at < p_to and segment.ended_at > p_from
        and (p_cursor_at is null or segment.started_at < p_cursor_at or (segment.started_at = p_cursor_at
          and (segment.session_id, segment.ended_at) > (p_cursor_session_id, p_cursor_end_at)))

      union all

      select extract(epoch from sample.requested_at), sample.requested_at, sample.session_id, sample.requested_at,
        jsonb_build_object(
          'sessionId', sample.session_id, 'requestedAt', sample.requested_at,
          'requestObservationId', sample.request_observation_id, 'status', timing.status,
          'deliveredAt', timing.delivered_at, 'seconds', extract(epoch from timing.delivered_at - sample.requested_at),
          'canonicalMergeId', timing.canonical_merge_id, 'mergeObservationId', timing.merge_observation_id,
          'deploymentId', timing.deployment_id, 'deploymentObservationId', timing.deployment_observation_id,
          'deploymentEnvironment', timing.deployment_environment
        )
      from internal.factory_flow_delivery_samples(
        p_workspace_id, p_factory_id, p_from, p_to, p_environment,
        -- A delivery facet must restrict the exact sample set before pagination.
        case when p_metric_key = 'workflow_flow' then 0 when p_facet is null then p_limit + 1 end,
        p_cursor_at, p_cursor_session_id
      ) sample
      cross join lateral (
        select sample.merge_status, sample.merged_at, sample.canonical_merge_id, sample.merge_observation_id,
          null::uuid, null::uuid, null::text
        where p_metric_key = 'request_to_merge'
        union all
        select sample.deployment_status, sample.deployed_at,
          coalesce(sample.deployment_merge_id, sample.canonical_merge_id),
          coalesce(sample.deployment_merge_observation_id, sample.merge_observation_id),
          sample.deployment_id, sample.deployment_observation_id, sample.deployment_environment
        where p_metric_key = 'request_to_deployment'
      ) timing(status, delivered_at, canonical_merge_id, merge_observation_id,
        deployment_id, deployment_observation_id, deployment_environment)
      where p_facet is null or timing.status = p_facet
    ) evidence
    order by evidence.sort_key, evidence.session_id, evidence.cursor_end_at
    limit p_limit + 1
  ), visible as materialized (
    select * from page order by sort_key, session_id, cursor_end_at limit p_limit
  )
  select jsonb_build_object(
    'metricRevision', case when p_metric_key = 'workflow_flow' then 2 else 1 end,
    'items', coalesce(
      (select jsonb_agg(item || case when p_metric_key = 'workflow_flow' then jsonb_build_object(
          'observations', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', fact.id, 'eventType', fact.event_type, 'occurredAt', fact.occurred_at,
              'observedAt', fact.observed_at, 'jobId', fact.job_id, 'runId', fact.run_id,
              'attemptCount', fact.attempt_count, 'artifactId', fact.artifact_id
            ) order by fact.occurred_at, fact.id)
            from jsonb_array_elements_text(item->'observationIds') source(id)
            join internal.factory_outcome_observations fact on fact.id = source.id::uuid
            where (fact.workspace_id, fact.factory_id, fact.session_id) =
              (p_workspace_id, p_factory_id, visible.session_id)
          ), '[]'::jsonb)) else '{}'::jsonb end order by sort_key, session_id, cursor_end_at) from visible),
      '[]'::jsonb
    ),
    'nextCursor', case when (select count(*) from page) > p_limit then (
      select jsonb_build_object('at', cursor_at, 'sessionId', session_id, 'endAt', cursor_end_at)
      from visible order by sort_key desc, session_id desc, cursor_end_at desc limit 1
    ) end
  ) into result;
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.factory_benchmark_comparison_projection(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_as_of timestamp with time zone, p_after_trial_id uuid, p_limit integer, p_after_candidate_key text, p_candidate_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with header as materialized (
    select experiment.*, suite.suite_id, suite.revision_number as suite_revision_number, suite.name as suite_name,
      coalesce(schedule.state, 'unconfigured') as schedule_state, schedule.evaluation_reserve_usd,
      evaluation_plan.budget_limit_usd as evaluation_budget_limit_usd
    from public.factory_benchmark_experiments experiment
    join public.factory_benchmark_suite_revisions suite on (suite.workspace_id, suite.factory_id, suite.id) =
      (experiment.workspace_id, experiment.factory_id, experiment.suite_revision_id)
    left join public.factory_benchmark_schedules schedule on (schedule.workspace_id, schedule.factory_id, schedule.experiment_id) =
      (experiment.workspace_id, experiment.factory_id, experiment.id)
    left join public.factory_benchmark_evaluation_plans evaluation_plan
      on (evaluation_plan.workspace_id, evaluation_plan.factory_id, evaluation_plan.experiment_id) =
        (experiment.workspace_id, experiment.factory_id, experiment.id)
    where (experiment.workspace_id, experiment.factory_id, experiment.id) = (p_workspace_id, p_factory_id, p_experiment_id)
  ), candidates as materialized (
    select candidate.* from public.factory_benchmark_experiment_candidates candidate
    where (candidate.workspace_id, candidate.factory_id, candidate.experiment_id) = (p_workspace_id, p_factory_id, p_experiment_id)
  ), candidate_page as materialized (
    select candidate.* from candidates candidate
    where p_after_candidate_key is null or (coalesce(candidate.comparison_position, 101), candidate.candidate_key) >
      (select coalesce(cursor.comparison_position, 101), cursor.candidate_key
        from candidates cursor where cursor.candidate_key = p_after_candidate_key)
    order by candidate.comparison_position nulls last, candidate.candidate_key
    limit case when p_candidate_limit is not null then p_candidate_limit + 1 end
  ), visible_candidates as materialized (
    select * from candidate_page order by comparison_position nulls last, candidate_key limit p_candidate_limit
  ), candidate_boundary as (
    select candidate_key from visible_candidates
    where p_candidate_limit is not null and (select count(*) from candidate_page) > p_candidate_limit
    order by comparison_position desc nulls first, candidate_key desc limit 1
  ), scorers as materialized (
    select revision.id, revision.scorer_id, revision.revision_number, scorer.name, revision.definition
    from public.factory_benchmark_evaluation_dimensions selected
    join public.factory_scorer_revisions revision on (revision.workspace_id, revision.factory_id, revision.id) =
      (selected.workspace_id, selected.factory_id, selected.scorer_revision_id)
    join public.factory_scorers scorer on (scorer.workspace_id, scorer.factory_id, scorer.id) =
      (revision.workspace_id, revision.factory_id, revision.scorer_id)
    where (selected.workspace_id, selected.factory_id, selected.experiment_id) = (p_workspace_id, p_factory_id, p_experiment_id)
  ), trials as materialized (
    select facts.*, coalesce(facts.candidate_position, 101) as sort_position
    from internal.factory_benchmark_comparison_trial_facts(p_workspace_id, p_factory_id, p_experiment_id, p_as_of) facts
  ), outcomes as materialized (
    select trial.trial_id, trial.candidate_key, scorer.id as scorer_revision_id,
      case
        when job.job_status = 'canceled' then 'skipped'
        when job.job_status in ('succeeded','failed') then case
          when latest.block_reason is not null or latest.reason in ('evidence_unavailable','profile_unavailable') then 'unavailable'
          else coalesce(latest.status,'unavailable') end
        when trial.disposition in ('failed','timed_out','unavailable') then 'unavailable'
        when trial.disposition = 'canceled' or header.schedule_state = 'canceled' then 'skipped'
        when trial.disposition <> 'succeeded' then 'pending'
        when output.trial_id is null then 'unavailable'
        when jsonb_array_length(internal.factory_benchmark_evaluation_evidence(output, scorer.definition, false))
          <> jsonb_array_length(scorer.definition->'requiredEvidence') then 'unavailable'
        when header.evaluation_budget_limit_usd = 0 or header.evaluation_reserve_usd = 0 then 'unavailable'
        else 'pending'
      end as status,
      case
        when job.job_status = 'canceled' then coalesce(latest.block_reason, latest.reason, 'canceled')
        when job.job_status in ('succeeded','failed') then coalesce(latest.block_reason, latest.reason,
          case when latest.attempt_id is null then 'receipt_unavailable' end)
        when trial.disposition in ('failed','timed_out','unavailable','canceled') then trial.reason
        when header.schedule_state = 'canceled' then 'schedule_canceled'
        when trial.disposition <> 'succeeded' then coalesce(trial.reason, 'trial_running')
        when output.trial_id is null then 'trial_result_unavailable'
        when jsonb_array_length(internal.factory_benchmark_evaluation_evidence(output, scorer.definition, false))
          <> jsonb_array_length(scorer.definition->'requiredEvidence') then 'missing_evidence'
        when header.evaluation_budget_limit_usd = 0 or header.evaluation_reserve_usd = 0 then 'evaluation_budget_exhausted'
        when header.schedule_state = 'paused' then 'schedule_paused'
        when job.job_status = 'claimed' then 'evaluation_running'
        when job.job_status = 'queued' then 'evaluation_queued'
        else 'evaluation_not_admitted'
      end as reason,
      latest.attempt_id, latest.score
    from trials trial cross join scorers scorer cross join header
    left join internal.factory_benchmark_evaluation_outputs output
      on (output.workspace_id, output.factory_id, output.experiment_id, output.trial_id, output.run_id, output.result_digest) =
        (p_workspace_id, p_factory_id, p_experiment_id, trial.trial_id, trial.run_id, trial.result_digest)
    left join internal.factory_benchmark_comparison_evaluation_jobs(p_workspace_id, p_factory_id, p_experiment_id) job
      on (job.trial_id, job.scorer_revision_id) = (trial.trial_id, scorer.id)
    left join lateral (
      select receipt.attempt_id, receipt.status, receipt.reason, blocked.reason as block_reason, receipt.result->'score' as score
      from public.factory_evaluation_receipts receipt
      left join internal.factory_benchmark_evaluation_blocks blocked on blocked.attempt_id = receipt.attempt_id
      where (receipt.workspace_id, receipt.factory_id, receipt.job_id, receipt.sample_receipt_id, receipt.run_id,
        receipt.scorer_revision_id, receipt.target_commit_sha) =
        (p_workspace_id, p_factory_id, job.job_id, job.sample_receipt_id, job.run_id, job.scorer_revision_id, job.target_commit_sha)
      order by receipt.attempt_number desc limit 1
    ) latest on job.job_status in ('succeeded','failed','canceled')
    where trial.eligibility = 'eligible'
  ), cost_rows as materialized (
    select trial.trial_id, trial.candidate_key, 'execution'::text as phase, trial.execution_provenance as provenance,
      trial.execution_actual_usd as actual_usd, trial.execution_reserved_usd as reserved_usd
    from trials trial where trial.execution_provenance is not null
    union all
    select cost.trial_id, cost.candidate_key, 'evaluation', cost.provenance, cost.actual_usd, cost.reserved_usd
    from internal.factory_benchmark_comparison_evaluation_costs(p_workspace_id, p_factory_id, p_experiment_id) cost
  ), cost_rollup as (
    select candidate_key, trial_id, phase,
      internal.factory_benchmark_comparison_cost_bucket(
        coalesce(sum(actual_usd) filter (where provenance = 'measured'), 0),
        coalesce(sum(actual_usd) filter (where provenance = 'estimated'), 0),
        coalesce(sum(reserved_usd), 0), coalesce(sum(reserved_usd) filter (where provenance = 'unavailable'), 0),
        count(*) filter (where provenance = 'measured'), count(*) filter (where provenance = 'estimated'),
        count(*) filter (where provenance = 'unavailable'), count(*) filter (where provenance = 'pending'),
        count(*) filter (where provenance = 'never_started')
      ) as bucket,
      count(distinct trial_id) filter (where provenance = 'unavailable') as unknown_trial_count
    from cost_rows group by grouping sets ((candidate_key, phase), (trial_id, phase), (phase), (candidate_key), (trial_id), ())
  ), spend as (
    select candidate_key, trial_id, internal.factory_benchmark_comparison_spend(
      (jsonb_agg(bucket) filter (where phase = 'execution'))->0,
      (jsonb_agg(bucket) filter (where phase = 'evaluation'))->0,
      (jsonb_agg(bucket) filter (where phase is null))->0,
      max(unknown_trial_count) filter (where phase is null)
    ) as value
    from cost_rollup group by candidate_key, trial_id
  ), counts as (
    select candidate_key, internal.factory_benchmark_comparison_counts(
      count(*), count(*) filter (where eligibility = 'eligible'), count(*) filter (where disposition = 'excluded'),
      count(*) filter (where admitted), count(*) filter (where started),
      count(*) filter (where disposition = 'pending'), count(*) filter (where disposition = 'running'),
      count(*) filter (where disposition = 'succeeded'), count(*) filter (where disposition = 'failed'),
      count(*) filter (where disposition = 'timed_out'), count(*) filter (where disposition = 'canceled'),
      count(*) filter (where disposition = 'unavailable')
    ) as value, jsonb_build_object(
      'sampleCount', count(wall_runtime_ms), 'medianMs', percentile_cont(0.5) within group (order by wall_runtime_ms),
      'p95Ms', percentile_cont(0.95) within group (order by wall_runtime_ms)
    ) as latency
    from trials group by grouping sets ((candidate_key), ())
  ), quality as (
    select candidate.candidate_key, scorer.id as scorer_revision_id,
      jsonb_build_object('scorerRevisionId', scorer.id, 'denominator', count(outcome.trial_id),
        'pending', count(*) filter (where outcome.status = 'pending'), 'pass', count(*) filter (where outcome.status = 'pass'),
        'fail', count(*) filter (where outcome.status = 'fail'), 'inconclusive', count(*) filter (where outcome.status = 'inconclusive'),
        'skipped', count(*) filter (where outcome.status = 'skipped'), 'error', count(*) filter (where outcome.status = 'error'),
        'unavailable', count(*) filter (where outcome.status = 'unavailable')) as value
    from visible_candidates candidate cross join scorers scorer
    left join outcomes outcome on (outcome.candidate_key, outcome.scorer_revision_id) = (candidate.candidate_key, scorer.id)
    group by candidate.candidate_key, scorer.id
  ), positioned as materialized (
    select trial.* from trials trial
    where p_after_trial_id is null or (trial.task_name, trial.task_id, trial.sort_position, trial.candidate_key,
      trial.repetition, trial.trial_id) >
      (select cursor.task_name, cursor.task_id, cursor.sort_position, cursor.candidate_key,
        cursor.repetition, cursor.trial_id from trials cursor where cursor.trial_id = p_after_trial_id)
    order by trial.task_name, trial.task_id, trial.sort_position, trial.candidate_key, trial.repetition, trial.trial_id
    limit case when p_limit is not null then p_limit + 1 end
  ), visible as materialized (
    select * from positioned order by task_name, task_id, sort_position, candidate_key, repetition, trial_id limit p_limit
  ), boundary as (
    select trial_id from visible where p_limit is not null and (select count(*) from positioned) > p_limit
    order by task_name desc, task_id desc, sort_position desc, candidate_key desc, repetition desc, trial_id desc limit 1
  ), row_scores as (
    select outcome.trial_id, jsonb_agg(jsonb_build_object('scorerRevisionId', outcome.scorer_revision_id,
      'status', outcome.status, 'reason', outcome.reason, 'attemptId', outcome.attempt_id, 'score', outcome.score)
      order by outcome.scorer_revision_id) as value
    from outcomes outcome join visible using (trial_id)
    group by outcome.trial_id
  ), rows as (
    select trial.task_name, trial.task_id, trial.sort_position, trial.candidate_key, trial.repetition, trial.trial_id,
      jsonb_build_object(
      'trialId', trial.trial_id, 'task', jsonb_build_object('id', trial.task_id, 'revisionId', trial.task_revision_id,
        'revisionNumber', trial.task_revision_number, 'name', trial.task_name),
      'candidateKey', trial.candidate_key, 'candidatePosition', candidate.comparison_position,
      'plannedHarness', candidate.harness, 'plannedModel', candidate.model,
      'repetition', trial.repetition, 'seed', trial.seed, 'timeoutMs', trial.timeout_ms,
      'eligibility', trial.eligibility, 'eligibilityReason', trial.eligibility_reason, 'status', trial.disposition, 'reason', trial.reason,
      'admitted', trial.admitted, 'started', trial.started, 'runId', trial.run_id, 'startedAt', trial.started_at,
      'finishedAt', trial.finished_at, 'deadlineAt', trial.deadline_at, 'wallRuntimeMs', trial.wall_runtime_ms,
      'deadlineElapsed', trial.deadline_elapsed, 'resultDigest', trial.result_digest,
      'actualRunner', case when trial.runner_revision is not null then jsonb_build_object('runnerRevision', trial.runner_revision,
        'workerRuntime', trial.actual_runtime, 'modelProvider', trial.model_provider, 'modelName', trial.model_name) end,
      'spend', coalesce(spend.value, internal.factory_benchmark_comparison_spend()),
      'scores', coalesce(row_scores.value, '[]'::jsonb)
    ) as item from visible trial
    join candidates candidate on candidate.candidate_key = trial.candidate_key
    left join spend on spend.trial_id = trial.trial_id
    left join row_scores on row_scores.trial_id = trial.trial_id
  )
  select jsonb_build_object(
    'experimentId', header.id, 'createdAt', header.created_at,
    'suite', jsonb_build_object('id', header.suite_id, 'revisionId', header.suite_revision_id,
      'revisionNumber', header.suite_revision_number, 'name', header.suite_name),
    'policyRevisionId', header.policy_revision_id, 'policyDigest', header.policy_digest,
    'repetitions', header.repetitions, 'seed', header.seed, 'timeoutMs', header.timeout_ms,
    'scheduleState', header.schedule_state, 'counts', counts.value, 'spend', spend.value, 'candidateCount', header.candidate_count,
    'scorers', coalesce((select jsonb_agg(jsonb_build_object('id', scorer.id, 'scorerId', scorer.scorer_id,
      'revisionNumber', scorer.revision_number, 'name', scorer.name,
      'definitionDigest', encode(sha256(convert_to(scorer.definition::text, 'UTF8')), 'hex')) order by scorer.id)
      from scorers scorer), '[]'::jsonb),
    'candidates', coalesce((select jsonb_agg(jsonb_build_object(
      'candidateKey', candidate.candidate_key, 'position', candidate.comparison_position,
      'definitionRevisionId', candidate.definition_revision_id, 'definitionDigest', candidate.definition_digest,
      'qualificationId', candidate.qualification_id, 'plannedHarness', candidate.harness, 'plannedModel', candidate.model,
      'plannedRuntime', candidate.worker_runtime, 'sandboxProvider', candidate.sandbox_provider,
      'canonicalModelKey', candidate.canonical_model_key, 'toolchain', candidate.toolchain, 'toolchainDigest', candidate.toolchain_digest,
      'sandboxConnectionRevision', candidate.sandbox_connection_revision,
      'counts', candidate_counts.value, 'spend', coalesce(candidate_spend.value, internal.factory_benchmark_comparison_spend()),
      'latency', candidate_counts.latency,
      'quality', coalesce((select jsonb_agg(dimension.value order by dimension.scorer_revision_id) from quality dimension
        where dimension.candidate_key = candidate.candidate_key), '[]'::jsonb)
    ) order by candidate.comparison_position nulls last, candidate.candidate_key)
    from visible_candidates candidate join counts candidate_counts using (candidate_key)
    left join spend candidate_spend on candidate_spend.candidate_key = candidate.candidate_key and candidate_spend.trial_id is null), '[]'::jsonb),
    'nextCandidateCursor', (select jsonb_build_object('candidateKey', candidate_key) from candidate_boundary),
    'trialRows', coalesce((select jsonb_agg(item order by task_name, task_id, sort_position, candidate_key,
      repetition, trial_id) from rows), '[]'::jsonb),
    'nextCursor', (select jsonb_build_object('trialId', trial_id) from boundary)
  )
  from header join counts on counts.candidate_key is null
  join spend on spend.candidate_key is null and spend.trial_id is null;
$function$;
