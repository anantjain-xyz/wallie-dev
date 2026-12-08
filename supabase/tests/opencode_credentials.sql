begin;

create extension if not exists pgtap with schema extensions;

select plan(24);
set local "request.jwt.claim.role" = 'service_role';

select has_table(
  'public',
  'user_opencode_credentials',
  'OpenCode credential table exists'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.user_opencode_credentials'::regclass),
  'OpenCode credentials have RLS enabled'
);
select ok(
  has_table_privilege('service_role', 'public.user_opencode_credentials', 'INSERT')
  and has_table_privilege('service_role', 'public.user_opencode_credentials', 'SELECT')
  and has_table_privilege('service_role', 'public.user_opencode_credentials', 'UPDATE')
  and has_table_privilege('service_role', 'public.user_opencode_credentials', 'DELETE'),
  'service role can manage OpenCode credentials'
);
select ok(
  not has_table_privilege('authenticated', 'public.user_opencode_credentials', 'SELECT')
  and has_column_privilege('authenticated', 'public.user_opencode_credentials', 'credential_generation', 'SELECT')
  and not has_column_privilege('authenticated', 'public.user_opencode_credentials', 'encrypted_api_key', 'SELECT')
  and has_table_privilege('authenticated', 'public.user_opencode_credentials', 'DELETE'),
  'authenticated users receive self-service status-column read and delete grants'
);
select ok(
  not has_table_privilege('authenticated', 'public.user_opencode_credentials', 'INSERT')
  and not has_table_privilege('authenticated', 'public.user_opencode_credentials', 'UPDATE'),
  'authenticated users cannot write credential ciphertext directly'
);

insert into public.user_opencode_credentials (user_id, encrypted_api_key)
values
  ('a1b2c3d4-0001-4000-8000-000000000001', 'encrypted-owner'),
  ('a1b2c3d4-0002-4000-8000-000000000002', 'encrypted-other');

set local role authenticated;
set local "request.jwt.claim.sub" = 'a1b2c3d4-0001-4000-8000-000000000001';

select is(
  (select count(*) from public.user_opencode_credentials),
  1::bigint,
  'authenticated users can select only their own OpenCode credential'
);
select throws_ok(
  $$
    select encrypted_api_key
    from public.user_opencode_credentials
    where user_id = 'a1b2c3d4-0001-4000-8000-000000000001'
  $$,
  '42501',
  null,
  'authenticated users cannot select ciphertext even from their own row'
);

delete from public.user_opencode_credentials
where user_id = 'a1b2c3d4-0002-4000-8000-000000000002';

select is(
  (select count(*) from public.user_opencode_credentials),
  1::bigint,
  'authenticated users cannot delete another user credential'
);

delete from public.user_opencode_credentials
where user_id = 'a1b2c3d4-0001-4000-8000-000000000001';

select is(
  (select count(*) from public.user_opencode_credentials),
  0::bigint,
  'authenticated users can delete their own credential'
);

reset role;
set local "request.jwt.claim.role" = 'service_role';

select is(
  (
    select count(*)
    from public.user_opencode_credentials
    where user_id = 'a1b2c3d4-0002-4000-8000-000000000002'
  ),
  1::bigint,
  'service role still sees the cross-user credential hidden by RLS'
);

select lives_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"opencode"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_provider'
  $$,
  'workspace agent config accepts the OpenCode provider'
);
select lives_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"opencode/gpt-5.6-sol"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  'workspace agent config accepts lowercase OpenCode model ids'
);
select throws_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"OpenCode/gpt-5.6-sol"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  '23514',
  null,
  'workspace agent config rejects uppercase OpenCode model ids'
);
select lives_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"anthropic/claude-sonnet-4-5"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  'workspace agent config accepts lowercase provider/model ids'
);
select lives_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"opencode-go/glm-5.3"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  'workspace agent config accepts custom opencode provider ids'
);
select lives_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"openrouter/anthropic/claude-sonnet-4"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  'workspace agent config accepts model ids with slashes after the provider'
);
select throws_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"opencode-go/GLM-5.3"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  '23514',
  null,
  'workspace agent config rejects uppercase segments in provider/model ids'
);
select throws_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"opencode-go/glm-5.3/"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  '23514',
  null,
  'workspace agent config rejects provider/model ids with empty segments'
);
select lives_ok(
  $$
    update public.workspace_agent_config
    set value_json = '"openrouter/~deepseek/deepseek-flash-latest"'::jsonb
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
      and key = 'agent_model'
  $$,
  'workspace agent config accepts a provider alias marker on the model id'
);
select throws_ok(
  format(
    $$
      update public.workspace_agent_config
      set value_json = %L::jsonb
      where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
        and key = 'agent_model'
    $$,
    to_jsonb(model)::text
  ),
  '23514',
  null,
  'workspace agent config rejects a misplaced alias marker: ' || model
)
from (values
  ('~openrouter/deepseek/deepseek-flash-latest'),
  ('openrouter/deepseek/~deepseek-flash-latest'),
  ('openrouter/~~deepseek/deepseek-flash-latest'),
  ('openrouter/~'),
  ('~deepseek-flash-latest')
) as misplaced(model);

select * from finish();
rollback;
