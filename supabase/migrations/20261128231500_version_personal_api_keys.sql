alter table public.user_claude_code_credentials
  add column credential_generation uuid not null default gen_random_uuid();

alter table public.user_opencode_credentials
  add column credential_generation uuid not null default gen_random_uuid();

alter table public.user_opencode_provider_credentials
  add column credential_generation uuid not null default gen_random_uuid();

create function internal.rotate_personal_api_key_generation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.credential_generation := pg_catalog.gen_random_uuid();
  return new;
end;
$$;

revoke all on function internal.rotate_personal_api_key_generation() from public, anon, authenticated;

create trigger rotate_personal_api_key_generation
before update of encrypted_api_key on public.user_claude_code_credentials
for each row execute function internal.rotate_personal_api_key_generation();

create trigger rotate_personal_api_key_generation
before update of encrypted_api_key on public.user_opencode_credentials
for each row execute function internal.rotate_personal_api_key_generation();

create trigger rotate_personal_api_key_generation
before update of encrypted_api_key on public.user_opencode_provider_credentials
for each row execute function internal.rotate_personal_api_key_generation();
