begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

insert into auth.users (id, email)
values ('84d9d311-ac60-4316-82ca-338ccb937d73', 'credential-generation@example.test');

insert into public.user_claude_code_credentials (user_id, encrypted_api_key)
values ('84d9d311-ac60-4316-82ca-338ccb937d73', 'fixture-ciphertext-a');
insert into public.user_opencode_credentials (user_id, encrypted_api_key)
values ('84d9d311-ac60-4316-82ca-338ccb937d73', 'fixture-ciphertext-a');
insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
values
  ('84d9d311-ac60-4316-82ca-338ccb937d73', 'opencode-go', 'fixture-ciphertext-a'),
  ('84d9d311-ac60-4316-82ca-338ccb937d73', 'openrouter', 'fixture-adjacent');

create temporary table confirmed_versions as
select 'claude' as slot, credential_generation, updated_at from public.user_claude_code_credentials
where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73'
union all
select 'zen', credential_generation, updated_at from public.user_opencode_credentials
where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73'
union all
select provider_id, credential_generation, updated_at from public.user_opencode_provider_credentials
where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73';

update public.user_claude_code_credentials set encrypted_api_key = 'fixture-ciphertext-b'
where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73';
update public.user_opencode_credentials set encrypted_api_key = 'fixture-ciphertext-b'
where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73';
update public.user_opencode_provider_credentials set encrypted_api_key = 'fixture-ciphertext-b'
where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73' and provider_id = 'opencode-go';

select isnt(
  (select credential_generation from public.user_claude_code_credentials where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73'),
  (select credential_generation from confirmed_versions where slot = 'claude'),
  'a legacy Claude Code writer rotates the generation without supplying one'
);
select isnt(
  (select credential_generation from public.user_opencode_credentials where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73'),
  (select credential_generation from confirmed_versions where slot = 'zen'),
  'a legacy Zen writer rotates the generation without supplying one'
);
select ok(
  (select p.credential_generation <> v.credential_generation and p.updated_at = v.updated_at
   from public.user_opencode_provider_credentials p
   join confirmed_versions v on v.slot = p.provider_id
   where p.user_id = '84d9d311-ac60-4316-82ca-338ccb937d73' and p.provider_id = 'opencode-go'),
  'a same-timestamp replacement rotates a custom provider generation'
);

with removed as (
  delete from public.user_opencode_provider_credentials
  where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73'
    and provider_id = 'opencode-go'
    and credential_generation = (select credential_generation from confirmed_versions where slot = 'opencode-go')
  returning 1
)
select is((select count(*) from removed), 0::bigint, 'a stale version cannot remove the replacement');

with removed as (
  delete from public.user_opencode_provider_credentials
  where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73'
    and provider_id = 'opencode-go'
    and credential_generation = (
      select credential_generation from public.user_opencode_provider_credentials
      where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73' and provider_id = 'opencode-go'
    )
  returning 1
)
select is((select count(*) from removed), 1::bigint, 'the confirmed replacement can be removed');

select is(
  (select credential_generation from public.user_opencode_provider_credentials
   where user_id = '84d9d311-ac60-4316-82ca-338ccb937d73' and provider_id = 'openrouter'),
  (select credential_generation from confirmed_versions where slot = 'openrouter'),
  'the adjacent custom provider key is untouched'
);

select * from finish();
rollback;
