-- Model identity policy for benchmark live inference.
--
-- Benchmark evidence is comparable only when every trial of a candidate ran on
-- the same model. Until now the database assumed the one registered provider
-- pins its models: every completed request had to report exactly the requested
-- dated snapshot. This migration makes that a registry fact, so a later
-- provider can declare how its served model is identified and whether its
-- model names are pinned at all.
--
-- Registry (internal.benchmark_inference_providers), mirrored by the
-- TypeScript registry and its parity tests:
-- * observed_model_source: where the relay reads the served model.
--   'response.model' (OpenAI), 'modelVersion' (a response's modelVersion) or
--   'model+fingerprint' (model plus system_fingerprint).
-- * model_pinning: 'pinned' (the reported model must equal the requested id)
--   or 'provider-unpinned' (the provider publishes only moving names; each
--   request records what the provider reports, and a candidate stays
--   comparable only while that reported identity stays constant).
-- The only provider, openai, is 'response.model' and 'pinned'. Every pinned
-- path keeps its earlier results, errors and response shapes.
--
-- Requests snapshot their provider's pinning and may record a fingerprint.
-- Receipts aggregate the reported identity: 'single' when every request that
-- reported a model reported the same model and fingerprint (a missing
-- fingerprint is a value of its own), else 'mixed'. The frontier adds the
-- exclusion 'model_identity_changed' and a 'modelIdentity' object to
-- provider-unpinned items only, and routing evidence for such a candidate is
-- 'evidence_unavailable' unless its resolved trials share one identity.
--
-- Signature change: public.finish_factory_benchmark_inference_request gains a
-- trailing p_observed_fingerprint text default null. It is dropped and
-- recreated (PostgREST cannot choose between overloads that differ only by
-- defaulted arguments); earlier callers bind unchanged. Every other replaced
-- function keeps its signature, owner, grants, volatility and security.
--
-- Populated tables: the new columns have constant defaults or are nullable,
-- so adding them rewrites nothing. Existing rows read as OpenAI rows always
-- were: providers and requests 'pinned', receipts 'pinned' and 'single' with
-- no fingerprint. Replacing the completed-request check and adding the
-- receipt identity checks scans each table once under the ALTER TABLE lock,
-- which the migration transaction holds until it commits.

alter table internal.benchmark_inference_providers
  add column observed_model_source text not null default 'response.model'
    constraint benchmark_inference_providers_observed_model_source_check
    check (observed_model_source in ('response.model', 'modelVersion', 'model+fingerprint')),
  add column model_pinning text not null default 'pinned'
    constraint benchmark_inference_providers_model_pinning_check
    check (model_pinning in ('pinned', 'provider-unpinned'));
comment on column internal.benchmark_inference_providers.observed_model_source is
  'Where the relay reads the model the provider served: response.model, modelVersion or model+fingerprint.';
comment on column internal.benchmark_inference_providers.model_pinning is
  'pinned: the served model must equal the requested id. provider-unpinned: the reported identity is recorded and compared across trials.';

alter table internal.factory_benchmark_inference_requests
  add column model_pinning text not null default 'pinned'
    constraint factory_benchmark_inference_requests_model_pinning_check
    check (model_pinning in ('pinned', 'provider-unpinned')),
  -- Null when the provider reported none: a value of its own, never an error.
  add column observed_fingerprint text
    constraint factory_benchmark_inference_requests_observed_fingerprint_check
    check (observed_fingerprint is null
      or (observed_model is not null and length(observed_fingerprint) between 1 and 200)),
  drop constraint factory_benchmark_inference_requests_check2,
  add constraint factory_benchmark_inference_requests_completed_model_check
    check (status <> 'completed' or (observed_model is not null
      and (observed_model = expected_model or model_pinning = 'provider-unpinned')));

alter table internal.factory_benchmark_inference_receipts
  alter column observed_model drop not null,
  add column model_pinning text not null default 'pinned'
    constraint factory_benchmark_inference_receipts_model_pinning_check
    check (model_pinning in ('pinned', 'provider-unpinned')),
  add column observed_fingerprint text,
  add column reported_identity text not null default 'single'
    constraint factory_benchmark_inference_receipts_reported_identity_check
    check (reported_identity in ('single', 'mixed')),
  -- A pinned receipt always has its one requested model. Only a single
  -- identity has a fingerprint.
  add constraint factory_benchmark_inference_receipts_identity_check
    check ((model_pinning = 'provider-unpinned'
        or (observed_model is not null and reported_identity = 'single' and observed_fingerprint is null))
      and (observed_fingerprint is null
        or (reported_identity = 'single' and observed_model is not null and length(observed_fingerprint) between 1 and 200))
      and (reported_identity = 'mixed' or observed_model is not null));

-- The pinning policy of a canonical `provider/model` key's provider, or null.
create function internal.benchmark_inference_model_key_pinning(p_model_key text)
returns text language sql stable set search_path = '' as $$
  select provider.model_pinning from internal.benchmark_inference_providers provider
  where provider.provider_id = internal.benchmark_inference_provider_for_model_key(p_model_key)
$$;

-- The model identity a trial's settled requests reported. reported_identity is
-- 'single' when every request that reported a model reported the same model
-- and fingerprint, 'mixed' when they differ, and null when none reported one.
create function internal.factory_benchmark_trial_reported_identity(p_trial_id uuid)
returns table(observed_model text, observed_fingerprint text, reported_identity text)
language sql stable set search_path = '' as $$
  select case when count(distinct request.observed_model) = 1 then min(request.observed_model) end,
    case when count(distinct jsonb_build_array(request.observed_model, request.observed_fingerprint)) = 1
      then min(request.observed_fingerprint) end,
    case count(distinct jsonb_build_array(request.observed_model, request.observed_fingerprint))
      when 0 then null when 1 then 'single' else 'mixed' end
  from internal.factory_benchmark_inference_requests request
  where request.trial_id = p_trial_id and request.status <> 'started' and request.observed_model is not null
$$;

-- One comparable key per distinct model identity a trial's settled requests
-- reported; none when no request reported a model.
create function internal.factory_benchmark_trial_identity_keys(p_trial_id uuid)
returns setof text language sql stable set search_path = '' as $$
  select distinct jsonb_build_array(request.observed_model, request.observed_fingerprint)::text
  from internal.factory_benchmark_inference_requests request
  where request.trial_id = p_trial_id and request.status <> 'started' and request.observed_model is not null
$$;

revoke all on function internal.benchmark_inference_model_key_pinning(text)
  from public, anon, authenticated, service_role;
revoke all on function internal.factory_benchmark_trial_reported_identity(uuid)
  from public, anon, authenticated, service_role;
revoke all on function internal.factory_benchmark_trial_identity_keys(uuid)
  from public, anon, authenticated, service_role;

-- Each definition below is the live one (pg_get_functiondef) with only the
-- identity policy added.

-- Permit: the request snapshots its provider's pinning.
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
  select split_part(candidate.canonical_model_key,'/',2) into expected_model
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate
    using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and candidate.live_inference_connection_revision = connection.id;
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

-- Settlement: a pinned request still requires the requested model; a
-- provider-unpinned request records the reported model and fingerprint.
drop function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer);
CREATE OR REPLACE FUNCTION public.finish_factory_benchmark_inference_request(p_request_id uuid, p_status text, p_observed_model text DEFAULT NULL::text, p_input_tokens integer DEFAULT NULL::integer, p_output_tokens integer DEFAULT NULL::integer, p_cached_input_tokens integer DEFAULT NULL::integer, p_reasoning_output_tokens integer DEFAULT NULL::integer, p_observed_fingerprint text DEFAULT NULL::text)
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
    or coalesce(length(p_observed_model) > 200,false)
    -- A fingerprint is part of a reported model identity, never on its own.
    or (p_observed_fingerprint is not null and (p_observed_model is null
      or not coalesce(length(p_observed_fingerprint) between 1 and 200,false))) then return false; end if;
  select current.* into trial from internal.factory_benchmark_inference_requests request
  join public.factory_benchmark_trials current on current.id = request.trial_id
  -- A pinned request must observe exactly the model it requested; a
  -- provider-unpinned request records whatever model the provider reports.
  where request.id = p_request_id and (p_observed_model is null or request.expected_model = p_observed_model
      or request.model_pinning = 'provider-unpinned')
    and (p_status <> 'completed' or p_observed_model is not null)
    -- Only a provider whose registry source reports a fingerprint records one.
    and (p_observed_fingerprint is null or exists (select 1 from internal.benchmark_inference_providers provider
      where provider.runner_revision = current.runner_revision
        and provider.observed_model_source = 'model+fingerprint'));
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
  set status = resolved_status, observed_model = p_observed_model, observed_fingerprint = p_observed_fingerprint,
    input_tokens = p_input_tokens, output_tokens = p_output_tokens, cached_input_tokens = p_cached_input_tokens,
    reasoning_output_tokens = p_reasoning_output_tokens, finished_at = clock_timestamp()
  where request.id = p_request_id and request.trial_id = trial.id and request.status = 'started';
  if found then return p_status <> 'completed' or delivery_allowed; end if;
  -- Closing a request forbids delivery. An exact late observation may fill
  -- the missing token pair once while leaving status and finish time intact.
  if p_input_tokens is not null then
    update internal.factory_benchmark_inference_requests request
    set observed_model = coalesce(request.observed_model,p_observed_model),
      -- The fingerprint arrives with its model and never replaces a recorded identity.
      observed_fingerprint = case when request.observed_model is null then p_observed_fingerprint
        else request.observed_fingerprint end,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens, cached_input_tokens = p_cached_input_tokens,
      reasoning_output_tokens = p_reasoning_output_tokens
    where request.id = p_request_id and request.trial_id = trial.id and request.status = 'unavailable'
      and request.input_tokens is null and request.output_tokens is null
      and (request.observed_model is null or p_observed_model is null
        or (request.observed_model,request.observed_fingerprint) is not distinct from
          (p_observed_model,p_observed_fingerprint));
    if found then
      update internal.factory_benchmark_inference_receipts receipt
      set unavailable_usage_count = receipt.unavailable_usage_count - 1,
        input_tokens = receipt.input_tokens + p_input_tokens,
        output_tokens = receipt.output_tokens + p_output_tokens,
        -- A detail total exists only when every counted request reported it.
        (cached_input_tokens,reasoning_output_tokens) = (
          select case when count(*) = count(request.cached_input_tokens) then sum(request.cached_input_tokens) end,
            case when count(*) = count(request.reasoning_output_tokens) then sum(request.reasoning_output_tokens) end
          from internal.factory_benchmark_inference_requests request where request.trial_id = trial.id),
        -- A late model joins a provider-unpinned trial's reported identity.
        (observed_model,observed_fingerprint,reported_identity) = (
          select case when receipt.model_pinning = 'provider-unpinned' then reported.observed_model
              else receipt.observed_model end,
            case when receipt.model_pinning = 'provider-unpinned' then reported.observed_fingerprint
              else receipt.observed_fingerprint end,
            case when receipt.model_pinning = 'provider-unpinned' then reported.reported_identity
              else receipt.reported_identity end
          from internal.factory_benchmark_trial_reported_identity(trial.id) reported)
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
      (request.status,request.observed_model,request.observed_fingerprint,request.input_tokens,request.output_tokens,
        request.cached_input_tokens,request.reasoning_output_tokens) is not distinct from
        (resolved_status,p_observed_model,p_observed_fingerprint,p_input_tokens,p_output_tokens,p_cached_input_tokens,
          p_reasoning_output_tokens)
      or (p_status <> 'completed' and request.status = 'unavailable' and p_input_tokens is not null
        and (request.input_tokens,request.output_tokens) = (p_input_tokens,p_output_tokens)
        and (request.cached_input_tokens,request.reasoning_output_tokens) is not distinct from
          (p_cached_input_tokens,p_reasoning_output_tokens)
        and (p_observed_model is null or (request.observed_model,request.observed_fingerprint) is not distinct from
          (p_observed_model,p_observed_fingerprint)))
    ));
end;
$function$;

revoke all on function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)
  to service_role;

-- Receipt: aggregates the trial's reported identity.
CREATE OR REPLACE FUNCTION public.close_factory_benchmark_live_inference(p_trial_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  receipt internal.factory_benchmark_inference_receipts;
  reported record;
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
    select * into reported from internal.factory_benchmark_trial_reported_identity(trial.id);
    insert into internal.factory_benchmark_inference_receipts
      (trial_id,observed_model,request_count,unavailable_usage_count,input_tokens,output_tokens,
        cached_input_tokens,reasoning_output_tokens,model_pinning,observed_fingerprint,reported_identity)
    select trial.id,
      case when bool_or(request.model_pinning = 'provider-unpinned') then reported.observed_model
        else min(request.observed_model) filter (where request.status = 'completed') end,
      count(*), count(*) filter (where request.input_tokens is null),
      coalesce(sum(request.input_tokens),0), coalesce(sum(request.output_tokens),0),
      -- A detail total exists only when every counted request reported it.
      case when count(*) = count(request.cached_input_tokens) then sum(request.cached_input_tokens) end,
      case when count(*) = count(request.reasoning_output_tokens) then sum(request.reasoning_output_tokens) end,
      -- A pinned trial has one requested model by construction. A
      -- provider-unpinned trial records the identity its requests reported,
      -- or that they reported more than one.
      case when bool_or(request.model_pinning = 'provider-unpinned') then 'provider-unpinned' else 'pinned' end,
      case when bool_or(request.model_pinning = 'provider-unpinned') then reported.observed_fingerprint end,
      case when bool_or(request.model_pinning = 'provider-unpinned') then reported.reported_identity else 'single' end
    from internal.factory_benchmark_inference_requests request
    where request.trial_id = trial.id
    having count(*) filter (where request.status = 'completed') > 0
      and (bool_or(request.model_pinning = 'provider-unpinned')
        or count(distinct request.observed_model) filter (where request.status = 'completed') = 1)
    returning * into receipt;
  else
    select * into receipt from internal.factory_benchmark_inference_receipts aggregate
    where aggregate.trial_id = trial.id;
  end if;
  if receipt.id is null then return null; end if;
  -- A pinned receipt keeps its earlier shape.
  return jsonb_build_object('inferenceReceiptId',receipt.id,'observedModel',receipt.observed_model)
    || case when receipt.model_pinning = 'provider-unpinned' then jsonb_build_object('modelPinning',receipt.model_pinning,
      'observedFingerprint',receipt.observed_fingerprint,'reportedIdentity',receipt.reported_identity)
      else '{}'::jsonb end;
end;
$function$;

-- Trial facts: a provider-unpinned trial is comparable on its recorded
-- identity rather than on repeating the requested name.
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
            and (inference.observed_model = split_part(candidate.canonical_model_key,'/',2)
              or inference.model_pinning = 'provider-unpinned')
          when 'failed' then coalesce(inference.observed_model = split_part(candidate.canonical_model_key,'/',2)
              or inference.model_pinning = 'provider-unpinned',false)
            or observed.model_matched
          when 'timed_out' then coalesce(inference.observed_model = split_part(candidate.canonical_model_key,'/',2)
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
              (split_part(candidate.canonical_model_key,'/',2),split_part(candidate.canonical_model_key,'/',2))
            or (request.model_pinning = 'provider-unpinned'
              and request.expected_model = split_part(candidate.canonical_model_key,'/',2)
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

-- Frontier: the live body (with its stage filter) plus the identity exclusion
-- and label for provider-unpinned candidates.
CREATE OR REPLACE FUNCTION internal.factory_benchmark_frontier(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_actor_user_id uuid, p_scorer_revision_id uuid, p_after_candidate_key text, p_limit integer, p_quality_floor_bps integer, p_min_resolved_trials integer, p_stage_slug text)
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
    from internal.factory_benchmark_frontier_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,scorer_revision) fact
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
  ), model_identities as (
    -- A provider-unpinned candidate is comparable only while its resolved
    -- eligible trials reported one model identity between them.
    select candidate.candidate_key,
      count(distinct reported.identity_key) as identity_count,
      count(distinct cell.trial_id) as resolved_trials,
      count(distinct cell.trial_id) filter (where reported.identity_key is null) as unidentified
    from public.factory_benchmark_experiment_candidates candidate
    left join cells cell on cell.candidate_key = candidate.candidate_key
      and cell.eligibility = 'eligible' and cell.resolved
    left join lateral internal.factory_benchmark_trial_identity_keys(cell.trial_id) reported(identity_key) on true
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
      and internal.benchmark_inference_model_key_pinning(candidate.canonical_model_key) = 'provider-unpinned'
    group by candidate.candidate_key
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
      identity.candidate_key is not null as provider_unpinned,identity.identity_count,identity.resolved_trials,
      identity.unidentified,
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
          and observed.pass * 10000 < frozen.slot_count * p_quality_floor_bps then 'below_quality_floor' end,
        case when identity.identity_count > 1 or identity.unidentified > 0 then 'model_identity_changed' end
      ],null) as reasons
    from public.factory_benchmark_experiment_candidates candidate
    join counts observed on observed.candidate_key = candidate.candidate_key
    left join repeated spread on spread.candidate_key = candidate.candidate_key
    left join model_identities identity on identity.candidate_key = candidate.candidate_key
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
          'plannedHarness',rival.harness,'plannedModel',rival.model) end)
      -- Only a provider-unpinned candidate carries its identity; a pinned item keeps its earlier shape.
      || case when item.provider_unpinned then jsonb_build_object('modelIdentity',jsonb_build_object(
        'pinning','provider-unpinned','identityCount',item.identity_count,
        'constant',case when item.resolved_trials > 0
          then item.identity_count = 1 and item.unidentified = 0 end)) else '{}'::jsonb end
      order by item.position nulls last,item.candidate_key)
      from visible item left join classifications rival on rival.candidate_key = item.dominator_key
      left join winners winner on winner.candidate_key = item.candidate_key),'[]'::jsonb),
    'nextCursor',(select jsonb_build_object('candidateKey',candidate_key) from boundary)) into payload
  from public.factory_benchmark_suite_revisions suite cross join scope_counts frozen cross join decision outcome
  where (suite.workspace_id,suite.factory_id,suite.id) = (p_workspace_id,p_factory_id,experiment.suite_revision_id);
  return payload;
end;
$function$;

-- Routing evidence: the live body (with its stage filter) plus the identity
-- guard for provider-unpinned candidates. No new reason is returned.
CREATE OR REPLACE FUNCTION internal.factory_model_routing_evidence_reason(workspace_id uuid, factory_id uuid, experiment_id uuid, candidate_key text, scorer_revision_ref text, constraints jsonb, p_stage_slug text DEFAULT NULL::text)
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
  identity_coverage record;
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
    (factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
     factory_model_routing_evidence_reason.experiment_id)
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
  from internal.factory_benchmark_frontier_trial_facts(workspace_id, factory_id, experiment_id, scorer_ids[1], candidate_key) cell
  where cell.eligibility = 'eligible' and cell.candidate_key = factory_model_routing_evidence_reason.candidate_key
    and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
      factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
      cell.task_revision_id) = p_stage_slug);
  if coverage.pending or coverage.eligible = 0 or coverage.resolved <> coverage.eligible
    or coverage.unverified > 0 or coverage.judge_profiles > 1 then
    return 'evidence_unavailable';
  end if;
  -- A provider-unpinned candidate is evidence only while every resolved trial
  -- reported one model identity. A change is unavailable evidence.
  if exists (select 1 from public.factory_benchmark_experiment_candidates candidate
      where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
        (factory_model_routing_evidence_reason.workspace_id,factory_model_routing_evidence_reason.factory_id,
         factory_model_routing_evidence_reason.experiment_id,factory_model_routing_evidence_reason.candidate_key)
        and internal.benchmark_inference_model_key_pinning(candidate.canonical_model_key) = 'provider-unpinned') then
    select count(distinct reported.identity_key) as identities,
      count(distinct cell.trial_id) filter (where reported.identity_key is null) as unidentified
    into identity_coverage
    from internal.factory_benchmark_frontier_trial_facts(workspace_id, factory_id, experiment_id, scorer_ids[1], candidate_key) cell
    left join lateral internal.factory_benchmark_trial_identity_keys(cell.trial_id) reported(identity_key) on true
    where cell.eligibility = 'eligible' and cell.candidate_key = factory_model_routing_evidence_reason.candidate_key
      and cell.comparable and (cell.known_nonpass or cell.verdict is not null)
      and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
        factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
        cell.task_revision_id) = p_stage_slug);
    if identity_coverage.identities <> 1 or identity_coverage.unidentified > 0 then
      return 'evidence_unavailable';
    end if;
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
    where fact.eligibility = 'eligible' and fact.candidate_key = factory_model_routing_evidence_reason.candidate_key
      and (p_stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
        factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
        fact.task_revision_id) = p_stage_slug);
    if latency_coverage.measured <> coverage.eligible then return 'latency_unavailable'; end if;
    if latency_coverage.p95 > max_latency then return 'threshold_not_met'; end if;
  end if;
  if constraints->>'minConfidenceBps' is not null then return 'confidence_unavailable'; end if;
  return null;
end;
$function$;
