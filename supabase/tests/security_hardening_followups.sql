begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.sec_id(slot integer) returns uuid language sql immutable as $$
  select ('5ec00000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Users: 1 owns A, 2 owns B, 3 and 4 are ordinary members of A, 6 owns A and B.
insert into auth.users(id, email) values
  (pg_temp.sec_id(1), 'sec-owner-a@example.test'),
  (pg_temp.sec_id(2), 'sec-owner-b@example.test'),
  (pg_temp.sec_id(3), 'sec-member-a@example.test'),
  (pg_temp.sec_id(4), 'sec-other-member-a@example.test'),
  (pg_temp.sec_id(6), 'sec-owner-both@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.sec_id(101), 'sec-hardening-a', 'Security hardening A'),
  (pg_temp.sec_id(102), 'sec-hardening-b', 'Security hardening B');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.sec_id(201), pg_temp.sec_id(101), pg_temp.sec_id(1), 'human', 'owner'),
  (pg_temp.sec_id(202), pg_temp.sec_id(102), pg_temp.sec_id(2), 'human', 'owner'),
  (pg_temp.sec_id(203), pg_temp.sec_id(101), pg_temp.sec_id(3), 'human', 'member'),
  (pg_temp.sec_id(204), pg_temp.sec_id(101), pg_temp.sec_id(4), 'human', 'member'),
  (pg_temp.sec_id(206), pg_temp.sec_id(101), pg_temp.sec_id(6), 'human', 'owner'),
  (pg_temp.sec_id(207), pg_temp.sec_id(102), pg_temp.sec_id(6), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id,
  target_type, target_name, permissions) values
  (pg_temp.sec_id(301), pg_temp.sec_id(101), 51200301, 'https://github.test/installations/51200301', 5120,
    'Organization', 'sec-a', '{}'),
  (pg_temp.sec_id(302), pg_temp.sec_id(102), 51200302, 'https://github.test/installations/51200302', 5120,
    'Organization', 'sec-b', '{}');
-- Repositories 401-403 belong to A; 411-412 belong to B.
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name,
  private, html_url) values
  (pg_temp.sec_id(401), pg_temp.sec_id(101), pg_temp.sec_id(301), 51200401, 'a1', 'sec/a1', true, 'https://github.test/sec/a1'),
  (pg_temp.sec_id(402), pg_temp.sec_id(101), pg_temp.sec_id(301), 51200402, 'a2', 'sec/a2', true, 'https://github.test/sec/a2'),
  (pg_temp.sec_id(403), pg_temp.sec_id(101), pg_temp.sec_id(301), 51200403, 'a3', 'sec/a3', true, 'https://github.test/sec/a3'),
  (pg_temp.sec_id(411), pg_temp.sec_id(102), pg_temp.sec_id(302), 51200411, 'b1', 'sec/b1', true, 'https://github.test/sec/b1'),
  (pg_temp.sec_id(412), pg_temp.sec_id(102), pg_temp.sec_id(302), 51200412, 'b2', 'sec/b2', true, 'https://github.test/sec/b2');

-- ===========================================================================
-- Part 1: save_workspace_repository_profile is not executable by anon.
-- ===========================================================================
select ok(not has_function_privilege('anon',
  'public.save_workspace_repository_profile(uuid,uuid,text,text[],text[],text,text,text,text[],text,text,jsonb)', 'EXECUTE'),
  'anon cannot execute save_workspace_repository_profile');
select ok(has_function_privilege('authenticated',
  'public.save_workspace_repository_profile(uuid,uuid,text,text[],text[],text,text,text,text[],text,text,jsonb)', 'EXECUTE'),
  'authenticated keeps execute on save_workspace_repository_profile');
select ok(has_function_privilege('service_role',
  'public.save_workspace_repository_profile(uuid,uuid,text,text[],text[],text,text,text,text[],text,text,jsonb)', 'EXECUTE'),
  'service_role keeps execute on save_workspace_repository_profile');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE')), 0::bigint,
  'no public function is executable by anon');

set local role anon;
set local request.jwt.claim.role = 'anon';
set local request.jwt.claim.sub = '';
select throws_ok($q$select public.save_workspace_repository_profile(
  '5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000401',
  'pnpm', '{typescript}', '{nextjs}', 'pnpm install', 'pnpm build', 'pnpm test', '{}', '', 'high', '[]')$q$,
  '42501', 'permission denied for function save_workspace_repository_profile', 'anon is denied execute on save_workspace_repository_profile');

set local role service_role;
set local request.jwt.claim.role = 'service_role';
select lives_ok($q$select public.save_workspace_repository_profile(
  '5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000401',
  'pnpm', '{typescript}', '{nextjs}', 'pnpm install', 'pnpm build', 'pnpm test', '{}', '', 'high', '[]')$q$,
  'service_role can save a repository profile');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5ec00000-0000-4000-8000-000000000001';
select lives_ok($q$select public.save_workspace_repository_profile(
  '5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000402',
  'npm', '{typescript}', '{}', 'npm ci', 'npm run build', 'npm test', '{}', '', 'manual', '[]')$q$,
  'an authenticated workspace manager can still save a repository profile');
reset role;
set local request.jwt.claim.role = 'service_role';
select is((select github_repository_id from public.workspace_repository_profiles
  where workspace_id = pg_temp.sec_id(101) and is_primary), pg_temp.sec_id(402),
  'the authenticated save became the primary profile');

-- ===========================================================================
-- Part 2: service-only internal tables have RLS enabled.
-- ===========================================================================
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'internal' and c.relrowsecurity and c.relname in (
    'benchmark_inference_providers', 'factory_benchmark_evaluation_blocks',
    'factory_benchmark_inference_connections', 'factory_benchmark_inference_receipts',
    'factory_benchmark_inference_requests', 'factory_benchmark_live_sandbox_bindings',
    'factory_routing_canary_alert_state', 'factory_routing_canary_override_requests',
    'workspace_issue_counters')), 9::bigint, 'the nine internal tables have RLS enabled');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'internal' and c.relkind in ('r', 'p') and not c.relrowsecurity), 0::bigint,
  'every internal table has RLS enabled');

set local role service_role;
set local request.jwt.claim.role = 'service_role';
create temp table sec_created_workspace on commit drop as
  select * from public.create_workspace(pg_temp.sec_id(1), 'Security hardening created', 'sec-hardening-created');
select is((select last_issue_number from internal.workspace_issue_counters
  where workspace_id = (select id from sec_created_workspace)), 0,
  'service-role create_workspace still writes and reads workspace_issue_counters');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5ec00000-0000-4000-8000-000000000001';
select throws_ok($q$select count(*) from internal.workspace_issue_counters$q$, '42501', null,
  'authenticated still has no access to workspace_issue_counters');
reset role;
set local request.jwt.claim.role = 'service_role';

-- ===========================================================================
-- Part 3: rewritten owner policies keep the same behaviour.
-- ===========================================================================
select is((select count(*) from pg_policies
  where schemaname = 'public'
    and regexp_replace(coalesce(qual, '') || ' ' || coalesce(with_check, ''),
      '\(\s*SELECT\s+(auth\.(uid|role|jwt|email)|current_setting)\([^)]*\)( AS \w+)?\)', '', 'g')
      ~ '(auth\.(uid|role|jwt|email)|current_setting)\('), 0::bigint,
  'no public policy calls auth.* or current_setting outside a scalar subselect');

-- profiles. Authenticated has no INSERT/UPDATE grant on profiles today; grant
-- it inside this rolled-back transaction so the policy logic itself is tested.
insert into public.profiles(id, full_name) values
  (pg_temp.sec_id(1), 'Owner A'), (pg_temp.sec_id(2), 'Owner B');
grant insert, update on public.profiles to authenticated;

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5ec00000-0000-4000-8000-000000000001';
select is((select array_agg(id) from public.profiles where id in (pg_temp.sec_id(1), pg_temp.sec_id(2))),
  array[pg_temp.sec_id(1)], 'profiles_select_self shows only the caller''s profile');
update public.profiles set full_name = 'Renamed' where id in (pg_temp.sec_id(1), pg_temp.sec_id(2));
select throws_ok($q$update public.profiles set id = '5ec00000-0000-4000-8000-000000000004'
  where id = '5ec00000-0000-4000-8000-000000000001'$q$, '42501', null,
  'profiles_update_self WITH CHECK rejects moving a profile to another user');
select throws_ok($q$insert into public.profiles(id) values ('5ec00000-0000-4000-8000-000000000004')$q$,
  '42501', null, 'profiles_insert_self rejects inserting another user''s profile');
set local request.jwt.claim.sub = '5ec00000-0000-4000-8000-000000000003';
select lives_ok($q$insert into public.profiles(id) values ('5ec00000-0000-4000-8000-000000000003')$q$,
  'profiles_insert_self allows inserting the caller''s own profile');
reset role;
set local request.jwt.claim.role = 'service_role';
select is((select full_name from public.profiles where id = pg_temp.sec_id(1)), 'Renamed',
  'profiles_update_self lets the owner update their profile');
select is((select full_name from public.profiles where id = pg_temp.sec_id(2)), 'Owner B',
  'profiles_update_self does not let another user update the profile');

-- workspace_members preferences.
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5ec00000-0000-4000-8000-000000000003';
update public.workspace_members set preferences = '{"sec":"mine"}'::jsonb
  where workspace_id = pg_temp.sec_id(101);
reset role;
set local request.jwt.claim.role = 'service_role';
select is((select preferences from public.workspace_members where id = pg_temp.sec_id(203)),
  '{"sec":"mine"}'::jsonb, 'workspace_members_update_own_preferences lets a member update their own row');
select is((select count(*) from public.workspace_members
  where workspace_id = pg_temp.sec_id(101) and preferences = '{"sec":"mine"}'::jsonb), 1::bigint,
  'workspace_members_update_own_preferences does not update other members');

-- Personal credentials (select and delete policies on both tables).
insert into public.user_claude_code_credentials(user_id, encrypted_api_key) values
  (pg_temp.sec_id(1), 'ciphertext-1'), (pg_temp.sec_id(2), 'ciphertext-2');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential) values
  (pg_temp.sec_id(1), 'codex_access_token', 'ciphertext-1'),
  (pg_temp.sec_id(2), 'codex_access_token', 'ciphertext-2');
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '5ec00000-0000-4000-8000-000000000001';
select is((select array_agg(user_id) from public.user_claude_code_credentials
  where user_id in (pg_temp.sec_id(1), pg_temp.sec_id(2))), array[pg_temp.sec_id(1)],
  'user_claude_code_credentials_select_self shows only the caller''s row');
select is((select array_agg(user_id) from public.user_codex_credentials
  where user_id in (pg_temp.sec_id(1), pg_temp.sec_id(2))), array[pg_temp.sec_id(1)],
  'user_codex_credentials_select_self shows only the caller''s row');
delete from public.user_claude_code_credentials where user_id in (pg_temp.sec_id(1), pg_temp.sec_id(2));
delete from public.user_codex_credentials where user_id in (pg_temp.sec_id(1), pg_temp.sec_id(2));
reset role;
set local request.jwt.claim.role = 'service_role';
select is((select array_agg(user_id) from public.user_claude_code_credentials
  where user_id in (pg_temp.sec_id(1), pg_temp.sec_id(2))), array[pg_temp.sec_id(2)],
  'user_claude_code_credentials_delete_self deletes only the caller''s row');
select is((select array_agg(user_id) from public.user_codex_credentials
  where user_id in (pg_temp.sec_id(1), pg_temp.sec_id(2))), array[pg_temp.sec_id(2)],
  'user_codex_credentials_delete_self deletes only the caller''s row');

-- factory_oauth_grants: consenting member and managers see the grant.
insert into public.factory_oauth_clients(id, workspace_id, name, redirect_uris, allowed_scopes, created_by_member_id)
  values (pg_temp.sec_id(501), pg_temp.sec_id(101), 'Security client', '{https://example.test/callback}',
    '{sessions:read}', pg_temp.sec_id(201));
insert into public.factory_oauth_grants(id, client_id, workspace_id, consenting_member_id, scopes, created_at, expires_at)
  values (pg_temp.sec_id(502), pg_temp.sec_id(501), pg_temp.sec_id(101), pg_temp.sec_id(203), '{sessions:read}',
    now(), now() + interval '1 day');
create function pg_temp.visible_sec_grants(sub uuid) returns bigint language plpgsql as $$
declare
  visible bigint;
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', sub::text, true);
  set local role authenticated;
  select count(*) into visible from public.factory_oauth_grants where id = '5ec00000-0000-4000-8000-000000000502';
  reset role;
  perform set_config('request.jwt.claim.role', 'service_role', true);
  return visible;
end;
$$;
select is(pg_temp.visible_sec_grants(pg_temp.sec_id(3)), 1::bigint,
  'factory_oauth_grants_read shows the grant to its consenting member');
select is(pg_temp.visible_sec_grants(pg_temp.sec_id(1)), 1::bigint,
  'factory_oauth_grants_read shows the grant to a workspace owner');
select is(pg_temp.visible_sec_grants(pg_temp.sec_id(4)), 0::bigint,
  'factory_oauth_grants_read hides the grant from a non-consenting ordinary member');
select is(pg_temp.visible_sec_grants(pg_temp.sec_id(2)), 0::bigint,
  'factory_oauth_grants_read hides the grant from another workspace''s owner');

-- ===========================================================================
-- Part 4: repository references must stay in the row's workspace.
-- ===========================================================================
select is((select count(*) from public.repository_onboarding_status r
  join public.github_repositories g on g.id = r.github_repository_id where g.workspace_id <> r.workspace_id),
  0::bigint, 'no existing onboarding row references another workspace''s repository');
select is((select count(*) from public.sandbox_capability_checks r
  join public.github_repositories g on g.id = r.github_repository_id where g.workspace_id <> r.workspace_id),
  0::bigint, 'no existing capability check references another workspace''s repository');

-- service_role
set local role service_role;
set local request.jwt.claim.role = 'service_role';
select lives_ok($q$insert into public.repository_onboarding_status(workspace_id, github_repository_id)
  values ('5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000401')$q$,
  'service_role can write a same-workspace onboarding row');
select throws_ok($q$insert into public.repository_onboarding_status(workspace_id, github_repository_id)
  values ('5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000411')$q$,
  '23514', null, 'service_role cannot write an onboarding row for another workspace''s repository');
select throws_ok($q$update public.repository_onboarding_status
  set github_repository_id = '5ec00000-0000-4000-8000-000000000411'
  where workspace_id = '5ec00000-0000-4000-8000-000000000101'
    and github_repository_id = '5ec00000-0000-4000-8000-000000000401'$q$,
  '23514', null, 'service_role cannot repoint an onboarding row to another workspace''s repository');
select lives_ok($q$update public.repository_onboarding_status set status = 'ready'
  where workspace_id = '5ec00000-0000-4000-8000-000000000101'
    and github_repository_id = '5ec00000-0000-4000-8000-000000000401'$q$,
  'service_role can still update an onboarding row''s status');
select lives_ok($q$insert into public.repository_onboarding_status(workspace_id, github_repository_id, status)
  values ('5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000401', 'error')
  on conflict (workspace_id, github_repository_id) do update set status = excluded.status$q$,
  'service_role same-workspace upsert (the application write shape) still works');

select lives_ok($q$insert into public.sandbox_capability_checks(workspace_id, github_repository_id)
  values ('5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000401')$q$,
  'service_role can write a same-workspace capability check');
select lives_ok($q$insert into public.sandbox_capability_checks(workspace_id, github_repository_id)
  values ('5ec00000-0000-4000-8000-000000000101', null)$q$,
  'service_role can write a capability check without a repository');
select throws_ok($q$insert into public.sandbox_capability_checks(workspace_id, github_repository_id)
  values ('5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000411')$q$,
  '23514', null, 'service_role cannot write a capability check for another workspace''s repository');
select throws_ok($q$update public.sandbox_capability_checks
  set github_repository_id = '5ec00000-0000-4000-8000-000000000411'
  where workspace_id = '5ec00000-0000-4000-8000-000000000101'
    and github_repository_id = '5ec00000-0000-4000-8000-000000000401'$q$,
  '23514', null, 'service_role cannot repoint a capability check to another workspace''s repository');
select lives_ok($q$select public.start_sandbox_capability_check(
  '5ec00000-0000-4000-8000-000000000101', '5ec00000-0000-4000-8000-000000000402')$q$,
  'the service-role capability check RPC still inserts a same-workspace check');
select lives_ok($q$insert into public.sandbox_capability_checks(workspace_id, github_repository_id, status)
  values ('5ec00000-0000-4000-8000-000000000102', '5ec00000-0000-4000-8000-000000000412', 'success')$q$,
  'service_role can write a capability check in workspace B');
reset role;
set local request.jwt.claim.role = 'service_role';
delete from public.github_repositories where id = pg_temp.sec_id(412);
select is((select count(*) from public.sandbox_capability_checks
  where workspace_id = pg_temp.sec_id(102) and github_repository_id is null and status = 'success'), 1::bigint,
  'deleting a repository still nulls its capability checks through the trigger');

-- authenticated manager
create function pg_temp.as_user(sub uuid, statement text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', sub::text, true);
  set local role authenticated;
  begin
    execute statement;
  exception when others then
    reset role;
    perform set_config('request.jwt.claim.role', 'service_role', true);
    raise;
  end;
  reset role;
  perform set_config('request.jwt.claim.role', 'service_role', true);
end;
$$;
select lives_ok($q$select pg_temp.as_user('5ec00000-0000-4000-8000-000000000001',
  'insert into public.repository_onboarding_status(workspace_id, github_repository_id)
   values (''5ec00000-0000-4000-8000-000000000101'', ''5ec00000-0000-4000-8000-000000000403'')')$q$,
  'an authenticated manager can write a same-workspace onboarding row');
select throws_ok($q$select pg_temp.as_user('5ec00000-0000-4000-8000-000000000001',
  'insert into public.repository_onboarding_status(workspace_id, github_repository_id)
   values (''5ec00000-0000-4000-8000-000000000101'', ''5ec00000-0000-4000-8000-000000000411'')')$q$,
  '23503', null, 'a manager cannot reference a repository they cannot see in another workspace');
select throws_ok($q$select pg_temp.as_user('5ec00000-0000-4000-8000-000000000006',
  'insert into public.repository_onboarding_status(workspace_id, github_repository_id)
   values (''5ec00000-0000-4000-8000-000000000101'', ''5ec00000-0000-4000-8000-000000000411'')')$q$,
  '23514', null, 'a manager of both workspaces still cannot cross-reference a repository');
select throws_ok($q$select pg_temp.as_user('5ec00000-0000-4000-8000-000000000006',
  'update public.repository_onboarding_status
   set github_repository_id = ''5ec00000-0000-4000-8000-000000000411''
   where workspace_id = ''5ec00000-0000-4000-8000-000000000101''
     and github_repository_id = ''5ec00000-0000-4000-8000-000000000403''')$q$,
  '23514', null, 'a manager cannot repoint an onboarding row to another workspace''s repository');
select lives_ok($q$select pg_temp.as_user('5ec00000-0000-4000-8000-000000000001',
  'update public.repository_onboarding_status set status = ''ready''
   where workspace_id = ''5ec00000-0000-4000-8000-000000000101''
     and github_repository_id = ''5ec00000-0000-4000-8000-000000000403''')$q$,
  'a manager can still update an onboarding row''s status');
select throws_ok($q$select pg_temp.as_user('5ec00000-0000-4000-8000-000000000006',
  'insert into public.sandbox_capability_checks(workspace_id, github_repository_id)
   values (''5ec00000-0000-4000-8000-000000000101'', ''5ec00000-0000-4000-8000-000000000401'')')$q$,
  '42501', null, 'authenticated users still cannot write capability checks directly');
select is((select count(*) from public.repository_onboarding_status r
  join public.github_repositories g on g.id = r.github_repository_id where g.workspace_id <> r.workspace_id),
  0::bigint, 'no cross-workspace onboarding row was written');
select is((select count(*) from public.sandbox_capability_checks r
  join public.github_repositories g on g.id = r.github_repository_id where g.workspace_id <> r.workspace_id),
  0::bigint, 'no cross-workspace capability check was written');

select * from finish();
rollback;
