begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
grant usage on schema extensions to anon, authenticated, service_role;

-- Grants and row level security: only definer functions touch the tables.
select ok(not has_table_privilege(role_name, table_name, privilege),
  format('%s has no %s on %s', role_name, privilege, table_name))
from unnest(array['anon', 'authenticated', 'service_role']) role_name
cross join unnest(array['internal.provider_model_catalog', 'internal.provider_model_catalog_refreshes',
  'internal.factory_workflow_foreman_model_denylist']) table_name
cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(relrowsecurity, format('%s has row level security', oid::regclass))
from pg_class
where oid in ('internal.provider_model_catalog'::regclass, 'internal.provider_model_catalog_refreshes'::regclass,
  'internal.factory_workflow_foreman_model_denylist'::regclass);
select is((select count(*)::integer from pg_policies where schemaname = 'internal'
    and tablename in ('provider_model_catalog', 'provider_model_catalog_refreshes',
      'factory_workflow_foreman_model_denylist')), 0,
  'the catalog, refresh and denylist tables have no policies');

select ok(has_function_privilege('authenticated', 'public.list_provider_model_catalog()', 'execute'),
  'authenticated can read the catalog through its RPC');
select ok(not has_function_privilege('anon', 'public.list_provider_model_catalog()', 'execute'),
  'anon cannot call the catalog RPC');
select ok(has_function_privilege('service_role', function_name, 'execute')
    and not has_function_privilege('authenticated', function_name, 'execute')
    and not has_function_privilege('anon', function_name, 'execute'),
  format('%s is service-role only', function_name))
from unnest(array['public.claim_provider_model_catalog_refresh(text)',
  'public.refresh_provider_model_catalog(text,uuid,jsonb)']) function_name;
select ok((select prosecdef and proconfig @> array['search_path=""']
    from pg_proc where oid = function_name::regprocedure),
  format('%s is a security definer with an empty search_path', function_name))
from unnest(array['public.list_provider_model_catalog()', 'public.claim_provider_model_catalog_refresh(text)',
  'public.refresh_provider_model_catalog(text,uuid,jsonb)']) function_name;

-- The refresh lease: one claim per 12 hours, shared by every runner.
set local role service_role;
create temp table lease as select public.claim_provider_model_catalog_refresh('openrouter') as token;
select isnt((select token from lease), null, 'the first runner claims a refresh');
select is(public.claim_provider_model_catalog_refresh('openrouter'), null,
  'a concurrent runner cannot claim while the lease is live');
select throws_ok($$select public.claim_provider_model_catalog_refresh('openai')$$, '22023',
  'Unknown model catalog provider.', 'only the OpenRouter catalog can be refreshed');
select throws_ok($$select public.refresh_provider_model_catalog('openrouter', gen_random_uuid(),
    '[{"model_id":"openrouter/a/b"}]')$$, 'PT409', 'The model catalog refresh lease is not held.',
  'a refresh without the live lease is refused');
select throws_ok(format($$select public.refresh_provider_model_catalog('openrouter', %L, '[]')$$,
    (select token from lease)), '22023', 'The model catalog must list between 1 and 5000 models.',
  'an empty list is refused');
select throws_ok(format($$select public.refresh_provider_model_catalog('openrouter', %L,
    '[{"model_id":"openrouter/~a/b-latest"}]')$$, (select token from lease)), '23514', null,
  'a moving alias cannot be stored');
select throws_ok(format($$select public.refresh_provider_model_catalog('openrouter', %L,
    '[{"model_id":"openrouter/a/b","pricing":{"prompt":"-1"}}]')$$, (select token from lease)), '23514', null,
  'a negative price cannot be stored');

select is(public.refresh_provider_model_catalog('openrouter', (select token from lease), $json$[
  {"model_id": "openrouter/anthropic/claude-opus-5.5", "canonical_slug": "anthropic/claude-opus-5.5-20261101",
   "name": "Anthropic: Claude Opus 5.5", "context_length": 1000000, "max_completion_tokens": 128000,
   "pricing": {"prompt": "0.000005", "completion": "0.000025"},
   "supported_parameters": ["max_tokens", "response_format"]},
  {"model_id": "openrouter/acme/no-cap", "name": "Acme: No cap",
   "pricing": {"prompt": "0.000001", "completion": "0.000002"}, "supported_parameters": ["tools"]},
  {"model_id": "openrouter/acme/unpriced", "name": "Acme: Unpriced", "supported_parameters": ["max_tokens"]},
  {"model_id": "openrouter/acme/retiring", "name": "Acme: Retiring",
   "pricing": {"prompt": "0.000001", "completion": "0.000002"}, "supported_parameters": ["max_tokens"]}
]$json$), '{"listed": 4, "pruned": 0, "delisted": 0, "upserted": 4}'::jsonb,
  'the leased runner upserts the fetched models');
select is(public.claim_provider_model_catalog_refresh('openrouter'), null,
  'a successful refresh is not repeated within 12 hours');
select throws_ok(format($$select public.refresh_provider_model_catalog('openrouter', %L,
    '[{"model_id":"openrouter/a/b"}]')$$, (select token from lease)), 'PT409', null,
  'a finished lease cannot be reused');
reset role;

-- Twelve hours later the next refresh delists a model the list dropped.
update internal.provider_model_catalog_refreshes
set last_success_at = now() - interval '13 hours', last_attempt_at = now() - interval '13 hours';
update internal.provider_model_catalog set last_seen_at = now() - interval '13 hours';
set local role service_role;
truncate lease;
insert into lease select public.claim_provider_model_catalog_refresh('openrouter');
select isnt((select token from lease), null, 'the refresh is due again after 12 hours');
select is(public.refresh_provider_model_catalog('openrouter', (select token from lease), $json$[
  {"model_id": "openrouter/anthropic/claude-opus-5.5", "name": "Anthropic: Claude Opus 5.5",
   "pricing": {"prompt": "0.000005", "completion": "0.000025"}, "supported_parameters": ["max_tokens"]},
  {"model_id": "openrouter/acme/no-cap", "name": "Acme: No cap",
   "pricing": {"prompt": "0.000001", "completion": "0.000002"}, "supported_parameters": ["tools"]},
  {"model_id": "openrouter/acme/unpriced", "name": "Acme: Unpriced", "supported_parameters": ["max_tokens"]}
]$json$) ->> 'delisted', '1', 'a model missing from the new list is delisted');
reset role;

-- A truncated answer cannot delist the catalog.
update internal.provider_model_catalog_refreshes
set last_success_at = now() - interval '13 hours', last_attempt_at = now() - interval '13 hours';
update internal.provider_model_catalog set last_seen_at = now() - interval '13 hours';
set local role service_role;
truncate lease;
insert into lease select public.claim_provider_model_catalog_refresh('openrouter');
select is(public.refresh_provider_model_catalog('openrouter', (select token from lease),
    '[{"model_id":"openrouter/acme/no-cap","name":"Acme: No cap"}]') ->> 'delisted', '0',
  'a list under half the current size delists nothing');
reset role;

-- Authenticated users read display fields through the RPC, never the tables.
insert into internal.factory_workflow_foreman_model_denylist (model, reason)
values ('openrouter/acme/no-cap', 'Test denial.');
set local role authenticated;
select is(public.list_provider_model_catalog(), '[]'::jsonb,
  'the RPC returns nothing without a signed-in user');
set local request.jwt.claim.sub = '6e0c1a5e-0000-4000-8000-000000000099';
select is((select array_agg(model ->> 'model_id' || ':' || (model ->> 'foreman_capable') || ':'
      || (model ->> 'delisted') order by model ->> 'model_id')
    from jsonb_array_elements(public.list_provider_model_catalog()) model),
  array['openrouter/acme/no-cap:false:false', 'openrouter/acme/retiring:true:true',
    'openrouter/acme/unpriced:false:false', 'openrouter/anthropic/claude-opus-5.5:true:false'],
  'the RPC marks foreman-capable and delisted models');
select is((select model #>> '{pricing,completion}'
    from jsonb_array_elements(public.list_provider_model_catalog()) model
    where model ->> 'model_id' = 'openrouter/anthropic/claude-opus-5.5'), '0.000025',
  'the RPC returns display pricing');
select throws_ok($$select * from internal.provider_model_catalog$$, '42501', null,
  'authenticated cannot select the catalog table');
select throws_ok($$insert into internal.provider_model_catalog (provider, model_id) values ('openrouter', 'openrouter/a/b')$$,
  '42501', null, 'authenticated cannot write the catalog table');
select throws_ok($$select public.claim_provider_model_catalog_refresh('openrouter')$$, '42501', null,
  'authenticated cannot claim a refresh');
reset role;
set local role anon;
select throws_ok($$select public.list_provider_model_catalog()$$, '42501', null,
  'anon cannot call the catalog RPC');
reset role;

-- PostgREST caps row sets at api.max_rows (1000); the RPC returns one JSON
-- array, so a catalog larger than that reaches the pickers whole.
insert into internal.provider_model_catalog (provider, model_id, name)
select 'openrouter', format('openrouter/bulk/model-%s', n), format('Bulk %s', n)
from generate_series(1, 1200) n;
set local role authenticated;
select is((select jsonb_typeof(catalog) || ':' || jsonb_array_length(catalog)
    from (select public.list_provider_model_catalog() as catalog) result), 'array:1204',
  'the RPC returns every model in one JSON array, beyond the API row cap');
reset role;

select * from finish();
rollback;
