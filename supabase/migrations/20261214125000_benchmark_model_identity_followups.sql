-- Follow-ups to the benchmark model identity policy (20261212120000).
--
-- 1. A provider's identity policy is immutable. Requests and receipts
--    snapshot model_pinning, and recorded identities were read through
--    observed_model_source, so changing either on a registered provider would
--    change the meaning of evidence already recorded. A trigger refuses an
--    UPDATE that changes either column; every other column and every INSERT
--    behave as before. A provider that needs another policy is a new registry
--    row with a new runner revision.
--
-- 2. Late identity without usage. A provider-unpinned request that was closed
--    as 'unavailable' before its response arrived may now record the model
--    (and fingerprint) the provider reported even when the response carried
--    no usage. The rules match the late usage path: a fingerprint only beside
--    its model, a recorded identity is never replaced, and a different
--    identity is refused. The trial receipt's identity columns are refreshed
--    from the trial's requests. Status, finish time, token counts and the
--    receipt's unavailable_usage_count are not touched, so a later usage-only
--    or usage-plus-identity settlement still fills the token pair once.
--    Pinned requests never take this path, so every pinned result is
--    unchanged.
--
-- public.finish_factory_benchmark_inference_request keeps its signature,
-- owner, grants, volatility, security definer and search_path. Its body below
-- is the live definition from 20261212120000 with only the late identity
-- branch and its idempotent replay added.

create function internal.keep_benchmark_inference_identity_policy()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.model_pinning, new.observed_model_source) is distinct from (old.model_pinning, old.observed_model_source) then
    raise exception 'A benchmark inference provider''s model identity policy cannot change.'
      using errcode = 'PT409', schema = tg_table_schema, table = tg_table_name,
        hint = 'Register a new provider row with its own runner revision instead.';
  end if;
  return new;
end;
$$;
revoke all on function internal.keep_benchmark_inference_identity_policy() from public, anon, authenticated, service_role;

create trigger keep_benchmark_inference_identity_policy
before update of model_pinning, observed_model_source on internal.benchmark_inference_providers
for each row execute function internal.keep_benchmark_inference_identity_policy();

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
  -- A provider-unpinned request closed before its response arrived may learn
  -- the reported model late without usage. It fills a missing identity once,
  -- with the fingerprint only beside its model, and refreshes the receipt's
  -- identity; status, finish time and usage stay as they are.
  if p_input_tokens is null and p_observed_model is not null then
    update internal.factory_benchmark_inference_requests request
    set observed_model = p_observed_model, observed_fingerprint = p_observed_fingerprint
    where request.id = p_request_id and request.trial_id = trial.id and request.status = 'unavailable'
      and request.model_pinning = 'provider-unpinned' and request.observed_model is null;
    if found then
      update internal.factory_benchmark_inference_receipts receipt
      set (observed_model,observed_fingerprint,reported_identity) = (
          select reported.observed_model,reported.observed_fingerprint,reported.reported_identity
          from internal.factory_benchmark_trial_reported_identity(trial.id) reported)
      where receipt.trial_id = trial.id and receipt.model_pinning = 'provider-unpinned';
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
      -- The same late identity again, with or without usage recorded since.
      or (p_status <> 'completed' and request.status = 'unavailable' and request.model_pinning = 'provider-unpinned'
        and p_input_tokens is null and p_observed_model is not null
        and (request.observed_model,request.observed_fingerprint) is not distinct from
          (p_observed_model,p_observed_fingerprint))
    ));
end;
$function$;

revoke all on function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.finish_factory_benchmark_inference_request(uuid,text,text,integer,integer,integer,integer,text)
  to service_role;
