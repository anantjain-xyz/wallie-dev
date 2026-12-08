begin;
create extension if not exists pgtap with schema extensions;
select plan(90);

-- Signed-in browser clients may read their own personal credential status, but
-- never the stored ciphertext. These are inert fixtures, never usable keys.
insert into auth.users (id, email) values
  ('c1fe0000-0000-4000-8000-000000000001', 'ciphertext-owner@example.test'),
  ('c1fe0000-0000-4000-8000-000000000002', 'ciphertext-other@example.test');

insert into public.user_codex_credentials (user_id, credential_type, encrypted_credential)
values
  ('c1fe0000-0000-4000-8000-000000000001', 'platform_api_key', 'cipher-owner'),
  ('c1fe0000-0000-4000-8000-000000000002', 'platform_api_key', 'cipher-other');
insert into public.user_claude_code_credentials (user_id, encrypted_api_key)
values
  ('c1fe0000-0000-4000-8000-000000000001', 'cipher-owner'),
  ('c1fe0000-0000-4000-8000-000000000002', 'cipher-other');
insert into public.user_cursor_credentials (user_id, encrypted_api_key, api_key_expires_at)
values
  ('c1fe0000-0000-4000-8000-000000000001', 'cipher-owner', now() + interval '1 day'),
  ('c1fe0000-0000-4000-8000-000000000002', 'cipher-other', now() + interval '1 day');
insert into public.user_opencode_credentials (user_id, encrypted_api_key)
values
  ('c1fe0000-0000-4000-8000-000000000001', 'cipher-owner'),
  ('c1fe0000-0000-4000-8000-000000000002', 'cipher-other');
insert into public.user_opencode_provider_credentials (user_id, provider_id, encrypted_api_key)
values
  ('c1fe0000-0000-4000-8000-000000000001', 'openrouter', 'cipher-owner'),
  ('c1fe0000-0000-4000-8000-000000000002', 'openrouter', 'cipher-other');

create temp table ciphertext_cases (tbl text primary key, cipher text not null, visible text[] not null);
insert into ciphertext_cases values
  ('user_codex_credentials', 'encrypted_credential', array[
    'access_token_expires_at', 'account_email', 'account_id', 'auth_cache_last_refresh',
    'auth_reconnect_reason', 'auth_reconnect_required', 'created_at', 'credential_generation',
    'credential_type', 'credential_version', 'scope', 'updated_at', 'user_id']),
  ('user_claude_code_credentials', 'encrypted_api_key', array[
    'created_at', 'credential_generation', 'updated_at', 'user_id']),
  ('user_cursor_credentials', 'encrypted_api_key', array[
    'account_email', 'api_key_expires_at', 'created_at', 'credential_generation',
    'reconnect_reason', 'reconnect_required', 'updated_at', 'user_id']),
  ('user_opencode_credentials', 'encrypted_api_key', array[
    'created_at', 'credential_generation', 'updated_at', 'user_id']),
  ('user_opencode_provider_credentials', 'encrypted_api_key', array[
    'created_at', 'credential_generation', 'provider_id', 'updated_at', 'user_id']);
grant select on ciphertext_cases to service_role, authenticated, anon;

-- Catalog: grants -----------------------------------------------------------

select ok(not has_table_privilege('authenticated', 'public.' || tbl, 'SELECT'),
  tbl || ': authenticated has no table-wide SELECT')
from ciphertext_cases order by tbl;

select is(
  (select array_agg(a.attname::text order by a.attname)
   from pg_attribute a
   where a.attrelid = ('public.' || tbl)::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')),
  visible,
  tbl || ': authenticated can SELECT exactly the non-ciphertext columns')
from ciphertext_cases order by tbl;

select ok(
  has_table_privilege('authenticated', 'public.' || tbl, 'DELETE')
  and not has_table_privilege('authenticated', 'public.' || tbl, 'INSERT, UPDATE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('authenticated', 'public.' || tbl, 'INSERT, UPDATE, REFERENCES'),
  tbl || ': authenticated keeps DELETE and gains no write privilege')
from ciphertext_cases order by tbl;

select ok(
  not has_table_privilege('anon', 'public.' || tbl, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('anon', 'public.' || tbl, 'SELECT, INSERT, UPDATE, REFERENCES'),
  tbl || ': anon has no privilege')
from ciphertext_cases order by tbl;

select ok(
  not exists (
    select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    where c.oid = ('public.' || tbl)::regclass and acl.grantee = 0)
  and not exists (
    select 1 from pg_attribute a, aclexplode(a.attacl) acl
    where a.attrelid = ('public.' || tbl)::regclass and acl.grantee = 0),
  tbl || ': PUBLIC has no table or column privilege')
from ciphertext_cases order by tbl;

select ok(
  has_table_privilege('service_role', 'public.' || tbl, 'SELECT')
  and has_table_privilege('service_role', 'public.' || tbl, 'INSERT')
  and has_table_privilege('service_role', 'public.' || tbl, 'UPDATE')
  and has_table_privilege('service_role', 'public.' || tbl, 'DELETE')
  and has_column_privilege('service_role', 'public.' || tbl, cipher, 'SELECT'),
  tbl || ': service_role keeps full access including ciphertext')
from ciphertext_cases order by tbl;

-- Authenticated owner -------------------------------------------------------

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c1fe0000-0000-4000-8000-000000000001';

select results_eq(
  format('select user_id from public.%I', tbl),
  $$values ('c1fe0000-0000-4000-8000-000000000001'::uuid)$$,
  tbl || ': authenticated user sees only their own row')
from ciphertext_cases order by tbl;

select lives_ok(
  format('select %s from public.%I', (select string_agg(quote_ident(c), ', ') from unnest(visible) c), tbl),
  tbl || ': authenticated user can read every non-secret column of their row')
from ciphertext_cases order by tbl;

select throws_ok(
  format('select %I from public.%I', cipher, tbl),
  '42501', null,
  tbl || ': selecting the ciphertext column is denied')
from ciphertext_cases order by tbl;

select throws_ok(
  format('select * from public.%I', tbl),
  '42501', null,
  tbl || ': select * is denied')
from ciphertext_cases order by tbl;

select results_eq(
  format('select count(*)::int from public.%I where user_id = %L', tbl, 'c1fe0000-0000-4000-8000-000000000002'),
  $$values (0)$$,
  tbl || ': another user''s row is invisible')
from ciphertext_cases order by tbl;

select lives_ok(
  format('delete from public.%I where user_id = %L', tbl, 'c1fe0000-0000-4000-8000-000000000002'),
  tbl || ': deleting another user''s row is a silent no-op')
from ciphertext_cases order by tbl;

select lives_ok(
  format('delete from public.%I where user_id = %L and credential_generation is not null',
    tbl, 'c1fe0000-0000-4000-8000-000000000001'),
  tbl || ': authenticated user can delete their own row')
from ciphertext_cases order by tbl;

select results_eq(
  format('select count(*)::int from public.%I', tbl),
  $$values (0)$$,
  tbl || ': own row is gone after delete')
from ciphertext_cases order by tbl;

-- Anonymous -----------------------------------------------------------------

reset role;
set local role anon;
set local "request.jwt.claim.role" = 'anon';
set local "request.jwt.claim.sub" = '';

select throws_ok(
  format('select user_id from public.%I', tbl),
  '42501', null,
  tbl || ': anon cannot read status columns')
from ciphertext_cases order by tbl;

select throws_ok(
  format('select %I from public.%I', cipher, tbl),
  '42501', null,
  tbl || ': anon cannot read ciphertext')
from ciphertext_cases order by tbl;

-- Service role --------------------------------------------------------------

reset role;
set local role service_role;
set local "request.jwt.claim.role" = 'service_role';

select results_eq(
  format('select %I from public.%I where user_id = %L', cipher, tbl, 'c1fe0000-0000-4000-8000-000000000002'),
  $$values ('cipher-other'::text)$$,
  tbl || ': service_role still reads ciphertext; the cross-user delete removed nothing')
from ciphertext_cases order by tbl;

select results_eq(
  format('select count(*)::int from public.%I where user_id = %L', tbl, 'c1fe0000-0000-4000-8000-000000000001'),
  $$values (0)$$,
  tbl || ': the owner''s self-delete removed their row')
from ciphertext_cases order by tbl;

reset role;
select * from finish();
rollback;
