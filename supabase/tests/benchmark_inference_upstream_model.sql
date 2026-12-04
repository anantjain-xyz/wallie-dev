begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- internal.benchmark_inference_upstream_model reads a canonical model key's
-- upstream id as everything after the first slash. The cases between the
-- markers are also read by
-- src/lib/factory-benchmarks/upstream-model-key.sql-parity.test.ts, which
-- requires benchmarkInferenceUpstreamModel to return the same values.
select is_empty(
  $$select input.model_key from (values
      -- upstream-model-cases:begin
      ('openai/gpt-4.1-2025-04-14', 'gpt-4.1-2025-04-14'),
      ('openrouter/google/gemini-3.5-flash', 'google/gemini-3.5-flash'),
      ('openrouter/deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-flash'),
      ('openai/', ''),
      ('openai', ''),
      ('/gpt-4.1-2025-04-14', 'gpt-4.1-2025-04-14'),
      ('a/b/c/d', 'b/c/d'),
      ('', ''),
      ('//', '/')
      -- upstream-model-cases:end
    ) input(model_key, expected)
    where internal.benchmark_inference_upstream_model(input.model_key) is distinct from input.expected$$,
  'the upstream model is everything after the first slash');
select is(internal.benchmark_inference_upstream_model(null), null::text, 'a null key has no upstream model');

-- For every key with at most one slash the helper equals the split_part
-- expression it replaced, so existing `openai/<id>` candidates are unaffected.
select is_empty(
  $$select model_key from (values ('openai/gpt-4.1-2025-04-14'), ('openai/'), ('openai'), ('/openai'), ('/'), (''),
      ('openai/gpt-5-mini-2025-08-07'), ('x/y'), (null)) input(model_key)
    where internal.benchmark_inference_upstream_model(model_key) is distinct from split_part(model_key, '/', 2)$$,
  'keys with at most one slash read exactly as split_part read them');
select is_empty(
  $$select canonical_model_key from public.factory_benchmark_experiment_candidates
    where canonical_model_key is not null
      and internal.benchmark_inference_upstream_model(canonical_model_key)
        is distinct from split_part(canonical_model_key, '/', 2)
      and internal.benchmark_inference_provider_for_model_key(canonical_model_key) = 'openai'$$,
  'no stored OpenAI candidate reads differently');

-- No function still reads a canonical model key with split_part.
select is_empty(
  $$select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'internal') and p.prosrc ~ 'split_part\(candidate\.canonical_model_key'$$,
  'no function reads the upstream model with split_part');

select ok(not has_function_privilege(role_name, 'internal.benchmark_inference_upstream_model(text)', 'EXECUTE'),
  format('%s cannot execute the upstream model helper', role_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name;

select * from finish();
rollback;
