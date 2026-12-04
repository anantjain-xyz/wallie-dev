-- Register OpenRouter as a benchmark inference provider, replayed only by
-- OpenCode.
--
-- OpenRouter serves other vendors' models (Gemini, DeepSeek and others)
-- behind one chat completions API. Its model ids are `<vendor>/<model>`, so a
-- canonical key is `openrouter/<vendor>/<model>`; 20261214130000 reads the
-- upstream id after the first slash. Its ids name models that can change
-- without a new id, so the provider is provider-unpinned and each request
-- records the model the response reports (observed model source
-- 'response.model', no fingerprint). OpenRouter may serve one id from several
-- upstream hosts; Wallie neither pins nor records the host, so results
-- measure the model under the routing OpenRouter applies to the benchmark key.
--
-- 1. Each registry row lists the harnesses that may replay against it. Codex
--    speaks only the Responses protocol, which OpenRouter does not serve, so
--    OpenRouter lists only OpenCode. Existing rows keep both harnesses.
-- 2. benchmark_inference_harness_model_key resolves a harness model only for
--    providers that list the harness. Without it, a Codex probe's bare model
--    id `vendor/model` would match OpenRouter's id pattern and freeze as an
--    OpenRouter candidate. For `openai` both harnesses are listed, so every
--    existing result is unchanged. Its body is the live definition with only
--    that predicate added; signature, owner, grants, volatility and
--    search_path are unchanged.
--
-- Rollout: apply this migration, then deploy the app. An older app does not
-- know the OpenRouter runner, so its worker refuses an OpenRouter trial as an
-- unsupported runner and it has no OpenRouter relay route. No Workerd
-- OpenRouter candidate can freeze until a factory has an OpenRouter
-- connection, which only the new app can create. A successful OpenCode
-- capability check of an `openrouter/<vendor>/<model>` model now also yields
-- a Node axis profile, as `openai/<dated id>` models already do.

alter table internal.benchmark_inference_providers
  add column harnesses text[] not null default array['codex', 'opencode']
    constraint benchmark_inference_providers_harnesses_check
    check (cardinality(harnesses) between 1 and 2 and harnesses <@ array['codex', 'opencode']
      and array_position(harnesses, null) is null);
comment on column internal.benchmark_inference_providers.harnesses is
  'CLIs that may replay against the provider: codex, opencode, or both.';

insert into internal.benchmark_inference_providers
  (provider_id, runner_revision, model_id_pattern, observed_model_source, model_pinning, harnesses)
values ('openrouter', 'openrouter-chat-v1', '^[a-z0-9][a-z0-9.-]+[/][a-z0-9][a-z0-9.-]+$', 'response.model',
  'provider-unpinned', array['opencode']);

-- The live definition with only the harness filter added.
CREATE OR REPLACE FUNCTION internal.benchmark_inference_harness_model_key(p_harness text, p_harness_model text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select provider.provider_id || '/' || upstream.model
  from internal.benchmark_inference_providers provider
  cross join lateral (select case p_harness
    when 'codex' then p_harness_model
    when 'opencode' then case when strpos(p_harness_model, '/') > 1
      and split_part(p_harness_model, '/', 1) = provider.provider_id
      then substr(p_harness_model, strpos(p_harness_model, '/') + 1) end
  end as model) upstream
  where upstream.model ~ provider.model_id_pattern
    and p_harness = any(provider.harnesses)
  order by provider.provider_id
  limit 1
$function$;
