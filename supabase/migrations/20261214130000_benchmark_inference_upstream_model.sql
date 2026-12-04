-- Read a canonical model key's upstream model id as everything after its
-- first slash, without changing behaviour.
--
-- A canonical model key is `<provider_id>/<upstream model id>`. Three sites
-- read the upstream id with split_part(key, '/', 2), which stops at the second
-- slash. An upstream id may itself contain slashes (an OpenRouter id such as
-- `google/gemini-3.5-flash`), so the provider is the prefix before the first
-- slash and the upstream id is the whole remainder, as TypeScript already
-- reads it (benchmarkInferenceUpstreamModel in inference-providers.ts).
--
-- internal.benchmark_inference_upstream_model returns exactly what
-- split_part(key, '/', 2) returns for every key with at most one slash,
-- including '' for a key without a slash and null for null. Every frozen
-- candidate's key is `openai/<dated id>`, with one slash, so every result,
-- error code and message is unchanged. The parity test
-- src/lib/factory-benchmarks/upstream-model-key.sql-parity.test.ts requires
-- each replaced body to equal its previous definition with only the listed
-- substitution applied, and supabase/tests/benchmark_inference_upstream_model.sql
-- checks the helper against split_part and against the TypeScript cases.

create function internal.benchmark_inference_upstream_model(p_model_key text)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select case when strpos(p_model_key, '/') > 0 then substr(p_model_key, strpos(p_model_key, '/') + 1) else '' end
$$;
comment on function internal.benchmark_inference_upstream_model(text) is
  'The upstream model id of a canonical `<provider>/<model>` key: everything after the first slash, or '''' without one.';
revoke all on function internal.benchmark_inference_upstream_model(text) from public, anon, authenticated, service_role;

-- Each definition below is the live one with only
-- split_part(candidate.canonical_model_key,'/',2) replaced by
-- internal.benchmark_inference_upstream_model(candidate.canonical_model_key).
-- Signatures, owners, grants, volatility, security and search_path are
-- unchanged.

CREATE OR REPLACE FUNCTION public.begin_factory_benchmark_inference_request(p_team_id text, p_project_id text, p_signed_sandbox_id text, p_request_digest text)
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
  select internal.benchmark_inference_upstream_model(candidate.canonical_model_key) into expected_model
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate
    using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and candidate.live_inference_connection_revision = connection.id
    and internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key) = connection.provider_id;
  if not found or expected_model = '' or (select count(*) from internal.factory_benchmark_inference_requests request
      where request.trial_id = trial.id) >= 40 then return null; end if;
  -- The request keeps its provider's pinning policy, so its evidence stays
  -- self-describing and the table can check pinned completions.
  insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model,model_pinning)
  values (trial.id,p_request_digest,expected_model,(select provider.model_pinning
    from internal.benchmark_inference_providers provider where provider.provider_id = connection.provider_id))
  returning id into request_id;
  return jsonb_build_object('requestId',request_id,'deadlineAt',trial.deadline_at,
    'model',expected_model,'encryptedApiKey',connection.encrypted_api_key,'providerId',connection.provider_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.start_factory_benchmark_live_trial(p_job_id uuid, p_attempt_count integer, p_deadline_at timestamp with time zone, p_worker_runtime text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  candidate public.factory_benchmark_experiment_candidates;
  connection internal.factory_benchmark_inference_connections;
  timeout_ms integer;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_worker_runtime is distinct from 'workerd' or p_attempt_count is distinct from 1 or not exists (
    select 1 from public.worker_dispatches dispatch
    where (dispatch.job_id,dispatch.attempt_count) = (p_job_id,p_attempt_count)
      and dispatch.execution_started_at is not null and dispatch.deadline_at > clock_timestamp()
  ) then return null; end if;
  select queued.* into trial from public.factory_benchmark_trials queued
  where (queued.job_id,queued.status) = (p_job_id,'queued') and internal.is_live_benchmark_runner(queued.runner_revision);
  if not found then return null; end if;
  select frozen.* into candidate
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates frozen using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and frozen.worker_runtime = p_worker_runtime
    and (frozen.live_inference_connection_revision,frozen.candidate_key) =
      (trial.inference_connection_revision,trial.effective_execution_digest)
    and internal.benchmark_inference_runner_for_model_key(frozen.canonical_model_key) = trial.runner_revision;
  if not found then return null; end if;
  select key.* into connection from internal.factory_benchmark_inference_connections key
  join public.workspace_vercel_sandbox_connections sandbox
    on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
      (key.workspace_id,key.sandbox_connection_revision,'connected')
  where key.id = trial.inference_connection_revision and key.revoked_at is null
    and key.provider_id = internal.benchmark_inference_provider_for_runner(trial.runner_revision);
  if not found then return null; end if;
  select cell.timeout_ms into timeout_ms from public.factory_benchmark_experiment_trials cell where cell.trial_id = trial.id;
  trial := internal.start_factory_benchmark_trial(p_job_id,p_attempt_count,
    least(p_deadline_at,clock_timestamp() + timeout_ms * interval '1 millisecond'));
  if trial.id is null then return null; end if;
  return jsonb_build_object(
    'runnerRevision',trial.runner_revision,
    'identity',jsonb_build_object('trialId',trial.id,'jobId',trial.job_id,'runId',trial.run_id,
      'workspaceId',trial.workspace_id,'factoryId',trial.factory_id,'sessionId',trial.session_id,
      'actorUserId',trial.actor_user_id,'attemptCount',trial.attempt_count),
    'deadlineAt',trial.deadline_at,'taskRevisionId',trial.task_revision_id,'policyRevisionId',trial.policy_revision_id,
    'policyDigest',trial.policy_digest,'workerRuntime',candidate.worker_runtime,
    'sandboxConnectionRevision',trial.sandbox_connection_revision,'inferenceConnectionRevision',connection.id,
    'candidate',jsonb_build_object('definitionRevisionId',candidate.definition_revision_id,
      'definitionDigest',candidate.definition_digest,'effectiveExecutionDigest',trial.effective_execution_digest,
      'qualificationId',candidate.qualification_id,'harness',candidate.harness,'nativeModel',candidate.model,
      'upstreamModel',internal.benchmark_inference_upstream_model(candidate.canonical_model_key),
      'toolchain',jsonb_build_object('image',connection.profile->>'image',
        'cliVersion',connection.profile->candidate.harness->>'cliVersion',
        'cliDigest',connection.profile->candidate.harness->>'cliDigest'))
  );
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
          -- A provider-unpinned receipt need not repeat the requested name;
          -- the frontier compares its reported identity across trials instead.
          when 'succeeded' then fact.actual_runtime = 'workerd' and inference.id = result.inference_receipt_id
            and (inference.observed_model = internal.benchmark_inference_upstream_model(candidate.canonical_model_key)
              or inference.model_pinning = 'provider-unpinned')
          when 'failed' then coalesce(inference.observed_model = internal.benchmark_inference_upstream_model(candidate.canonical_model_key)
              or inference.model_pinning = 'provider-unpinned',false)
            or observed.model_matched
          when 'timed_out' then coalesce(inference.observed_model = internal.benchmark_inference_upstream_model(candidate.canonical_model_key)
              or inference.model_pinning = 'provider-unpinned',false)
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
          and ((request.expected_model,request.observed_model) =
              (internal.benchmark_inference_upstream_model(candidate.canonical_model_key),internal.benchmark_inference_upstream_model(candidate.canonical_model_key))
            or (request.model_pinning = 'provider-unpinned'
              and request.expected_model = internal.benchmark_inference_upstream_model(candidate.canonical_model_key)
              and request.observed_model is not null))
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
