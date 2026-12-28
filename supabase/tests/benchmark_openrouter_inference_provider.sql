begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- OpenRouter models run only in OpenCode, under a vendor-qualified upstream id.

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

select throws_ok($$update internal.benchmark_inference_providers set harnesses = '{}' where provider_id = 'openrouter'$$,
  '23514', null, 'a provider needs a harness');
select throws_ok($$update internal.benchmark_inference_providers set harnesses = array['opencode','opencode','codex']
    where provider_id = 'openrouter'$$, '23514', null, 'a provider names each harness at most once');
select throws_ok($$update internal.benchmark_inference_providers set harnesses = array['claude']
    where provider_id = 'openrouter'$$, '23514', null, 'a provider names only known harnesses');

select * from finish();
rollback;
