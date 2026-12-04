-- Keep the second model of a request whose response changed model.
--
-- A provider-unpinned request records the model its response reports. A
-- streamed response whose chunks name two models is refused by the relay, but
-- the first model's output has already reached the CLI. The request row holds
-- one observed model, so the second was lost: when a later request of the
-- trial reported the first model again, the trial read as one identity and
-- the candidate stayed comparable.
--
-- 1. A request keeps the other model it reported in conflicting_model.
-- 2. public.record_factory_benchmark_inference_model_conflict records it for
--    a settled provider-unpinned request that already has an observed model,
--    once, and refreshes the trial receipt's identity when one exists. The
--    same call again is accepted; a different second model is refused.
-- 3. The two functions that read a trial's reported identities count a
--    conflicting model as one more identity. A trial with a conflict is
--    therefore 'mixed', and its candidate has more than one identity and is
--    excluded with model_identity_changed, whatever later requests report.
--    Without a conflict both functions return exactly what they returned
--    before; signatures, owners, grants, volatility and search_path are
--    unchanged.
--
-- Rollout: apply this migration, then deploy the app. An older app never
-- calls the new function, and every existing row has no conflicting model.

alter table internal.factory_benchmark_inference_requests
  add column conflicting_model text
    constraint factory_benchmark_inference_requests_conflicting_model_check
    check (conflicting_model is null or (model_pinning = 'provider-unpinned' and status <> 'started'
      and observed_model is not null and conflicting_model <> observed_model
      and length(conflicting_model) between 1 and 200));
comment on column internal.factory_benchmark_inference_requests.conflicting_model is
  'Another model the same response reported after its observed model; the request counts as two identities.';

CREATE OR REPLACE FUNCTION internal.factory_benchmark_trial_reported_identity(p_trial_id uuid)
 RETURNS TABLE(observed_model text, observed_fingerprint text, reported_identity text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select case when count(distinct reported.model) = 1 then min(reported.model) end,
    case when count(distinct jsonb_build_array(reported.model, reported.fingerprint)) = 1
      then min(reported.fingerprint) end,
    case count(distinct jsonb_build_array(reported.model, reported.fingerprint))
      when 0 then null when 1 then 'single' else 'mixed' end
  from internal.factory_benchmark_inference_requests request
  -- A conflicting model is one more reported identity, without a fingerprint.
  cross join lateral (values (request.observed_model, request.observed_fingerprint),
    (request.conflicting_model, null)) reported(model, fingerprint)
  where request.trial_id = p_trial_id and request.status <> 'started' and reported.model is not null
$function$;

CREATE OR REPLACE FUNCTION internal.factory_benchmark_trial_identity_keys(p_trial_id uuid)
 RETURNS SETOF text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select distinct jsonb_build_array(reported.model, reported.fingerprint)::text
  from internal.factory_benchmark_inference_requests request
  cross join lateral (values (request.observed_model, request.observed_fingerprint),
    (request.conflicting_model, null)) reported(model, fingerprint)
  where request.trial_id = p_trial_id and request.status <> 'started' and reported.model is not null
$function$;

create function public.record_factory_benchmark_inference_model_conflict(p_request_id uuid, p_model text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  trial public.factory_benchmark_trials;
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(length(p_model) between 1 and 200, false) then return false; end if;
  select current.* into trial from internal.factory_benchmark_inference_requests request
  join public.factory_benchmark_trials current on current.id = request.trial_id
  where request.id = p_request_id;
  if not found then return false; end if;
  -- The lock order of settlement, trial close and adoption.
  trial := internal.lock_factory_benchmark_trial(trial.id, trial.job_id);
  if trial.id is null or not internal.is_live_benchmark_runner(trial.runner_revision) then return false; end if;
  update internal.factory_benchmark_inference_requests request
  set conflicting_model = p_model
  where request.id = p_request_id and request.trial_id = trial.id
    and request.model_pinning = 'provider-unpinned' and request.status <> 'started'
    and request.observed_model is not null and request.observed_model <> p_model
    and request.conflicting_model is null;
  if not found then
    -- The same conflict again is accepted; anything else is refused.
    return exists (select 1 from internal.factory_benchmark_inference_requests request
      where request.id = p_request_id and request.trial_id = trial.id and request.conflicting_model = p_model);
  end if;
  update internal.factory_benchmark_inference_receipts receipt
  set (observed_model, observed_fingerprint, reported_identity) = (
      select reported.observed_model, reported.observed_fingerprint, reported.reported_identity
      from internal.factory_benchmark_trial_reported_identity(trial.id) reported)
  where receipt.trial_id = trial.id and receipt.model_pinning = 'provider-unpinned';
  return true;
end;
$$;
revoke all on function public.record_factory_benchmark_inference_model_conflict(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_factory_benchmark_inference_model_conflict(uuid, text) to service_role;
