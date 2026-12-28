begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- internal.benchmark_inference_upstream_model reads a canonical model key's
-- upstream id as everything after the first slash.
select is_empty(
  $$select input.model_key from (values
      ('openai/gpt-4.1-2025-04-14', 'gpt-4.1-2025-04-14'),
      ('openrouter/google/gemini-3.5-flash', 'google/gemini-3.5-flash'),
      ('openrouter/deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-flash'),
      ('openai/', ''),
      ('openai', ''),
      ('/gpt-4.1-2025-04-14', 'gpt-4.1-2025-04-14'),
      ('a/b/c/d', 'b/c/d'),
      ('', ''),
      ('//', '/')
    ) input(model_key, expected)
    where internal.benchmark_inference_upstream_model(input.model_key) is distinct from input.expected$$,
  'the upstream model is everything after the first slash');
select is(internal.benchmark_inference_upstream_model(null), null::text, 'a null key has no upstream model');

select ok(not has_function_privilege(role_name, 'internal.benchmark_inference_upstream_model(text)', 'EXECUTE'),
  format('%s cannot execute the upstream model helper', role_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name;

select * from finish();
rollback;
