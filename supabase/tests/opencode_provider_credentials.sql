begin;

create extension if not exists pgtap with schema extensions;

select plan(6);
set local "request.jwt.claim.role" = 'service_role';

select throws_ok(
  $$
    insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
    values ('a1b2c3d4-0001-4000-8000-000000000001', 'opencode', 'encrypted-zen-shadow')
  $$,
  '23514',
  null,
  'provider_id rejects the reserved Zen opencode prefix'
);
select throws_ok(
  $$
    insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
    values ('a1b2c3d4-0001-4000-8000-000000000001', 'OpenRouter', 'encrypted-uppercase')
  $$,
  '23514',
  null,
  'provider_id rejects uppercase slugs'
);
select throws_ok(
  $$
    insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
    values ('a1b2c3d4-0001-4000-8000-000000000001', 'open router', 'encrypted-space')
  $$,
  '23514',
  null,
  'provider_id rejects slugs with spaces'
);
select throws_ok(
  $$
    insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
    values ('a1b2c3d4-0001-4000-8000-000000000001', 'open/router', 'encrypted-slash')
  $$,
  '23514',
  null,
  'provider_id rejects slugs with slashes'
);
select throws_ok(
  $$
    insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
    values ('a1b2c3d4-0001-4000-8000-000000000001', '-leading', 'encrypted-leading')
  $$,
  '23514',
  null,
  'provider_id rejects slugs that start with a dash'
);
select lives_ok(
  $$
    insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
    values ('a1b2c3d4-0001-4000-8000-000000000001', 'anthropic', 'encrypted-anthropic'),
      ('a1b2c3d4-0001-4000-8000-000000000001', 'openrouter', 'encrypted-openrouter')
  $$,
  'one user can store keys for several providers named by a lowercase slug'
);

select * from finish();
rollback;
