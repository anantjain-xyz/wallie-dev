-- Record the cached-input and reasoning token counts a provider reports for
-- each benchmark inference request, aggregate them onto the trial's inference
-- receipt, and price the cached share at the pinned cached-input rate.
--
-- Unknown is null, never zero. A request that reported input and output but no
-- detail keeps a null detail; a receipt has a detail total only when every
-- request recorded for the trial reported it. Existing rows stay null, so
-- earlier trials keep pricing every input token at the input rate.
--
-- Reasoning tokens are part of output tokens and are already billed as output.
-- They are recorded for reporting and never priced a second time.
--
-- Rollout: apply this migration before the app. The settlement RPC keeps its
-- earlier arguments and defaults the new ones, so an older app keeps working.

alter table internal.factory_benchmark_inference_requests
  add column cached_input_tokens integer,
  add column reasoning_output_tokens integer,
  add constraint factory_benchmark_inference_requests_cached_input_tokens_check
    check (cached_input_tokens is null or coalesce(cached_input_tokens between 0 and input_tokens, false)),
  add constraint factory_benchmark_inference_requests_reasoning_output_tokens_check
    check (reasoning_output_tokens is null or coalesce(reasoning_output_tokens between 0 and output_tokens, false));

alter table internal.factory_benchmark_inference_receipts
  add column cached_input_tokens bigint,
  add column reasoning_output_tokens bigint,
  add constraint factory_benchmark_inference_receipts_cached_input_tokens_check
    check (cached_input_tokens is null or cached_input_tokens between 0 and input_tokens),
  add constraint factory_benchmark_inference_receipts_reasoning_output_tokens_check
    check (reasoning_output_tokens is null or reasoning_output_tokens between 0 and output_tokens),
  -- A request without usage reported no detail either.
  add constraint factory_benchmark_inference_receipts_detail_coverage_check
    check (unavailable_usage_count = 0 or (cached_input_tokens is null and reasoning_output_tokens is null));

-- PostgREST cannot choose between overloads that differ only by defaulted
-- arguments, so the settlement RPC is replaced rather than overloaded.
drop function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer);

CREATE OR REPLACE FUNCTION public.finish_factory_benchmark_inference_request(p_request_id uuid, p_status text, p_observed_model text DEFAULT NULL::text, p_input_tokens integer DEFAULT NULL::integer, p_output_tokens integer DEFAULT NULL::integer, p_cached_input_tokens integer DEFAULT NULL::integer, p_reasoning_output_tokens integer DEFAULT NULL::integer)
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

revoke all on function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer)
  to service_role;

CREATE OR REPLACE FUNCTION public.close_factory_benchmark_live_inference(p_trial_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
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

CREATE OR REPLACE FUNCTION internal.factory_benchmark_frontier_trial_facts(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_scorer_revision_id uuid, p_candidate_key text)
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
