begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- The OpenRouter registry row (20261214130000, 20261214131000): OpenCode only,
-- vendor-qualified upstream ids, and an unpinned model without a fingerprint.
select is((select (runner_revision, model_id_pattern, observed_model_source, model_pinning, harnesses)::text
    from internal.benchmark_inference_providers where provider_id = 'openrouter'),
  '(openrouter-chat-v1,^[a-z0-9][a-z0-9.-]+[/][a-z0-9][a-z0-9.-]+$,response.model,provider-unpinned,{opencode})',
  'OpenRouter is registered for OpenCode, read from response.model and unpinned');
select is((select harnesses from internal.benchmark_inference_providers where provider_id = 'openai'),
  array['codex','opencode'], 'OpenAI keeps both harnesses');

select is(internal.benchmark_inference_harness_model_key('opencode', 'openrouter/google/gemini-3.5-flash'),
  'openrouter/google/gemini-3.5-flash', 'an OpenCode OpenRouter model keeps its canonical key');
select is(internal.benchmark_inference_harness_model_key('codex', 'google/gemini-3.5-flash'), null,
  'Codex has no OpenRouter key');
select is(internal.benchmark_inference_harness_model_key('codex', 'openrouter/google/gemini-3.5-flash'), null,
  'Codex has no OpenRouter key even when the model names the provider');
select is(internal.benchmark_inference_harness_model_key('opencode', 'openrouter/gemini-3.5-flash'), null,
  'an OpenRouter id needs its vendor');
select is(internal.benchmark_inference_harness_model_key('opencode', 'openrouter/google/gemini-3.5-flash:free'), null,
  'an OpenRouter variant is not a registered id');
select is(internal.benchmark_inference_harness_model_key('codex', 'gpt-4.1-2025-04-14'), 'openai/gpt-4.1-2025-04-14',
  'Codex keeps its OpenAI keys');
select is(internal.benchmark_inference_harness_model_key('opencode', 'openai/gpt-4.1-2025-04-14'),
  'openai/gpt-4.1-2025-04-14', 'OpenCode keeps its OpenAI keys');
select is(internal.benchmark_inference_upstream_model('openrouter/google/gemini-3.5-flash'),
  'google/gemini-3.5-flash', 'the upstream id keeps its vendor');

select throws_ok($$update internal.benchmark_inference_providers set harnesses = '{}' where provider_id = 'openrouter'$$,
  '23514', null, 'a provider needs a harness');
select throws_ok($$update internal.benchmark_inference_providers set harnesses = array['opencode','opencode','codex']
    where provider_id = 'openrouter'$$, '23514', null, 'a provider names each harness at most once');
select throws_ok($$update internal.benchmark_inference_providers set harnesses = array['claude']
    where provider_id = 'openrouter'$$, '23514', null, 'a provider names only known harnesses');
select throws_ok($$update internal.benchmark_inference_providers set observed_model_source = 'model+fingerprint'
    where provider_id = 'openrouter'$$, 'PT409', null, 'the OpenRouter identity policy cannot change');

select * from finish();
rollback;
