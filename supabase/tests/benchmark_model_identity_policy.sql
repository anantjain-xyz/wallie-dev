begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql

-- The model identity policy. OpenAI stays pinned and behaves exactly as
-- before: every replaced function is compared with a verbatim copy of its
-- previous body (pg_get_functiondef before 20261212120000), taken into
-- pg_temp below. The only edits to a copy are its name, in the evidence
-- reason the function-name qualifier of its parameters, and in the frontier
-- and the evidence reason the trial facts they read: each calls the previous
-- trial facts copy, pg_temp.old_frontier_trial_facts, so a previous body is
-- the whole previous read path. The frontier called the four-argument
-- overload, which passes a null candidate key to the five-argument one, so
-- its copy passes null::text itself.

create function pg_temp.old_begin_inference_request(p_team_id text, p_project_id text, p_signed_sandbox_id text, p_request_digest text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  connection internal.factory_benchmark_inference_connections;
  expected_model text;
  request_id uuid;
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(p_request_digest ~ '^[a-f0-9]{64}$', false) then return null; end if;
  select run.* into trial from internal.factory_benchmark_live_sandbox_bindings binding
  join public.factory_benchmark_trials run on run.id = binding.trial_id
  where (binding.team_id,binding.project_id,binding.signed_sandbox_id) = (p_team_id,p_project_id,p_signed_sandbox_id);
  if not found then return null; end if;
  trial := internal.lock_live_factory_benchmark_trial(trial.id,trial.job_id,trial.run_id,trial.attempt_count);
  if trial.id is null then return null; end if;
  perform 1 from internal.factory_benchmark_live_sandbox_bindings binding
  where binding.trial_id = trial.id and binding.ready_at is not null and binding.closed_at is null
  for update;
  if not found or exists (select 1 from internal.factory_benchmark_replay_revocations revocation
    where revocation.policy_revision_id = trial.policy_revision_id) then return null; end if;
  select key.* into connection from internal.factory_benchmark_inference_connections key
  join public.workspace_vercel_sandbox_connections sandbox
  on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
    (key.workspace_id,key.sandbox_connection_revision,'connected')
  where (key.workspace_id,key.factory_id,key.id,key.sandbox_connection_revision) =
    (trial.workspace_id,trial.factory_id,trial.inference_connection_revision,trial.sandbox_connection_revision)
    and (sandbox.team_id,sandbox.project_id) = (p_team_id,p_project_id) and key.revoked_at is null
    and key.provider_id = internal.benchmark_inference_provider_for_runner(trial.runner_revision)
  for share of key;
  if not found then return null; end if;
  select split_part(candidate.canonical_model_key,'/',2) into expected_model
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate
    using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and candidate.live_inference_connection_revision = connection.id;
  if not found or expected_model = '' or (select count(*) from internal.factory_benchmark_inference_requests request
      where request.trial_id = trial.id) >= 40 then return null; end if;
  insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model)
  values (trial.id,p_request_digest,expected_model) returning id into request_id;
  return jsonb_build_object('requestId',request_id,'deadlineAt',trial.deadline_at,
    'model',expected_model,'encryptedApiKey',connection.encrypted_api_key,'providerId',connection.provider_id);
end;
$function$;

create function pg_temp.old_finish_inference_request(p_request_id uuid, p_status text, p_observed_model text DEFAULT NULL::text, p_input_tokens integer DEFAULT NULL::integer, p_output_tokens integer DEFAULT NULL::integer, p_cached_input_tokens integer DEFAULT NULL::integer, p_reasoning_output_tokens integer DEFAULT NULL::integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  delivery_allowed boolean := false;
  resolved_status text := p_status;
  aggregate internal.factory_benchmark_inference_receipts;
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(p_status in ('completed','failed','unavailable'),false)
    or (p_input_tokens is null) <> (p_output_tokens is null)
    or coalesce(least(p_input_tokens,p_output_tokens) < 0,false)
    -- Detail counts are optional parts of a reported pair: unknown stays null.
    or (p_cached_input_tokens is not null and not coalesce(p_cached_input_tokens between 0 and p_input_tokens,false))
    or (p_reasoning_output_tokens is not null and not coalesce(p_reasoning_output_tokens between 0 and p_output_tokens,false))
    or coalesce(length(p_observed_model) > 200,false) then return false; end if;
  select current.* into trial from internal.factory_benchmark_inference_requests request
  join public.factory_benchmark_trials current on current.id = request.trial_id
  where request.id = p_request_id and (p_observed_model is null or request.expected_model = p_observed_model)
    and (p_status <> 'completed' or p_observed_model is not null);
  if not found then return false; end if;

  -- Match the trial close and adoption lock order before touching requests,
  -- so a late usage update cannot race aggregate creation or adoption.
  trial := internal.lock_factory_benchmark_trial(trial.id,trial.job_id);
  if trial.id is null or not internal.is_live_benchmark_runner(trial.runner_revision) then return false; end if;
  if p_status = 'completed' then
    if (internal.lock_live_factory_benchmark_trial(trial.id,trial.job_id,trial.run_id,trial.attempt_count)).id is not null then
      perform 1 from internal.factory_benchmark_inference_connections connection
      join internal.factory_benchmark_live_sandbox_bindings binding on binding.trial_id = trial.id
      join public.workspace_vercel_sandbox_connections sandbox
        on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
          (connection.workspace_id,connection.sandbox_connection_revision,'connected')
      where connection.id = trial.inference_connection_revision and connection.revoked_at is null
        and binding.ready_at is not null and binding.closed_at is null
        and not exists (select 1 from internal.factory_benchmark_replay_revocations revocation
          where revocation.policy_revision_id = trial.policy_revision_id)
      for share of connection;
      delivery_allowed := found;
    end if;
    -- A canceled call can still have measured usage. Keep its receipt without
    -- authorizing delivery of a completed provider response to the sandbox.
    if not delivery_allowed then resolved_status := 'unavailable'; end if;
  end if;
  update internal.factory_benchmark_inference_requests request
  set status = resolved_status, observed_model = p_observed_model, input_tokens = p_input_tokens,
    output_tokens = p_output_tokens, cached_input_tokens = p_cached_input_tokens,
    reasoning_output_tokens = p_reasoning_output_tokens, finished_at = clock_timestamp()
  where request.id = p_request_id and request.trial_id = trial.id and request.status = 'started';
  if found then return p_status <> 'completed' or delivery_allowed; end if;
  -- Closing a request forbids delivery. An exact late observation may fill
  -- the missing token pair once while leaving status and finish time intact.
  if p_input_tokens is not null then
    update internal.factory_benchmark_inference_requests request
    set observed_model = coalesce(request.observed_model,p_observed_model), input_tokens = p_input_tokens,
      output_tokens = p_output_tokens, cached_input_tokens = p_cached_input_tokens,
      reasoning_output_tokens = p_reasoning_output_tokens
    where request.id = p_request_id and request.trial_id = trial.id and request.status = 'unavailable'
      and request.input_tokens is null and request.output_tokens is null
      and (request.observed_model is null or p_observed_model is null or request.observed_model = p_observed_model);
    if found then
      update internal.factory_benchmark_inference_receipts receipt
      set unavailable_usage_count = receipt.unavailable_usage_count - 1,
        input_tokens = receipt.input_tokens + p_input_tokens,
        output_tokens = receipt.output_tokens + p_output_tokens,
        -- A detail total exists only when every counted request reported it.
        (cached_input_tokens,reasoning_output_tokens) = (
          select case when count(*) = count(request.cached_input_tokens) then sum(request.cached_input_tokens) end,
            case when count(*) = count(request.reasoning_output_tokens) then sum(request.reasoning_output_tokens) end
          from internal.factory_benchmark_inference_requests request where request.trial_id = trial.id)
      where receipt.trial_id = trial.id and receipt.unavailable_usage_count > 0
      returning * into aggregate;
      if aggregate.id is not null and aggregate.unavailable_usage_count = 0 then
        update public.agent_runs run
        set input_tokens = aggregate.input_tokens, output_tokens = aggregate.output_tokens,
          token_provenance = 'measured', usage_unavailable_reason = null
        where (run.workspace_id,run.session_id,run.id,run.attempt_count,run.status,run.token_provenance) =
          (trial.workspace_id,trial.session_id,trial.run_id,trial.attempt_count,'success','unavailable')
          and exists (select 1 from public.factory_benchmark_trial_results result
            where (result.trial_id,result.run_id,result.inference_receipt_id) = (trial.id,run.id,aggregate.id));
      end if;
      return p_status <> 'completed';
    end if;
  end if;
  return (p_status <> 'completed' or delivery_allowed) and exists (select 1 from internal.factory_benchmark_inference_requests request
    where request.id = p_request_id and request.trial_id = trial.id and (
      (request.status,request.observed_model,request.input_tokens,request.output_tokens,
        request.cached_input_tokens,request.reasoning_output_tokens) is not distinct from
        (resolved_status,p_observed_model,p_input_tokens,p_output_tokens,p_cached_input_tokens,p_reasoning_output_tokens)
      or (p_status <> 'completed' and request.status = 'unavailable' and p_input_tokens is not null
        and (request.input_tokens,request.output_tokens) = (p_input_tokens,p_output_tokens)
        and (request.cached_input_tokens,request.reasoning_output_tokens) is not distinct from
          (p_cached_input_tokens,p_reasoning_output_tokens)
        and (p_observed_model is null or request.observed_model = p_observed_model))
    ));
end;
$function$;

create function pg_temp.old_close_live_inference(p_trial_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  receipt internal.factory_benchmark_inference_receipts;
begin
  perform internal.assert_checkpoint_publication_service();
  trial := internal.lock_live_factory_benchmark_trial(p_trial_id,p_job_id,p_run_id,p_attempt_count);
  if trial.id is null then return null; end if;
  update internal.factory_benchmark_live_sandbox_bindings binding set closed_at = clock_timestamp()
    where binding.trial_id = trial.id and binding.ready_at is not null and binding.closed_at is null;
  if found then
    update internal.factory_benchmark_inference_requests request
      set status = 'unavailable', finished_at = clock_timestamp()
      where request.trial_id = trial.id and request.status = 'started';
    insert into internal.factory_benchmark_inference_receipts
      (trial_id,observed_model,request_count,unavailable_usage_count,input_tokens,output_tokens,
        cached_input_tokens,reasoning_output_tokens)
    select trial.id,
      min(request.observed_model) filter (where request.status = 'completed'),
      count(*), count(*) filter (where request.input_tokens is null),
      coalesce(sum(request.input_tokens),0), coalesce(sum(request.output_tokens),0),
      -- A detail total exists only when every counted request reported it.
      case when count(*) = count(request.cached_input_tokens) then sum(request.cached_input_tokens) end,
      case when count(*) = count(request.reasoning_output_tokens) then sum(request.reasoning_output_tokens) end
    from internal.factory_benchmark_inference_requests request
    where request.trial_id = trial.id
    having count(*) filter (where request.status = 'completed') > 0
      and count(distinct request.observed_model) filter (where request.status = 'completed') = 1
    returning * into receipt;
  else
    select * into receipt from internal.factory_benchmark_inference_receipts aggregate
    where aggregate.trial_id = trial.id;
  end if;
  if receipt.id is null then return null; end if;
  return jsonb_build_object('inferenceReceiptId',receipt.id,'observedModel',receipt.observed_model);
end;
$function$;

create function pg_temp.old_frontier_trial_facts(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_scorer_revision_id uuid, p_candidate_key text)
 RETURNS TABLE(trial_id uuid, task_revision_id uuid, candidate_key text, repetition integer, seed integer, timeout_ms integer, eligibility text, disposition text, started boolean, comparable boolean, verdict text, judge_signature text, known_nonpass boolean, open_work boolean, measured_usd numeric, estimated_usd numeric, cost_state text, priced_usd numeric, cost_usd numeric, price_revision_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with judge_admission as materialized (
    select scorer.definition
    from public.factory_benchmark_schedules schedule
    join public.factory_benchmark_evaluation_plans plan using (workspace_id,factory_id,experiment_id)
    join public.factories factory on (factory.workspace_id,factory.id) = (schedule.workspace_id,schedule.factory_id)
    join public.factory_scorer_revisions scorer on (scorer.workspace_id,scorer.factory_id,scorer.id) =
      (schedule.workspace_id,schedule.factory_id,p_scorer_revision_id)
    where (schedule.workspace_id,schedule.factory_id,schedule.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
      and factory.status = 'active' and schedule.state in ('active','paused')
      and internal.factory_benchmark_evaluation_budget_block(schedule,plan.budget_limit_usd)
        is distinct from 'evaluation_budget_exhausted'
  ), cells as materialized (
    select fact.*,trial.attempt_count,trial.session_id,candidate.price_revision_id,
      -- A pinned price turns measured tokens into priced execution cost only
      -- where the exact execution has no measured or estimated dollars.
      case when fact.execution_provenance = 'unavailable' and usage.token_provenance = 'measured' then
        internal.benchmark_model_priced_cost_usd(price,usage.input_tokens,
          -- The cached share prices at the cached rate only when it belongs to
          -- exactly the token totals being priced. Unknown stays full rate.
          case when inference.unavailable_usage_count = 0 and (inference.input_tokens,inference.output_tokens) =
            (usage.input_tokens,usage.output_tokens) then inference.cached_input_tokens end,
          usage.output_tokens) end
        as priced_execution_usd,
      coalesce(internal.is_live_benchmark_runner(trial.runner_revision) and fact.started and trial.attempt_count is not null
        and (trial.effective_execution_digest,trial.inference_connection_revision) =
          (candidate.candidate_key,candidate.live_inference_connection_revision)
        and candidate.worker_runtime = 'workerd' and internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key)
          = internal.benchmark_inference_provider_for_runner(trial.runner_revision)
        and case fact.disposition
          when 'succeeded' then fact.actual_runtime = 'workerd' and inference.id = result.inference_receipt_id
            and inference.observed_model = split_part(candidate.canonical_model_key,'/',2)
          when 'failed' then coalesce(inference.observed_model = split_part(candidate.canonical_model_key,'/',2),false)
            or observed.model_matched
          when 'timed_out' then coalesce(inference.observed_model = split_part(candidate.canonical_model_key,'/',2),false)
            or observed.model_matched
          else false end,false) as comparable
    from internal.factory_benchmark_comparison_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,statement_timestamp(),p_candidate_key) fact
    join public.factory_benchmark_experiment_candidates candidate
      on (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
        (p_workspace_id,p_factory_id,p_experiment_id,fact.candidate_key)
    left join public.factory_benchmark_trials trial on (trial.workspace_id,trial.factory_id,trial.id,trial.run_id) =
      (p_workspace_id,p_factory_id,fact.trial_id,fact.run_id)
    left join public.factory_benchmark_trial_results result on (result.workspace_id,result.factory_id,result.trial_id,result.run_id,
        result.result_digest) = (p_workspace_id,p_factory_id,fact.trial_id,fact.run_id,fact.result_digest)
    left join internal.factory_benchmark_inference_receipts inference on inference.trial_id = trial.id
    left join public.agent_runs usage on (usage.workspace_id,usage.session_id,usage.id) =
      (p_workspace_id,trial.session_id,fact.run_id) and fact.started
    left join public.benchmark_model_price_revisions price on (price.workspace_id,price.id) =
      (candidate.workspace_id,candidate.price_revision_id)
    cross join lateral (
      select fact.disposition in ('failed','timed_out') and exists (
        select 1 from internal.factory_benchmark_inference_requests request
        where request.trial_id = trial.id and request.status <> 'started'
          and (request.expected_model,request.observed_model) =
            (split_part(candidate.canonical_model_key,'/',2),split_part(candidate.canonical_model_key,'/',2))
      ) as model_matched
    ) observed
  ), selected_jobs as materialized (
    select cell.trial_id,cell.run_id,sample.id as sample_id,sample.target_commit_sha,job.id as job_id,job.status as job_status
    from cells cell join public.factory_scorer_sample_receipts sample
      on (sample.workspace_id,sample.factory_id,sample.benchmark_trial_id,sample.session_id,sample.run_id,
          sample.benchmark_result_digest,sample.target_commit_sha,sample.scorer_revision_id) =
        (p_workspace_id,p_factory_id,cell.trial_id,cell.session_id,cell.run_id,
          cell.result_digest,cell.evaluation_commit_sha,p_scorer_revision_id)
    join public.factory_evaluation_jobs job on (job.workspace_id,job.factory_id,job.session_id,job.run_id,
        job.sample_receipt_id,job.scorer_revision_id,job.target_commit_sha) =
      (sample.workspace_id,sample.factory_id,sample.session_id,sample.run_id,
        sample.id,sample.scorer_revision_id,sample.target_commit_sha) and job.source_attempt_id is null
  ), attempts as materialized (
    select selected.trial_id,selected.job_status,
      row_number() over (partition by selected.job_id order by attempt.attempt_number desc) as newest,
      case when selected.job_status = 'succeeded' and attempt.outcome = 'succeeded' and invocation.status = 'completed'
        and settled.status in ('pass','fail') and settled.evidence_digest = invocation.evidence_digest
        and settled.profile_revision_id = invocation.profile_revision_id then settled.status end as verdict,
      case when settled.profile_revision_id is not null and nullif(btrim(settled.provider_model),'') is not null
        and nullif(btrim(settled.provider_name),'') is not null and settled.adapter_runtime is not null
        then jsonb_build_array(settled.profile_revision_id,settled.adapter_runtime,settled.provider_model,settled.provider_name)::text end as signature,
      case when reservation.accounted_at is not null then reservation.cost_provenance
        when settled.attempt_id is not null then case when settled.started_at is null then 'never_started' else settled.cost_provenance end
        when attempt.settled_at is null then 'pending'
        when invocation.started_at is not null then 'unavailable'
        else 'never_started' end as provenance,
      coalesce(reservation.actual_usd,settled.cost_usd) as observed_usd
    from selected_jobs selected join public.factory_evaluation_attempts attempt
      on (attempt.workspace_id,attempt.factory_id,attempt.job_id) = (p_workspace_id,p_factory_id,selected.job_id)
    left join public.factory_evaluation_receipts settled on (settled.workspace_id,settled.factory_id,settled.job_id,
        settled.attempt_id,settled.run_id,settled.scorer_revision_id,settled.sample_receipt_id,settled.target_commit_sha) =
      (p_workspace_id,p_factory_id,selected.job_id,attempt.id,selected.run_id,p_scorer_revision_id,selected.sample_id,selected.target_commit_sha)
    left join public.factory_judge_invocations invocation on (invocation.workspace_id,invocation.factory_id,invocation.job_id,invocation.attempt_id) =
      (p_workspace_id,p_factory_id,selected.job_id,attempt.id)
    left join public.factory_benchmark_schedule_evaluations reservation on (reservation.trial_id,reservation.attempt_id) =
      (selected.trial_id,attempt.id)
  ), judge as (
    select attempt.trial_id,max(attempt.verdict) filter (where attempt.newest = 1) as verdict,
      max(attempt.signature) filter (where attempt.newest = 1 and attempt.verdict is not null) as signature,
      bool_or(attempt.provenance = 'pending') as pending,
      bool_or(attempt.provenance = 'unavailable') as unavailable,
      bool_or(attempt.provenance = 'estimated') as estimated,
      sum(attempt.observed_usd) filter (where attempt.provenance = 'measured') as measured_usd,
      sum(attempt.observed_usd) filter (where attempt.provenance = 'estimated') as estimated_usd
    from attempts attempt group by attempt.trial_id
  )
  select cell.trial_id,cell.task_revision_id,cell.candidate_key,cell.repetition,cell.seed,cell.timeout_ms,cell.eligibility,cell.disposition,
    cell.started,cell.comparable,case when cell.comparable then judge.verdict end,
    case when cell.comparable then judge.signature end,
    cell.comparable and cell.disposition in ('failed','timed_out'),
    cell.disposition in ('pending','running') or coalesce(selected.job_status in ('queued','claimed'),false) or admission.pending,
    case when cell.execution_provenance = 'measured' then cell.execution_actual_usd + coalesce(judge.measured_usd,0)
      else judge.measured_usd end,
    case when cell.execution_provenance = 'estimated' then cell.execution_actual_usd + coalesce(judge.estimated_usd,0)
      else judge.estimated_usd end,
    state.cost_state,
    case when state.cost_state = 'priced' then cell.priced_execution_usd end,
    case state.cost_state when 'measured' then cell.execution_actual_usd + coalesce(judge.measured_usd,0)
      when 'priced' then cell.priced_execution_usd + coalesce(judge.measured_usd,0) end,
    case when state.cost_state = 'priced' then cell.price_revision_id end
  from cells cell left join selected_jobs selected using (trial_id) left join judge using (trial_id)
  cross join lateral (
    select case when cell.execution_provenance = 'unavailable' and cell.priced_execution_usd is not null then 'priced'
      else cell.execution_provenance end as provenance
  ) execution
  cross join lateral (
    -- Result adoption and judge admission are separate transactions. A ready
    -- exact output is still pending in the interval between them.
    select case when cell.comparable and cell.disposition = 'succeeded' and selected.job_id is null then exists (
      select 1 from internal.factory_benchmark_evaluation_outputs output cross join judge_admission policy
      where (output.workspace_id,output.factory_id,output.experiment_id,output.trial_id,output.run_id,output.result_digest) =
        (p_workspace_id,p_factory_id,p_experiment_id,cell.trial_id,cell.run_id,cell.result_digest)
        and jsonb_array_length(internal.factory_benchmark_evaluation_evidence(output,policy.definition,false)) =
          jsonb_array_length(policy.definition->'requiredEvidence')
    ) else false end as pending
  ) admission
  cross join lateral (
    select case
      when execution.provenance = 'unavailable' or judge.unavailable then 'unavailable'
      when cell.disposition in ('pending','running') or judge.pending or selected.job_status in ('queued','claimed')
        or admission.pending then 'pending'
      when not cell.started then 'never_started'
      when p_scorer_revision_id is not null and cell.disposition = 'succeeded' and selected.job_id is null then 'unavailable'
      when execution.provenance = 'estimated' or judge.estimated then 'estimated'
      when execution.provenance = 'measured' then 'measured'
      when execution.provenance = 'priced' then 'priced'
      else 'unavailable' end as cost_state
  ) state;
$function$;

create function pg_temp.old_frontier(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_actor_user_id uuid, p_scorer_revision_id uuid, p_after_candidate_key text, p_limit integer, p_quality_floor_bps integer, p_min_resolved_trials integer, p_stage_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  experiment public.factory_benchmark_experiments;
  scorer_revision uuid;
  cursor_position integer;
  payload jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if internal.factory_benchmark_comparison_manager(p_workspace_id,p_factory_id,p_actor_user_id) is null then
    raise exception 'Benchmark frontier is unavailable.' using errcode = '42501';
  end if;
  if not coalesce(p_limit between 1 and 100,false) or not coalesce(p_quality_floor_bps between 0 and 10000,false)
    or not coalesce(p_min_resolved_trials between 2 and 10000,false)
  then raise exception 'Invalid benchmark frontier policy or page.' using errcode = '22023'; end if;
  select * into experiment from public.factory_benchmark_experiments frozen
  where (frozen.workspace_id,frozen.factory_id,frozen.id) = (p_workspace_id,p_factory_id,p_experiment_id);
  if not found then raise exception 'Benchmark comparison is unavailable.' using errcode = 'P0002'; end if;
  if p_after_candidate_key is not null then
    select candidate.comparison_position into cursor_position from public.factory_benchmark_experiment_candidates candidate
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
      (p_workspace_id,p_factory_id,p_experiment_id,p_after_candidate_key);
    if not found then raise exception 'Invalid benchmark frontier cursor.' using errcode = '22023'; end if;
  end if;
  select selected.scorer_revision_id into scorer_revision from public.factory_benchmark_evaluation_dimensions selected
  where (selected.workspace_id,selected.factory_id,selected.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
    and (p_scorer_revision_id is null or selected.scorer_revision_id = p_scorer_revision_id)
  order by selected.scorer_revision_id limit 1;
  if p_scorer_revision_id is not null and scorer_revision is null then
    raise exception 'The scorer revision does not belong to this comparison.' using errcode = '22023';
  end if;

  with cells as materialized (
    select fact.*,fact.verdict is not null or fact.known_nonpass as resolved
    from pg_temp.old_frontier_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,scorer_revision,null::text) fact
    where p_stage_slug is null
      or internal.factory_benchmark_task_revision_stage_slug(p_workspace_id,p_factory_id,fact.task_revision_id) = p_stage_slug
  ), scope_slots as materialized (
    select distinct cell.task_revision_id,cell.repetition,cell.seed,cell.timeout_ms from cells cell where cell.eligibility = 'eligible'
  ), scope_counts as (
    select count(*) as slot_count,count(distinct task_revision_id) as tasks from scope_slots
  ), repetition_scope as (
    -- Freeze gives each repetition the same task revisions and timeout. An
    -- asymmetric historical repetition cannot sample a smaller or different set.
    select slot.repetition,count(*) as slot_count from scope_slots slot cross join scope_counts frozen
    group by slot.repetition,frozen.tasks
    having count(*) = frozen.tasks and count(distinct slot.task_revision_id) = frozen.tasks
      and min(slot.timeout_ms) = experiment.timeout_ms and max(slot.timeout_ms) = experiment.timeout_ms
  ), repetitions as (
    select cell.candidate_key,cell.repetition,
      count(*) filter (where cell.verdict = 'pass') as passes,
      count(*) filter (where cell.resolved) as resolved,
      count(*) filter (where cell.comparable and cell.cost_state in ('measured','priced')) as measured,
      sum(cell.cost_usd) as measured_usd
    from cells cell where cell.eligibility = 'eligible' group by cell.candidate_key,cell.repetition
  ), repeated as (
    select observed.candidate_key,
      count(*) filter (where observed.resolved = frozen.slot_count) as quality_repetitions,
      count(*) filter (where observed.measured = frozen.slot_count) as cost_repetitions,
      min(observed.passes::numeric * 10000 / frozen.slot_count) filter (where observed.resolved = frozen.slot_count) as min_pass_rate,
      max(observed.passes::numeric * 10000 / frozen.slot_count) filter (where observed.resolved = frozen.slot_count) as max_pass_rate,
      min(observed.measured_usd / frozen.slot_count) filter (where observed.measured = frozen.slot_count) as min_mean_usd,
      max(observed.measured_usd / frozen.slot_count) filter (where observed.measured = frozen.slot_count) as max_mean_usd
    from repetitions observed join repetition_scope frozen using (repetition) group by observed.candidate_key
  ), counts as (
    select cell.candidate_key,count(*) as planned,count(*) filter (where cell.eligibility = 'eligible') as eligible,
      count(*) filter (where cell.eligibility <> 'eligible') as excluded,count(*) filter (where cell.started) as started,
      count(*) filter (where cell.disposition in ('succeeded','failed','timed_out','canceled','unavailable')) as terminal,
      count(*) filter (where cell.comparable) as comparable,count(*) filter (where cell.resolved) as resolved,
      count(*) filter (where cell.verdict is not null) as scored,count(*) filter (where cell.verdict = 'pass') as pass,
      count(*) filter (where cell.verdict = 'fail') as fail,count(*) filter (where cell.known_nonpass) as nonpass,
      count(*) filter (where cell.verdict is not null and cell.judge_signature is null) as unverified_profiles,
      count(distinct cell.judge_signature) as profile_count,max(cell.judge_signature) as judge_signature,
      sum(cell.measured_usd) as measured_usd,sum(cell.estimated_usd) as estimated_usd,
      sum(cell.priced_usd) as priced_usd,sum(cell.cost_usd) as known_usd,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'measured') as measured_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'priced') as priced_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'estimated') as estimated_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'unavailable') as unavailable_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'pending') as pending_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'never_started') as never_started_trials
    from cells cell group by cell.candidate_key
  ), candidates as materialized (
    select candidate.comparison_position as position,candidate.harness,candidate.model,candidate.worker_runtime,
      candidate.canonical_model_key,candidate.price_revision_id,observed.*,frozen.slot_count,
      frozen.slot_count > 0 and observed.comparable = frozen.slot_count and observed.resolved = frozen.slot_count
        and observed.unverified_profiles = 0 as judge_coverage_complete,
      case when frozen.slot_count > 0 and observed.comparable = frozen.slot_count and observed.resolved = frozen.slot_count
        and observed.measured_trials + observed.priced_trials = frozen.slot_count
        then observed.known_usd / frozen.slot_count end as mean_usd,
      coalesce(spread.quality_repetitions,0) as quality_repetitions,coalesce(spread.cost_repetitions,0) as cost_repetitions,
      spread.min_pass_rate,spread.max_pass_rate,spread.min_mean_usd,spread.max_mean_usd,
      array_remove(array[
        case when scorer_revision is null then 'no_scorer' end,
        case when frozen.slot_count = 0 then 'no_eligible_trials' end,
        case when observed.comparable <> frozen.slot_count then 'incomplete_execution' end,
        case when observed.resolved <> frozen.slot_count then 'incomplete_quality' end,
        case when observed.unverified_profiles > 0 then 'unverified_judge_profile' end,
        case when observed.profile_count > 1 then 'mixed_judge_profile' end,
        case when observed.resolved < p_min_resolved_trials then 'insufficient_samples' end,
        case when frozen.slot_count > 0 and (observed.unavailable_trials + observed.pending_trials + observed.never_started_trials > 0
          or (observed.measured_trials + observed.priced_trials = frozen.slot_count and observed.known_usd is null))
          then 'unavailable_cost' end,
        case when observed.estimated_trials > 0 then 'estimated_cost' end,
        case when observed.resolved = frozen.slot_count and observed.resolved > 0
          and observed.pass * 10000 < frozen.slot_count * p_quality_floor_bps then 'below_quality_floor' end
      ],null) as reasons
    from public.factory_benchmark_experiment_candidates candidate
    join counts observed on observed.candidate_key = candidate.candidate_key
    left join repeated spread on spread.candidate_key = candidate.candidate_key
    cross join scope_counts frozen
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
  ), judge_scope as (
    -- A user's floor or missing price cannot change whether complete results used comparable judges.
    select coalesce(bool_or(candidate.profile_count > 1),false)
      or count(distinct candidate.judge_signature) > 1 as mixed
    from candidates candidate where candidate.judge_coverage_complete
  ), decisions as materialized (
    select candidate.*,case when calibration.mixed and candidate.judge_coverage_complete
        and not ('mixed_judge_profile' = any(candidate.reasons))
      then candidate.reasons || array['mixed_judge_profile'] else candidate.reasons end as exclusions
    from candidates candidate cross join judge_scope calibration
  ), rankable as materialized (
    select candidate.* from decisions candidate where cardinality(candidate.exclusions) = 0 and candidate.mean_usd is not null
  ), price_groups as (
    select known_usd,max(pass) as best_here from rankable group by known_usd
  ), earlier_prices as (
    select known_usd,best_here,max(best_here) over (order by known_usd
      rows between unbounded preceding and 1 preceding) as best_cheaper
    from price_groups
  ), best_by_quality as (
    select distinct on (pass) pass,candidate_key as best_candidate_key from rankable
    order by pass,known_usd,position nulls last,candidate_key
  ), classifications as materialized (
    select candidate.*,
      case when cardinality(candidate.exclusions) > 0 then 'excluded'
        when dominator.best_candidate_key is not null then 'dominated' else 'frontier' end as standing,
      dominator.best_candidate_key as dominator_key
    from decisions candidate left join earlier_prices price
      on cardinality(candidate.exclusions) = 0 and candidate.known_usd = price.known_usd
    left join best_by_quality dominator on dominator.pass = case
      when price.best_cheaper >= candidate.pass then price.best_cheaper
      when price.best_here > candidate.pass then price.best_here end
  ), winner_group as (
    select standing.known_usd,standing.pass from classifications standing where standing.standing = 'frontier'
    order by standing.known_usd,standing.pass desc limit 1
  ), winners as materialized (
    select standing.* from classifications standing join winner_group cheapest using (known_usd,pass)
    where standing.standing = 'frontier'
  ), winner_counts as (
    select count(*) as total,min(mean_usd) as mean_usd,min(pass) as pass,
      coalesce(bool_or(priced_trials > 0),false) as priced from winners
  ), decision as (
    select case
      when scorer_revision is null then 'no_scorer'
      when frozen.slot_count = 0 then 'no_eligible_trials'
      when exists (select 1 from public.factory_benchmark_schedules schedule
        where (schedule.workspace_id,schedule.factory_id,schedule.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
          and schedule.state in ('active','paused'))
        and exists (select 1 from cells cell where cell.eligibility = 'eligible' and cell.open_work) then 'comparison_in_progress'
      when calibration.mixed then 'mixed_judge_profile'
      when best.total = 0 then 'no_eligible_candidate'
      when best.total > 1 then 'equal_measured_cost_quality'
      else 'lowest_measured_cost' end as reason,best.total,best.mean_usd,best.pass,best.priced,frozen.slot_count
    from winner_counts best cross join scope_counts frozen cross join judge_scope calibration
  ), page as materialized (
    select * from classifications candidate
    where p_after_candidate_key is null or (coalesce(candidate.position,2147483647),candidate.candidate_key) >
      (coalesce(cursor_position,2147483647),p_after_candidate_key)
    order by candidate.position nulls last,candidate.candidate_key limit p_limit + 1
  ), visible as materialized (
    select * from page order by position nulls last,candidate_key limit p_limit
  ), boundary as (
    select candidate_key from visible where (select count(*) from page) > p_limit
    order by position desc nulls first,candidate_key desc limit 1
  ), scorer_rows as materialized (
    select revision.id,jsonb_build_object('id',revision.id,'scorerId',scorer.id,'name',scorer.name,'revisionNumber',revision.revision_number) as value
    from public.factory_benchmark_evaluation_dimensions selected
    join public.factory_scorer_revisions revision on (revision.workspace_id,revision.factory_id,revision.id) =
      (selected.workspace_id,selected.factory_id,selected.scorer_revision_id)
    join public.factory_scorers scorer on (scorer.workspace_id,scorer.factory_id,scorer.id) =
      (revision.workspace_id,revision.factory_id,revision.scorer_id)
    where (selected.workspace_id,selected.factory_id,selected.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
  )
  select jsonb_build_object('experimentId',p_experiment_id,'snapshotAt',statement_timestamp(),
    'suite',jsonb_build_object('id',suite.suite_id,'revisionId',suite.id,'revisionNumber',suite.revision_number,'name',suite.name),
    'policy',jsonb_build_object('revision','measured-or-priced-usd-v2','qualityFloorBps',p_quality_floor_bps,
      'minimumResolved',p_min_resolved_trials,'costBasis','execution_plus_selected_judge'),
    'scorer',(select value from scorer_rows where id = scorer_revision),
    'scorers',coalesce((select jsonb_agg(value order by id) from scorer_rows),'[]'::jsonb),
    'cohort',jsonb_build_object('plannedTrialCount',experiment.expected_trial_count,'eligibleTrialCount',experiment.eligible_trial_count,
      'excludedTrialCount',experiment.ineligible_trial_count,'eligibleSlotCount',frozen.slot_count,'taskRevisionCount',frozen.tasks,
      'repetitions',experiment.repetitions),
    'candidateCount',experiment.candidate_count,'frontierCount',(select count(*) from classifications where standing = 'frontier'),
    'recommendation',jsonb_build_object('status',case outcome.reason when 'lowest_measured_cost' then 'recommended'
        when 'equal_measured_cost_quality' then 'tied' else 'unavailable' end,'reason',outcome.reason,
      'candidates',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then coalesce((
        select jsonb_agg(jsonb_build_object('candidateKey',preview.candidate_key,'position',preview.position,
          'plannedHarness',preview.harness,'plannedModel',preview.model) order by preview.position nulls last,preview.candidate_key)
        from (select * from winners order by position nulls last,candidate_key limit 8) preview
      ),'[]'::jsonb) else '[]'::jsonb end,
      'candidateCount',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then outcome.total else 0 end,
      'meanCostUsd',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then trim_scale(outcome.mean_usd)::text end,
      'passRateBps',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality')
        then floor(outcome.pass::numeric * 10000 / nullif(outcome.slot_count,0))::integer end,
      'costProvenance',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality')
        then case when outcome.priced then 'priced' else 'measured' end end),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'candidateKey',item.candidate_key,'position',item.position,'plannedHarness',item.harness,'plannedModel',item.model,
      'plannedRuntime',item.worker_runtime,'canonicalModelKey',item.canonical_model_key,
      'priceRevision',(select jsonb_build_object('id',price.id,'revision',price.revision,'createdAt',price.created_at)
        from public.benchmark_model_price_revisions price
        where (price.workspace_id,price.id) = (p_workspace_id,item.price_revision_id)),
      'counts',jsonb_build_object('planned',item.planned,'eligible',item.eligible,'excluded',item.excluded,
        'started',item.started,'terminal',item.terminal,'comparable',item.comparable,'resolved',item.resolved,
        'scored',item.scored,'pass',item.pass,'fail',item.fail,'nonPassFailure',item.nonpass,'unresolved',item.slot_count-item.resolved),
      'quality',jsonb_build_object('passRateBps',case when item.resolved = item.slot_count
          then floor(item.pass::numeric * 10000 / nullif(item.slot_count,0))::integer end,
        'scoredPassRateBps',floor(item.pass::numeric * 10000 / nullif(item.scored,0))::integer),
      'cost',jsonb_build_object('measuredUsd',trim_scale(item.measured_usd)::text,'estimatedUsd',trim_scale(item.estimated_usd)::text,
        'meanCostUsd',trim_scale(item.mean_usd)::text,'measuredTrials',item.measured_trials,'estimatedTrials',item.estimated_trials,
        'unavailableTrials',item.unavailable_trials,'pendingTrials',item.pending_trials,'neverStartedTrials',item.never_started_trials,
        'pricedUsd',trim_scale(item.priced_usd)::text,'pricedTrials',item.priced_trials,
        'provenance',case when item.mean_usd is null then null when item.priced_trials > 0 then 'priced' else 'measured' end),
      'spread',jsonb_build_object('qualityRepetitions',item.quality_repetitions,'costRepetitions',item.cost_repetitions,
        'minPassRateBps',case when item.quality_repetitions >= 2 then floor(item.min_pass_rate)::integer end,
        'maxPassRateBps',case when item.quality_repetitions >= 2 then floor(item.max_pass_rate)::integer end,
        'minMeanCostUsd',case when item.cost_repetitions >= 2 then trim_scale(item.min_mean_usd)::text end,
        'maxMeanCostUsd',case when item.cost_repetitions >= 2 then trim_scale(item.max_mean_usd)::text end),
      'status',item.standing,'exclusions',item.exclusions,
      'isRecommended',outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') and winner.candidate_key is not null,
      'dominatedBy',case when rival.candidate_key is not null
        then jsonb_build_object('candidateKey',rival.candidate_key,'position',rival.position,
          'plannedHarness',rival.harness,'plannedModel',rival.model) end) order by item.position nulls last,item.candidate_key)
      from visible item left join classifications rival on rival.candidate_key = item.dominator_key
      left join winners winner on winner.candidate_key = item.candidate_key),'[]'::jsonb),
    'nextCursor',(select jsonb_build_object('candidateKey',candidate_key) from boundary)) into payload
  from public.factory_benchmark_suite_revisions suite cross join scope_counts frozen cross join decision outcome
  where (suite.workspace_id,suite.factory_id,suite.id) = (p_workspace_id,p_factory_id,experiment.suite_revision_id);
  return payload;
end;
$function$;

create function pg_temp.old_evidence_reason(workspace_id uuid, factory_id uuid, experiment_id uuid, candidate_key text, scorer_revision_ref text, constraints jsonb, p_stage_slug text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  scorer_ids uuid[];
  coverage record;
  latency_coverage record;
  max_cost numeric;
  max_latency integer;
begin
  if jsonb_typeof(constraints) is distinct from 'object'
    or not (constraints ?& array['qualityFloorBps','minResolvedTrials','maxMeanCostUsd','maxLatencyMs','minConfidenceBps'])
    or not coalesce(pg_input_is_valid(constraints->>'qualityFloorBps', 'integer'), false)
    or not coalesce(pg_input_is_valid(constraints->>'minResolvedTrials', 'integer'), false)
    or jsonb_typeof(constraints->'maxMeanCostUsd') not in ('number', 'null')
    or (constraints->>'maxLatencyMs' is not null and not pg_input_is_valid(constraints->>'maxLatencyMs', 'integer')) then
    return 'invalid_policy';
  end if;
  max_cost := (constraints->>'maxMeanCostUsd')::numeric;
  max_latency := (constraints->>'maxLatencyMs')::integer;
  if (constraints->>'qualityFloorBps')::integer not between 0 and 10000
    or (constraints->>'minResolvedTrials')::integer not between 2 and 10000
    or max_cost < 0 or max_latency < 1 then return 'invalid_policy'; end if;
  select array_agg(dimension.scorer_revision_id) into scorer_ids
  from public.factory_benchmark_evaluation_dimensions dimension
  where (dimension.workspace_id, dimension.factory_id, dimension.experiment_id) =
    (old_evidence_reason.workspace_id, old_evidence_reason.factory_id,
     old_evidence_reason.experiment_id)
    and (scorer_revision_ref is null or dimension.scorer_revision_id::text = scorer_revision_ref);
  if cardinality(scorer_ids) is distinct from 1 then return 'evidence_unavailable'; end if;

  select count(*) as eligible,
    count(*) filter (where cell.comparable and (cell.known_nonpass or cell.verdict is not null)) as resolved,
    count(*) filter (where cell.comparable and cell.verdict = 'pass') as passed,
    count(distinct cell.judge_signature) as judge_profiles,
    count(*) filter (where cell.verdict is not null and cell.judge_signature is null) as unverified,
    count(*) filter (where cell.cost_state in ('measured','priced') and cell.cost_usd is not null) as measured,
    avg(cell.cost_usd) filter (where cell.cost_state in ('measured','priced')) as mean_cost,
    coalesce(bool_or(cell.open_work), false) as pending
  into coverage
  from pg_temp.old_frontier_trial_facts(workspace_id, factory_id, experiment_id, scorer_ids[1], candidate_key) cell
  where cell.eligibility = 'eligible' and cell.candidate_key = old_evidence_reason.candidate_key
    and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
      old_evidence_reason.workspace_id, old_evidence_reason.factory_id,
      cell.task_revision_id) = p_stage_slug);
  if coverage.pending or coverage.eligible = 0 or coverage.resolved <> coverage.eligible
    or coverage.unverified > 0 or coverage.judge_profiles > 1 then
    return 'evidence_unavailable';
  end if;
  if coverage.resolved < (constraints->>'minResolvedTrials')::integer
    or coverage.passed * 10000 < coverage.eligible * (constraints->>'qualityFloorBps')::integer then
    return 'threshold_not_met';
  end if;
  if max_cost is not null then
    if coverage.measured <> coverage.eligible then return 'cost_unavailable'; end if;
    if coverage.mean_cost > max_cost then return 'threshold_not_met'; end if;
  end if;
  if max_latency is not null then
    select count(fact.wall_runtime_ms) as measured,
      ceil(percentile_cont(0.95) within group (order by fact.wall_runtime_ms)) as p95
    into latency_coverage
    from internal.factory_benchmark_comparison_trial_facts(workspace_id, factory_id, experiment_id, statement_timestamp(), candidate_key) fact
    where fact.eligibility = 'eligible' and fact.candidate_key = old_evidence_reason.candidate_key
      and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
        old_evidence_reason.workspace_id, old_evidence_reason.factory_id,
        fact.task_revision_id) = p_stage_slug);
    if latency_coverage.measured <> coverage.eligible then return 'latency_unavailable'; end if;
    if latency_coverage.p95 > max_latency then return 'threshold_not_met'; end if;
  end if;
  if constraints->>'minConfidenceBps' is not null then return 'confidence_unavailable'; end if;
  return null;
end;
$function$;

-- Registry: where the served model is read and whether the provider pins it.
select results_eq(
  $$select provider_id, observed_model_source, model_pinning from internal.benchmark_inference_providers
    order by provider_id$$,
  $$values ('openai'::text, 'response.model'::text, 'pinned'::text),
    ('openrouter', 'response.model', 'provider-unpinned')$$,
  'OpenAI is read from response.model and pinned; OpenRouter is read from response.model and unpinned');
select col_not_null('internal', 'benchmark_inference_providers', 'observed_model_source',
  'every provider states where its served model is read');
select col_not_null('internal', 'benchmark_inference_providers', 'model_pinning',
  'every provider states whether its model ids are pinned');

-- Rows that exist only inside this test transaction, as the table owner.
select lives_ok($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, observed_model_source, model_pinning)
  values ('fixture-unpinned', 'fixture-unpinned-v1', '^fixture-[a-z]+$', 'model+fingerprint', 'provider-unpinned'),
    ('fixture-versioned', 'fixture-versioned-v1', '^fv-[0-9]+$', 'modelVersion', 'pinned')$$,
  'the registry holds every observed model source and pinning mode the later providers need');
select throws_ok($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, observed_model_source)
  values ('fixture-bad-source', 'fixture-bad-source-v1', '^x$', 'response.id')$$,
  '23514', null, 'an unknown observed model source is refused');
select throws_ok($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, model_pinning)
  values ('fixture-bad-pinning', 'fixture-bad-pinning-v1', '^x$', 'floating')$$,
  '23514', null, 'an unknown pinning mode is refused');
select results_eq(
  $$select internal.benchmark_inference_model_key_pinning(model_key)
    from (values (1, 'openai/gpt-4.1-2025-04-14'), (2, 'fixture-unpinned/fixture-chat'),
      (3, 'fixture-versioned/fv-1'), (4, 'deepseek/deepseek-chat'), (5, 'openai'), (6, null)) input(seq, model_key)
    order by seq$$,
  $$values ('pinned'::text), ('provider-unpinned'), ('pinned'), (null), (null), (null)$$,
  'a canonical model key resolves to its provider''s pinning');
select ok(not has_function_privilege(role_name, function_name, 'EXECUTE'),
  format('%s cannot execute %s', role_name, function_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['internal.benchmark_inference_model_key_pinning(text)',
  'internal.factory_benchmark_trial_reported_identity(uuid)',
  'internal.factory_benchmark_trial_identity_keys(uuid)']) function_name;
select is((select array_agg(oid::regprocedure::text) from pg_proc where proname = 'finish_factory_benchmark_inference_request'),
  array['finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)'],
  'one settlement signature exists, so PostgREST resolves calls with or without a fingerprint');
select ok(has_function_privilege('service_role',
    'public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('anon',
    'public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)', 'EXECUTE'),
  'only the service role settles inference requests');

-- Shared helpers.
create function pg_temp.freeze(p_slot integer, p_definitions integer[], p_repetitions integer) returns jsonb
language sql as $$
  with pinned as (
    select jsonb_agg(jsonb_build_object('definitionRevisionId',pg_temp.live_id(revision.slot),
      'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd') order by revision.position) as candidates
    from unnest(p_definitions) with ordinality revision(slot,position)
  )
  select public.freeze_factory_benchmark_experiment_axes_with_evaluation(
    scope.workspace_id,scope.factory_id,scope.owner_id,pg_temp.live_id(p_slot),suite.id,policy.id,
    pinned.candidates,p_repetitions,211,120000,
    jsonb_build_object('scorerRevisionIds',(select jsonb_agg(id) from frontier_scorer),'budgetLimitUsd',20))
  from live_scope scope cross join live_suite suite cross join live_policy policy cross join pinned;
$$;
create function pg_temp.configure(p_slot integer, p_cap integer) returns jsonb language sql as $$
  select public.configure_factory_benchmark_live_schedule(scope.workspace_id,scope.factory_id,pg_temp.live_id(p_slot),
    scope.owner_id,(key.receipt->>'id')::uuid,0.2,0.1,50,1,p_cap)
  from live_scope scope cross join live_connection key;
$$;
create function pg_temp.frontier(p_slot integer, p_old boolean default false, p_limit integer default 50,
  p_floor integer default 8000, p_minimum integer default 2, p_stage text default null) returns jsonb
language sql as $$
  select case when p_old then pg_temp.old_frontier(workspace_id,factory_id,pg_temp.live_id(p_slot),owner_id,
      null,null,p_limit,p_floor,p_minimum,p_stage)
    else internal.factory_benchmark_frontier(workspace_id,factory_id,pg_temp.live_id(p_slot),owner_id,
      null,null,p_limit,p_floor,p_minimum,p_stage) end
  from live_scope;
$$;
create function pg_temp.item(p_slot integer, p_position integer) returns jsonb language sql as $$
  select item from jsonb_array_elements(pg_temp.frontier(p_slot)->'items') item
  where (item->>'position')::integer = p_position;
$$;
create function pg_temp.candidate_key(p_slot integer, p_position integer) returns text language sql as $$
  select candidate_key from public.factory_benchmark_experiment_candidates
  where experiment_id = pg_temp.live_id(p_slot) and comparison_position = p_position;
$$;
create function pg_temp.evidence(p_slot integer, p_position integer, p_old boolean default false,
  p_constraints jsonb default '{"qualityFloorBps":0,"minResolvedTrials":2,"maxMeanCostUsd":null,"maxLatencyMs":null,"minConfidenceBps":null}',
  p_stage text default null) returns text language sql as $$
  select case when p_old then pg_temp.old_evidence_reason(workspace_id,factory_id,pg_temp.live_id(p_slot),
      pg_temp.candidate_key(p_slot,p_position),null,p_constraints,p_stage)
    else internal.factory_model_routing_evidence_reason(workspace_id,factory_id,pg_temp.live_id(p_slot),
      pg_temp.candidate_key(p_slot,p_position),null,p_constraints,p_stage) end
  from live_scope;
$$;

update public.agent_jobs set scheduled_at = clock_timestamp() + interval '1 hour' where status = 'queued';

-- Pinned parity on a complete OpenAI comparison: five candidates, five
-- repetitions, with failures, a timeout, a missing cost and a judge retry.
select is(pg_temp.freeze(80,array[101,102,103,104,105],5)->>'expectedTrialCount','25','the pinned comparison freezes');
select pg_temp.configure(80,25);
select pg_temp.frontier_execute() from generate_series(1,25);
select is(public.reconcile_factory_benchmark_evaluations(100),23,'the pinned comparison admits its scores');
select pg_temp.frontier_score();

select is_empty($$select request.id from internal.factory_benchmark_inference_requests request
    join public.factory_benchmark_experiment_trials cell on cell.trial_id = request.trial_id
    where cell.experiment_id = pg_temp.live_id(80)
      and (request.model_pinning, request.observed_fingerprint) is distinct from ('pinned', null)$$,
  'pinned requests record their policy and no fingerprint');
select is_empty($$select receipt.id from internal.factory_benchmark_inference_receipts receipt
    join public.factory_benchmark_experiment_trials cell on cell.trial_id = receipt.trial_id
    where cell.experiment_id = pg_temp.live_id(80)
      and (receipt.model_pinning, receipt.reported_identity, receipt.observed_fingerprint) is distinct from
        ('pinned', 'single', null)$$,
  'pinned receipts have one identity and no fingerprint');

create function pg_temp.facts_differ(p_slot integer, p_scorer uuid) returns setof text language sql as $$
  with current as (
    select fact.*::text as row from live_scope scope cross join lateral
      internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(p_slot),p_scorer,null) fact
  ), previous as (
    select fact.*::text as row from live_scope scope cross join lateral
      pg_temp.old_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(p_slot),p_scorer,null) fact
  )
  (select row from current except all select row from previous)
  union all (select row from previous except all select row from current)
$$;
select is((select count(*) from live_scope scope cross join lateral
    internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(80),
      (select id from frontier_scorer),null) fact where fact.comparable), 25::bigint,
  'every pinned trial is comparable');
select is_empty($$select pg_temp.facts_differ(80, null)$$, 'pinned trial facts equal the previous body without a scorer');
select is_empty($$select pg_temp.facts_differ(80, (select id from frontier_scorer))$$,
  'pinned trial facts equal the previous body with the scorer');

select is(pg_temp.frontier(80), pg_temp.frontier(80, true), 'the pinned frontier equals the previous body');
select is(pg_temp.frontier(80, p_limit => 1), pg_temp.frontier(80, true, p_limit => 1),
  'a pinned frontier page equals the previous body');
select is(pg_temp.frontier(80, p_floor => 10000), pg_temp.frontier(80, true, p_floor => 10000),
  'a pinned frontier at a 100 percent floor equals the previous body');
select is(pg_temp.frontier(80, p_minimum => 6), pg_temp.frontier(80, true, p_minimum => 6),
  'a pinned frontier with a larger minimum equals the previous body');
select is(pg_temp.frontier(80, p_stage => 'review'), pg_temp.frontier(80, true, p_stage => 'review'),
  'a stage-matched pinned frontier equals the previous body');
-- The cohort of a stage counts only that stage's trials, so an unmatched
-- stage now has an empty cohort. Everything else equals the previous body.
select is(pg_temp.frontier(80, p_stage => 'missing') - 'cohort', pg_temp.frontier(80, true, p_stage => 'missing') - 'cohort',
  'an unmatched stage frontier equals the previous body apart from its cohort');
select is(pg_temp.frontier(80, p_stage => 'missing')->'cohort',
  (pg_temp.frontier(80, true, p_stage => 'missing')->'cohort')
    || '{"plannedTrialCount":0,"eligibleTrialCount":0,"excludedTrialCount":0}'::jsonb,
  'an unmatched stage frontier counts no trials in its cohort');
select is_empty($$select item from jsonb_array_elements(pg_temp.frontier(80)->'items') item
    where item ? 'modelIdentity' or item->'exclusions' ? 'model_identity_changed'$$,
  'pinned items carry no identity object and no identity exclusion');

create temp table evidence_constraints(seq integer, value jsonb);
insert into evidence_constraints values
  (1, '{"qualityFloorBps":0,"minResolvedTrials":2,"maxMeanCostUsd":null,"maxLatencyMs":null,"minConfidenceBps":null}'),
  (2, '{"qualityFloorBps":8000,"minResolvedTrials":2,"maxMeanCostUsd":null,"maxLatencyMs":null,"minConfidenceBps":null}'),
  (3, '{"qualityFloorBps":0,"minResolvedTrials":2,"maxMeanCostUsd":0.1,"maxLatencyMs":null,"minConfidenceBps":null}'),
  (4, '{"qualityFloorBps":0,"minResolvedTrials":2,"maxMeanCostUsd":null,"maxLatencyMs":600000,"minConfidenceBps":null}'),
  (5, '{"qualityFloorBps":0,"minResolvedTrials":6,"maxMeanCostUsd":null,"maxLatencyMs":null,"minConfidenceBps":null}'),
  (6, '{"qualityFloorBps":0,"minResolvedTrials":2,"maxMeanCostUsd":null,"maxLatencyMs":null,"minConfidenceBps":5000}'),
  (7, '{"qualityFloorBps":0}');
create temp table pinned_evidence as
select position, constraints.seq, stage,
  pg_temp.evidence(80, position, false, constraints.value, stage) as current,
  pg_temp.evidence(80, position, true, constraints.value, stage) as previous
from generate_series(1,5) position cross join evidence_constraints constraints
cross join (values (null::text), ('review'), ('missing')) stage(stage);
select is_empty($$select * from pinned_evidence where current is distinct from previous$$,
  'pinned routing evidence equals the previous body for every candidate, policy and stage');
select ok((select count(distinct coalesce(current, 'ready')) >= 4 from pinned_evidence),
  'the pinned evidence comparison covers several distinct outcomes');

-- Write-path parity. One running OpenAI trial; each script runs in a
-- subtransaction, records what it saw, and rolls back.
select pg_temp.freeze(84,array[101,102],1);
select pg_temp.configure(84,1);
create function pg_temp.open_live_trial() returns table(trial_id uuid, job_id uuid, run_id uuid, attempt_count integer,
  sandbox_id text) language plpgsql as $$
declare
  dispatch record;
  claim jsonb;
  trial public.factory_benchmark_trials;
  nonce text;
begin
  if public.reconcile_factory_benchmark_schedules(10) is distinct from 1 then raise exception 'Expected one trial.'; end if;
  select * into strict dispatch from public.claim_next_worker_dispatch(true,10,3,1800000);
  if not public.begin_worker_dispatch(dispatch.job_id,dispatch.attempt_count,dispatch.workflow_id)
  then raise exception 'Could not begin the dispatch.'; end if;
  claim := public.start_factory_benchmark_live_trial(dispatch.job_id,dispatch.attempt_count,
    clock_timestamp()+interval '2 minutes','workerd');
  select * into strict trial from public.factory_benchmark_trials where id = (claim#>>'{identity,trialId}')::uuid;
  nonce := encode(sha256(convert_to('identity-' || trial.id::text,'UTF8')),'hex');
  sandbox_id := 'sbx_identity_' || replace(trial.id::text,'-','');
  if not public.arm_factory_benchmark_live_sandbox_binding(trial.id,trial.job_id,trial.run_id,trial.attempt_count,nonce,
      clock_timestamp()+interval '20 seconds')
    or not public.consume_factory_benchmark_live_sandbox_binding(nonce,'team_live','prj_live',sandbox_id)
  then raise exception 'Could not bind the sandbox.'; end if;
  perform public.open_factory_benchmark_replay_execution(trial.workspace_id,trial.factory_id,trial.actor_user_id,
    trial.id,trial.task_revision_id,trial.policy_revision_id,trial.policy_digest,repeat('a',64));
  if not public.enable_factory_benchmark_live_inference(trial.id,trial.job_id,trial.run_id,trial.attempt_count,sandbox_id,
    repeat('b',64),repeat('c',64),repeat('a',64)) then raise exception 'Could not enable inference.'; end if;
  return query select trial.id,trial.job_id,trial.run_id,trial.attempt_count,sandbox_id;
end;
$$;
create temp table live_trial as select * from pg_temp.open_live_trial();

create function pg_temp.begin_request(p_old boolean) returns jsonb language sql as $$
  select case when p_old then pg_temp.old_begin_inference_request('team_live','prj_live',live.sandbox_id,repeat('d',64))
    else public.begin_factory_benchmark_inference_request('team_live','prj_live',live.sandbox_id,repeat('d',64)) end
  from live_trial live;
$$;
create function pg_temp.settle(p_old boolean, p_request uuid, p_status text, p_model text,
  p_input integer default null, p_output integer default null, p_cached integer default null,
  p_reasoning integer default null) returns boolean language sql as $$
  select case when p_old then pg_temp.old_finish_inference_request(p_request,p_status,p_model,p_input,p_output,p_cached,p_reasoning)
    else public.finish_factory_benchmark_inference_request(p_request,p_status,p_model,p_input,p_output,p_cached,p_reasoning) end;
$$;
create function pg_temp.close(p_old boolean) returns jsonb language sql as $$
  select case when p_old then pg_temp.old_close_live_inference(live.trial_id,live.job_id,live.run_id,live.attempt_count)
    else public.close_factory_benchmark_live_inference(live.trial_id,live.job_id,live.run_id,live.attempt_count) end
  from live_trial live;
$$;
-- The observable state, without generated ids and clock times.
create function pg_temp.settlement_state(p_requests uuid[]) returns jsonb language sql as $$
  select jsonb_build_object(
    'requests',(select jsonb_agg(jsonb_build_object('ordinal',array_position(p_requests,request.id),
        'status',request.status,'expected',request.expected_model,'observed',request.observed_model,
        'input',request.input_tokens,'output',request.output_tokens,'cached',request.cached_input_tokens,
        'reasoning',request.reasoning_output_tokens,'finished',request.finished_at is not null)
      order by array_position(p_requests,request.id))
      from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)),
    'receipt',(select to_jsonb(receipt) - array['id','trial_id','created_at','model_pinning','observed_fingerprint',
        'reported_identity']
      from internal.factory_benchmark_inference_receipts receipt join live_trial live using (trial_id)),
    'run',(select jsonb_build_object('input',run.input_tokens,'output',run.output_tokens,'provenance',run.token_provenance)
      from public.agent_runs run join live_trial live on live.run_id = run.id));
$$;
create function pg_temp.pinned_script(p_old boolean) returns jsonb language plpgsql as $$
declare
  permits jsonb := '[]';
  ids uuid[] := '{}';
  results jsonb := '[]';
  closed jsonb := '[]';
  saved jsonb;
  permit jsonb;
begin
  begin
    for i in 1..5 loop
      permit := pg_temp.begin_request(p_old);
      ids := ids || (permit->>'requestId')::uuid;
      permits := permits || (permit - 'requestId');
    end loop;
    results := results || jsonb_build_array(
      pg_temp.settle(p_old,ids[1],'completed','gpt-4.1-2025-04-14',40,12,16,5),
      pg_temp.settle(p_old,ids[1],'completed','gpt-4.1-2025-04-14',40,12,16,5),
      pg_temp.settle(p_old,ids[1],'completed','gpt-5-2025-08-07',40,12,16,5),
      pg_temp.settle(p_old,ids[2],'completed','gpt-5-2025-08-07',10,4),
      pg_temp.settle(p_old,ids[2],'completed',null,10,4),
      pg_temp.settle(p_old,ids[2],'failed','gpt-5-2025-08-07',10,4),
      pg_temp.settle(p_old,ids[2],'failed','gpt-4.1-2025-04-14',10,4),
      pg_temp.settle(p_old,ids[3],'unavailable',null),
      pg_temp.settle(p_old,ids[3],'weird',null),
      pg_temp.settle(p_old,ids[4],'completed','gpt-4.1-2025-04-14',10,4,11,null),
      pg_temp.settle(p_old,ids[4],'failed',repeat('g',201),10,4));
    closed := closed || pg_temp.close(p_old) || pg_temp.close(p_old);
    results := results || jsonb_build_array(
      pg_temp.settle(p_old,ids[5],'failed','gpt-4.1-2025-04-14',30,8,0,3),
      pg_temp.settle(p_old,ids[5],'failed','gpt-4.1-2025-04-14',30,8,0,3),
      pg_temp.settle(p_old,ids[5],'failed','gpt-4.1-2025-04-14',30,8,1,3),
      -- A late model without usage is refused for a pinned request (20261214125000).
      pg_temp.settle(p_old,ids[3],'failed','gpt-4.1-2025-04-14'),
      pg_temp.settle(p_old,ids[3],'unavailable','gpt-4.1-2025-04-14'),
      pg_temp.settle(p_old,ids[3],'failed',null,5,2),
      pg_temp.settle(p_old,ids[3],'failed','gpt-4.1-2025-04-14'),
      pg_temp.settle(p_old,ids[5],'failed','gpt-4.1-2025-04-14'),
      pg_temp.settle(p_old,ids[4],'completed','gpt-5-2025-08-07',7,3),
      pg_temp.settle(p_old,ids[4],'failed','gpt-4.1-2025-04-14',7,3));
    saved := jsonb_build_object('permits',permits,'results',results,
      'closed',(select jsonb_agg(value - 'inferenceReceiptId') from jsonb_array_elements(closed)),
      'sameReceipt',closed->0 = closed->1,'afterClose',pg_temp.begin_request(p_old),
      'state',pg_temp.settlement_state(ids),
      'newColumns',(select jsonb_agg(distinct jsonb_build_array(request.model_pinning,request.observed_fingerprint))
        from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)));
    raise exception using errcode = 'QR001', message = 'Roll back the pinned settlement script.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
create temp table pinned_scripts as select pg_temp.pinned_script(false) as current, pg_temp.pinned_script(true) as previous;
select is((select current - 'newColumns' from pinned_scripts), (select previous - 'newColumns' from pinned_scripts),
  'pinned permits, settlement, receipts, late usage and run usage equal the previous bodies');
select is((select current->'newColumns' from pinned_scripts), '[["pinned", null]]'::jsonb,
  'pinned requests snapshot their policy and record no fingerprint');
select is((select current#>'{results}' from pinned_scripts),
  '[true,true,false,false,false,false,true,true,false,false,false,true,true,false,false,false,true,false,false,false,true]'::jsonb,
  'the pinned script exercises accepted and refused settlements');
select is((select current#>'{closed,0}' from pinned_scripts), '{"observedModel":"gpt-4.1-2025-04-14"}'::jsonb,
  'a pinned receipt keeps its earlier shape');

-- A fingerprint is refused for a provider whose source reports none.
create function pg_temp.pinned_fingerprint_refused() returns jsonb language plpgsql as $$
declare
  request_id uuid;
  saved jsonb;
begin
  begin
    request_id := (pg_temp.begin_request(false)->>'requestId')::uuid;
    saved := jsonb_build_object('settled',public.finish_factory_benchmark_inference_request(request_id,
      'completed','gpt-4.1-2025-04-14',40,12,null,null,'fp_openai'));
    -- A statement of its own: a query beside the call would still read the row from before it.
    saved := saved || jsonb_build_object('untouched',
      (select status = 'started' and observed_model is null and observed_fingerprint is null
        from internal.factory_benchmark_inference_requests where id = request_id));
    saved := saved || jsonb_build_object('withoutFingerprint',
      public.finish_factory_benchmark_inference_request(request_id,'completed','gpt-4.1-2025-04-14',40,12));
    raise exception using errcode = 'QR001', message = 'Roll back.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.pinned_fingerprint_refused(), '{"settled":false,"untouched":true,"withoutFingerprint":true}'::jsonb,
  'a pinned provider read from response.model cannot record a fingerprint');

-- The table still refuses a pinned completion with another model.
select throws_ok($$update internal.factory_benchmark_inference_requests set observed_model = 'gpt-5-2025-08-07'
    where id = (select request.id from internal.factory_benchmark_inference_requests request
      join public.factory_benchmark_experiment_trials cell on cell.trial_id = request.trial_id
      where cell.experiment_id = pg_temp.live_id(80) and request.status = 'completed' limit 1)$$,
  '23514', null, 'a pinned completed request must keep its requested model');
select throws_ok($$update internal.factory_benchmark_inference_receipts set observed_model = null
    where id = (select receipt.id from internal.factory_benchmark_inference_receipts receipt
      join public.factory_benchmark_experiment_trials cell on cell.trial_id = receipt.trial_id
      where cell.experiment_id = pg_temp.live_id(80) limit 1)$$,
  '23514', null, 'a pinned receipt keeps its one model');
select throws_ok($$update internal.factory_benchmark_inference_receipts set reported_identity = 'mixed'
    where id = (select receipt.id from internal.factory_benchmark_inference_receipts receipt
      join public.factory_benchmark_experiment_trials cell on cell.trial_id = receipt.trial_id
      where cell.experiment_id = pg_temp.live_id(80) limit 1)$$,
  '23514', null, 'a pinned receipt cannot claim a mixed identity');

-- A registered provider's identity policy never changes (20261214125000).
select throws_ok($$update internal.benchmark_inference_providers set model_pinning = 'provider-unpinned'
    where provider_id = 'openai'$$,
  'PT409', 'A benchmark inference provider''s model identity policy cannot change.',
  'a provider''s model pinning cannot change');
select throws_ok($$update internal.benchmark_inference_providers set observed_model_source = 'model+fingerprint'
    where provider_id = 'openai'$$,
  'PT409', 'A benchmark inference provider''s model identity policy cannot change.',
  'a provider''s observed model source cannot change');
select throws_ok($$update internal.benchmark_inference_providers
    set model_id_pattern = '^gpt-.*$', model_pinning = 'provider-unpinned' where provider_id = 'openai'$$,
  'PT409', 'A benchmark inference provider''s model identity policy cannot change.',
  'a policy change is refused alongside another change');
select is((select (model_id_pattern, observed_model_source, model_pinning)::text
    from internal.benchmark_inference_providers where provider_id = 'openai'),
  '(^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$,response.model,pinned)',
  'a refused update leaves the provider as it was');
create function pg_temp.provider_update(p_sql text) returns text language plpgsql as $$
declare
  saved text;
begin
  begin
    execute p_sql;
    select (model_id_pattern, observed_model_source, model_pinning)::text into saved
    from internal.benchmark_inference_providers where provider_id = 'openai';
    raise exception using errcode = 'QR001', message = 'Roll back the provider update.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.provider_update($$update internal.benchmark_inference_providers
    set model_id_pattern = '^gpt-[0-9]+$' where provider_id = 'openai'$$),
  '(^gpt-[0-9]+$,response.model,pinned)', 'another column still changes as before');
select is(pg_temp.provider_update($$update internal.benchmark_inference_providers
    set model_pinning = 'pinned', observed_model_source = 'response.model' where provider_id = 'openai'$$),
  '(^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$,response.model,pinned)',
  'writing the same policy is not a change');
select is(pg_temp.provider_update($$insert into internal.benchmark_inference_providers
    (provider_id, runner_revision, model_id_pattern, observed_model_source, model_pinning)
  values ('fixture-new', 'fixture-new-v1', '^fn-[0-9]+$', 'model+fingerprint', 'provider-unpinned')$$),
  '(^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$,response.model,pinned)',
  'a new provider row still declares its own policy');
select ok(not has_function_privilege(role_name, 'internal.keep_benchmark_inference_identity_policy()', 'EXECUTE'),
  format('%s cannot execute the identity policy guard', role_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name;

-- The provider-unpinned path. Inside this transaction only, OpenAI is
-- declared provider-unpinned with a model+fingerprint source: the qualified
-- runner is the only one that can run a live trial end to end. The guard
-- above forbids that change, so this fixture lifts it for the one statement.
alter table internal.benchmark_inference_providers disable trigger keep_benchmark_inference_identity_policy;
update internal.benchmark_inference_providers
set observed_model_source = 'model+fingerprint', model_pinning = 'provider-unpinned'
where provider_id = 'openai';
alter table internal.benchmark_inference_providers enable trigger keep_benchmark_inference_identity_policy;

-- requests: [{status, model, fingerprint, input, output}] with 'open' never
-- settled; late: the same for requests settled after close, by ordinal.
create function pg_temp.unpinned_script(p_requests jsonb, p_late jsonb default '[]') returns jsonb
language plpgsql as $$
declare
  ids uuid[] := '{}';
  results jsonb := '[]';
  usage jsonb;
  closed jsonb;
  saved jsonb;
begin
  begin
    for usage in select value from jsonb_array_elements(p_requests) loop
      -- An entry with an ordinal settles that earlier request again.
      if not usage ? 'ordinal' then
        ids := ids || (pg_temp.begin_request(false)->>'requestId')::uuid;
      end if;
      if usage->>'status' <> 'open' then
        results := results || to_jsonb(public.finish_factory_benchmark_inference_request(
          ids[coalesce((usage->>'ordinal')::integer,cardinality(ids))],
          usage->>'status',usage->>'model',(usage->>'input')::integer,(usage->>'output')::integer,null,null,
          usage->>'fingerprint'));
      end if;
    end loop;
    closed := pg_temp.close(false);
    for usage in select value from jsonb_array_elements(p_late) loop
      results := results || to_jsonb(public.finish_factory_benchmark_inference_request(ids[(usage->>'ordinal')::integer],
        usage->>'status',usage->>'model',(usage->>'input')::integer,(usage->>'output')::integer,null,null,
        usage->>'fingerprint'));
    end loop;
    saved := jsonb_build_object('results',results,'closed',closed - 'inferenceReceiptId',
      'receipt',(select jsonb_build_object('pinning',receipt.model_pinning,'model',receipt.observed_model,
          'fingerprint',receipt.observed_fingerprint,'identity',receipt.reported_identity,
          'requests',receipt.request_count,'unavailable',receipt.unavailable_usage_count)
        from internal.factory_benchmark_inference_receipts receipt join live_trial live using (trial_id)),
      'requests',(select jsonb_agg(jsonb_build_array(request.model_pinning,request.status,request.observed_model,
          request.observed_fingerprint) order by array_position(ids,request.id))
        from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)));
    raise exception using errcode = 'QR001', message = 'Roll back the unpinned settlement script.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;

select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":30,"output":8}]'),
  '{"results":[true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","completed","moving-chat","fp_a"]]}'::jsonb,
  'a provider-unpinned trial records the reported model, even another name, and its single identity');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","input":40,"output":12},
      {"status":"completed","model":"moving-chat","input":30,"output":8}]')->'receipt',
  '{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"single","requests":2,"unavailable":0}'::jsonb,
  'a missing fingerprint is a value of its own: requests without one share an identity');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"completed","model":"moving-chat","input":30,"output":8}]')->'receipt',
  '{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":0}'::jsonb,
  'a fingerprint and a missing fingerprint are different identities');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"completed","model":"gpt-4.1-2025-04-14","fingerprint":"fp_a","input":30,"output":8}]')->'closed',
  '{"observedModel":null,"modelPinning":"provider-unpinned","observedFingerprint":null,"reportedIdentity":"mixed"}'::jsonb,
  'a trial whose requests reported two models keeps a receipt with a mixed identity and no model');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"status":"failed","model":"moving-chat","fingerprint":"fp_b","input":3,"output":1}]')->'receipt'->>'identity',
  'mixed', 'a failed request that reported a model is part of the trial identity');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b","input":30,"output":8}]'),
  '{"results":[true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_b"]]}'::jsonb,
  'a late model joins the receipt identity');
select is(pg_temp.unpinned_script(jsonb_build_array(
    '{"status":"failed","fingerprint":"fp_a","input":40,"output":12}'::jsonb,
    '{"status":"completed","model":"moving-chat","fingerprint":"","input":40,"output":12}'::jsonb,
    jsonb_build_object('status','completed','model','moving-chat','fingerprint',repeat('f',201),'input',40,'output',12),
    '{"status":"completed","input":40,"output":12}'::jsonb)),
  '{"results":[false,false,false,false],"closed":null,"receipt":null,
    "requests":[["provider-unpinned","unavailable",null,null],["provider-unpinned","unavailable",null,null],
      ["provider-unpinned","unavailable",null,null],["provider-unpinned","unavailable",null,null]]}'::jsonb,
  'a fingerprint needs a model and at most 200 characters, a completion still needs a model, and refusals record nothing');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},
      {"ordinal":1,"status":"completed","model":"moving-chat","fingerprint":"fp_b","input":40,"output":12},
      {"ordinal":1,"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12}]')->'results',
  '[true,false,true]'::jsonb,
  'a retry with another fingerprint is not the same settlement; an identical retry is');

-- A response that changes model is refused by the relay after the first
-- model's output was delivered. The request keeps the second model as its
-- conflicting model, which counts as one more identity of the trial, whatever
-- the other requests report. p_after_close records it once the receipt exists.
create function pg_temp.conflict_script(p_after_close boolean) returns jsonb language plpgsql as $$
declare
  switched uuid;
  retried uuid;
  results jsonb := '{}';
  saved jsonb;
begin
  begin
    switched := (pg_temp.begin_request(false)->>'requestId')::uuid;
    results := results || jsonb_build_object('beforeSettlement',
      public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-next'));
    perform public.finish_factory_benchmark_inference_request(switched,'failed','moving-chat');
    results := results || jsonb_build_object('sameModel',
      public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat'));
    retried := (pg_temp.begin_request(false)->>'requestId')::uuid;
    perform public.finish_factory_benchmark_inference_request(retried,'completed','moving-chat',40,12);
    if p_after_close then perform pg_temp.close(false); end if;
    results := results || jsonb_build_object(
      'singleBefore',(select reported.reported_identity
        from live_trial live cross join lateral internal.factory_benchmark_trial_reported_identity(live.trial_id) reported),
      'recorded',public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-next'));
    results := results || jsonb_build_object(
      'again',public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-next'),
      'another',public.record_factory_benchmark_inference_model_conflict(switched,'moving-chat-third'),
      'empty',public.record_factory_benchmark_inference_model_conflict(switched,''),
      'unknown',public.record_factory_benchmark_inference_model_conflict(gen_random_uuid(),'moving-chat-next'));
    if not p_after_close then perform pg_temp.close(false); end if;
    saved := results || jsonb_build_object(
      'receipt',(select jsonb_build_array(receipt.observed_model,receipt.observed_fingerprint,receipt.reported_identity)
        from internal.factory_benchmark_inference_receipts receipt join live_trial live using (trial_id)),
      'keys',(select count(*) from live_trial live
        cross join lateral internal.factory_benchmark_trial_identity_keys(live.trial_id)),
      'requests',(select jsonb_agg(jsonb_build_array(request.status,request.observed_model,request.conflicting_model)
          order by request.started_at)
        from internal.factory_benchmark_inference_requests request join live_trial live using (trial_id)));
    raise exception using errcode = 'QR001', message = 'Roll back the conflict script.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.conflict_script(p_after_close),
  '{"beforeSettlement":false,"sameModel":false,"singleBefore":"single","recorded":true,"again":true,
    "another":false,"empty":false,"unknown":false,
    "receipt":[null,null,"mixed"],"keys":2,
    "requests":[["failed","moving-chat","moving-chat-next"],["completed","moving-chat",null]]}'::jsonb,
  format('a model change inside one response makes the trial mixed although the retry reports the first model (after close: %s)',
    p_after_close))
from unnest(array[false,true]) p_after_close;
select throws_ok($$update internal.factory_benchmark_inference_requests set conflicting_model = observed_model
    where observed_model is not null$$, '23514', null, 'a conflicting model differs from the observed model');
select throws_ok($$update internal.factory_benchmark_inference_requests set conflicting_model = 'gpt-5-2025-08-07'
    where model_pinning = 'pinned'$$, '23514', null, 'a pinned request has no conflicting model');
select ok(not has_function_privilege(role_name,
    'public.record_factory_benchmark_inference_model_conflict(uuid,text)', 'EXECUTE'),
  format('%s cannot record a model conflict', role_name))
from unnest(array['anon', 'authenticated']) role_name;
select ok(has_function_privilege('service_role',
    'public.record_factory_benchmark_inference_model_conflict(uuid,text)', 'EXECUTE'),
  'the relay can record a model conflict');

-- Late identity without usage (20261214125000).
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b"}]'),
  '{"results":[true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":1},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_b"]]}'::jsonb,
  'a late identity without usage is recorded and joins the receipt identity, leaving usage unavailable');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"unavailable","model":"moving-chat","fingerprint":"fp_a"}]')->'receipt',
  '{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":1}'::jsonb,
  'a matching late identity keeps a single receipt identity');
select is(pg_temp.unpinned_script(
    '[{"status":"open"}]',
    '[{"ordinal":1,"status":"failed","model":"moving-chat","fingerprint":"fp_a"}]')->'receipt',
  'null'::jsonb, 'a late identity on a trial without a receipt records no receipt');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"},
      {"ordinal":2,"status":"failed","input":30,"output":8},
      {"ordinal":2,"status":"failed","input":30,"output":8},
      {"ordinal":2,"status":"failed","input":31,"output":8}]'),
  '{"results":[true,true,true,true,false],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_a"]]}'::jsonb,
  'usage alone still settles once after a late identity; other usage is refused');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b","input":30,"output":8},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a","input":30,"output":8},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a","input":30,"output":8},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"}]'),
  '{"results":[true,true,false,true,true,true],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":0},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_a"]]}'::jsonb,
  'usage with the same identity settles once after a late identity; another identity is refused');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b"},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_a"},
      {"ordinal":2,"status":"failed","model":"other-chat","fingerprint":"fp_b"},
      {"ordinal":2,"status":"failed","model":"moving-chat"},
      {"ordinal":2,"status":"failed","model":"moving-chat","fingerprint":"fp_b"},
      {"ordinal":2,"status":"completed","model":"moving-chat","fingerprint":"fp_b"}]'),
  '{"results":[true,true,false,false,false,true,false],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":null,"identity":"mixed","requests":2,"unavailable":1},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable","moving-chat","fp_b"]]}'::jsonb,
  'a late identity never replaces a recorded one; only the same identity is accepted again');
select is(pg_temp.unpinned_script(
    '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12},{"status":"open"}]',
    '[{"ordinal":2,"status":"failed","fingerprint":"fp_b"},
      {"ordinal":1,"status":"failed","model":"moving-chat","fingerprint":"fp_b"}]'),
  '{"results":[true,false,false],
    "closed":{"observedModel":"moving-chat","modelPinning":"provider-unpinned","observedFingerprint":"fp_a","reportedIdentity":"single"},
    "receipt":{"pinning":"provider-unpinned","model":"moving-chat","fingerprint":"fp_a","identity":"single","requests":2,"unavailable":1},
    "requests":[["provider-unpinned","completed","moving-chat","fp_a"],["provider-unpinned","unavailable",null,null]]}'::jsonb,
  'a late fingerprint needs its model, and a completed request takes no late identity');
create function pg_temp.late_identity_untouched() returns jsonb language plpgsql as $$
declare
  request_id uuid;
  before jsonb;
  saved jsonb;
begin
  begin
    request_id := (pg_temp.begin_request(false)->>'requestId')::uuid;
    perform pg_temp.close(false);
    select to_jsonb(request) - array['observed_model','observed_fingerprint'] into before
    from internal.factory_benchmark_inference_requests request where id = request_id;
    -- Settle first, then read the request in a separate statement: a query in
    -- the settling statement would still see the request as it was before.
    saved := jsonb_build_object('settled',public.finish_factory_benchmark_inference_request(request_id,'failed',
        'moving-chat',null,null,null,null,'fp_a'));
    saved := saved || jsonb_build_object('unchanged',(select to_jsonb(request) - array['observed_model','observed_fingerprint'] = before
        from internal.factory_benchmark_inference_requests request where id = request_id),
      'identity',(select jsonb_build_array(request.observed_model,request.observed_fingerprint)
        from internal.factory_benchmark_inference_requests request where id = request_id));
    raise exception using errcode = 'QR001', message = 'Roll back.';
  exception when sqlstate 'QR001' then
    return saved;
  end;
end;
$$;
select is(pg_temp.late_identity_untouched(),
  '{"settled":true,"unchanged":true,"identity":["moving-chat","fp_a"]}'::jsonb,
  'a late identity leaves status, finish time and usage of the request untouched');

-- Release the write-path trial before the provider-unpinned comparison runs.
select is(pg_temp.close(false)->>'inferenceReceiptId', null, 'the unused write-path trial has no receipt');
select ok(public.fail_factory_benchmark_trial(trial_id,job_id,attempt_count,run_id,'provider_receipt_unavailable'),
  'the write-path trial settles') from live_trial;

-- A provider-unpinned comparison: two candidates, two repetitions, each trial
-- reporting another name than the requested one, with one fingerprint.
select public.reconcile_factory_benchmark_evaluations(100);
select pg_temp.frontier_score();
select is(pg_temp.freeze(86,array[101,102],2)->>'expectedTrialCount','4','the provider-unpinned comparison freezes');
select pg_temp.configure(86,4);
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":0,"constant":null}'::jsonb,
  'before any trial resolves the candidate is labelled provider-unpinned with no identity yet');
select is(pg_temp.item(86,1)->'exclusions' ? 'model_identity_changed', false,
  'an unknown identity is not yet a change');
select pg_temp.frontier_execute(p_requests =>
  '[{"status":"completed","model":"moving-chat","fingerprint":"fp_a","input":40,"output":12}]')
from generate_series(1,4);
select is(public.reconcile_factory_benchmark_evaluations(100),4,'provider-unpinned outputs admit their scores');
select pg_temp.frontier_score();

select is((select count(*) from live_scope scope cross join lateral
    internal.factory_benchmark_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(86),
      (select id from frontier_scorer),null) fact where fact.comparable), 4::bigint,
  'provider-unpinned trials are comparable on their recorded identity');
select is((select count(*) from live_scope scope cross join lateral
    pg_temp.old_frontier_trial_facts(scope.workspace_id,scope.factory_id,pg_temp.live_id(86),
      (select id from frontier_scorer),null) fact where fact.comparable), 0::bigint,
  'the previous body would have refused them for not repeating the requested name');
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":1,"constant":true}'::jsonb,
  'a constant identity is labelled provider-unpinned and constant');
select is(pg_temp.item(86,1)->'exclusions', '[]'::jsonb, 'a constant identity is not excluded');
select is(pg_temp.evidence(86,1), null, 'a constant provider-unpinned candidate can be routing evidence');
select is(pg_temp.evidence(86,1,p_stage => 'review'), null, 'stage-matched evidence keeps a constant identity');
select is(pg_temp.evidence(86,1,p_stage => 'missing'), 'evidence_unavailable', 'the stage filter still applies');
select is(pg_temp.frontier(86,p_stage => 'review')#>'{items,0,modelIdentity}',
  '{"pinning":"provider-unpinned","identityCount":1,"constant":true}'::jsonb,
  'the stage-matched frontier labels the candidate too');

-- One trial of the second candidate now reports another fingerprint.
create temp table changed_trial as
select cell.trial_id from public.factory_benchmark_experiment_trials cell
join public.factory_benchmark_experiment_candidates candidate using (workspace_id,factory_id,experiment_id,candidate_key)
where cell.experiment_id = pg_temp.live_id(86) and candidate.comparison_position = 2 order by cell.repetition limit 1;
update internal.factory_benchmark_inference_requests set observed_fingerprint = 'fp_b'
where trial_id = (select trial_id from changed_trial);
select is(pg_temp.item(86,2)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'a changed identity is reported with its identity count');
select is(pg_temp.item(86,2)->>'status', 'excluded', 'a candidate whose identity changed is excluded');
select ok(pg_temp.item(86,2)->'exclusions' ? 'model_identity_changed', 'the exclusion names the identity change');
select is(pg_temp.item(86,2)->>'isRecommended', 'false', 'a candidate whose identity changed is never recommended');
select ok(not exists (select 1 from jsonb_array_elements(pg_temp.frontier(86)#>'{recommendation,candidates}') winner
    where (winner->>'position')::integer = 2), 'the recommendation does not include it');
select is(pg_temp.evidence(86,2), 'evidence_unavailable', 'a changed identity is unavailable routing evidence');
select is(pg_temp.evidence(86,2,p_stage => 'review'), 'evidence_unavailable',
  'a changed identity is unavailable stage-matched evidence');
select is(pg_temp.evidence(86,2,true), 'evidence_unavailable',
  'the previous evidence body refused the candidate too: no trial repeated the requested name, so none was comparable');
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":1,"constant":true}'::jsonb,
  'the other candidate is unaffected');

-- A missing fingerprint is a different identity, not a wildcard.
update internal.factory_benchmark_inference_requests set observed_fingerprint = null
where trial_id = (select cell.trial_id from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.experiment_id = pg_temp.live_id(86) and candidate.comparison_position = 1 order by cell.repetition limit 1);
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'a trial that reported no fingerprint differs from one that reported a fingerprint');
select is(pg_temp.evidence(86,1), 'evidence_unavailable', 'and is then unavailable routing evidence');

-- A trial whose own requests reported two identities.
update internal.factory_benchmark_inference_requests set observed_fingerprint = 'fp_a'
where trial_id in (select trial_id from public.factory_benchmark_experiment_trials where experiment_id = pg_temp.live_id(86));
select is(pg_temp.item(86,2)->'modelIdentity'->>'constant', 'true', 'the restored identity is constant again');
insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model,observed_model,
  observed_fingerprint,status,finished_at,model_pinning)
select trial_id,repeat('e',64),'gpt-4.1-2025-04-14','moving-chat','fp_c','failed',clock_timestamp(),'provider-unpinned'
from changed_trial;
select is(pg_temp.item(86,2)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'a trial that reported two identities makes the candidate inconstant');
select is(pg_temp.evidence(86,2), 'evidence_unavailable', 'and unavailable routing evidence');

-- A late identity without usage reaches the receipt and the frontier: a
-- closed request of a resolved trial of the constant first candidate learns
-- another fingerprint through the settlement RPC.
select is(pg_temp.item(86,1)->'modelIdentity'->>'identityCount', '1', 'the first candidate has one identity');
create temp table late_request(id uuid, trial_id uuid, finished_at timestamptz);
with inserted as (
  insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model,status,finished_at,
    model_pinning)
  select cell.trial_id,repeat('f',64),'gpt-4.1-2025-04-14','unavailable',clock_timestamp(),'provider-unpinned'
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.experiment_id = pg_temp.live_id(86) and candidate.comparison_position = 1
  order by cell.repetition limit 1
  returning id, trial_id, finished_at
) insert into late_request select * from inserted;
select ok(public.finish_factory_benchmark_inference_request(id,'failed','moving-chat',null,null,null,null,'fp_z'),
  'the late identity settles') from late_request;
select is((select jsonb_build_array(request.status,request.observed_model,request.observed_fingerprint,
      request.input_tokens,request.finished_at = late.finished_at)
    from internal.factory_benchmark_inference_requests request join late_request late using (id)),
  '["unavailable","moving-chat","fp_z",null,true]'::jsonb, 'the request records the identity and nothing else');
select is((select jsonb_build_array(receipt.observed_model,receipt.observed_fingerprint,receipt.reported_identity)
    from internal.factory_benchmark_inference_receipts receipt join late_request late using (trial_id)),
  '["moving-chat",null,"mixed"]'::jsonb, 'the trial receipt now reports a mixed identity');
select is(pg_temp.item(86,1)->'modelIdentity',
  '{"pinning":"provider-unpinned","identityCount":2,"constant":false}'::jsonb,
  'the frontier counts the late identity');
select is(pg_temp.evidence(86,1), 'evidence_unavailable', 'and the candidate is no longer routing evidence');

-- Only provider-unpinned completions may differ from the requested model.
select lives_ok($$update internal.factory_benchmark_inference_requests set observed_model = 'moving-chat-0324'
    where trial_id = (select trial_id from changed_trial) and status = 'completed'$$,
  'a provider-unpinned completed request may report another model');

select * from finish();
rollback;
