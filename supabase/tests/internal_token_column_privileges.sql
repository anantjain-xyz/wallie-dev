begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Workspace members may read PR, setup, and refresh state, but never the
-- worker-only fencing tokens minted and checked inside service-role RPCs.
-- internal_token_column_privileges_followups.sql reads rows of the PR epoch
-- and asset withholding tables listed here.

create function pg_temp.tok_id(slot integer) returns uuid language sql immutable as $$
  select ('7c4e0000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

create function pg_temp.tok_affected(statement text) returns bigint language plpgsql as $$
declare affected bigint;
begin
  execute statement;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- Users: 1 owns A, 2 is an ordinary member of A, 3 owns B.
insert into auth.users(id, email) values
  (pg_temp.tok_id(1), 'tok-owner-a@example.test'),
  (pg_temp.tok_id(2), 'tok-member-a@example.test'),
  (pg_temp.tok_id(3), 'tok-owner-b@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.tok_id(101), 'tok-hide-a', 'Token hide A'),
  (pg_temp.tok_id(102), 'tok-hide-b', 'Token hide B');
insert into public.workspace_members(workspace_id, user_id, kind, role) values
  (pg_temp.tok_id(101), pg_temp.tok_id(1), 'human', 'owner'),
  (pg_temp.tok_id(101), pg_temp.tok_id(2), 'human', 'member'),
  (pg_temp.tok_id(102), pg_temp.tok_id(3), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id,
  target_type, target_name, permissions) values
  (pg_temp.tok_id(301), pg_temp.tok_id(101), 74100301, 'https://github.test/installations/74100301', 7410,
    'Organization', 'tok-a', '{}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name,
  private, html_url) values
  (pg_temp.tok_id(401), pg_temp.tok_id(101), pg_temp.tok_id(301), 74100401, 'a1', 'tok/a1', true,
    'https://github.test/tok/a1');
insert into public.pipelines(id, workspace_id, name) values
  (pg_temp.tok_id(501), pg_temp.tok_id(101), 'Token pipeline');
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, anyone_can_approve) values
  (pg_temp.tok_id(601), pg_temp.tok_id(501), pg_temp.tok_id(101), 1, 'build', 'Build', true);
insert into public.sessions(id, workspace_id, number, title, pipeline_id, current_stage_id, phase_status,
  github_repository_id) values
  (pg_temp.tok_id(701), pg_temp.tok_id(101), 1, 'Token session', pg_temp.tok_id(501), pg_temp.tok_id(601),
    'in_progress', pg_temp.tok_id(401));
-- A session in review names its artifact (zz_enforce_session_review_artifact_*).
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json) values
  (pg_temp.tok_id(702), pg_temp.tok_id(101), pg_temp.tok_id(701), pg_temp.tok_id(601), 'build', 1,
    to_jsonb('Token review'::text));
set local session_replication_role = replica;
update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.tok_id(702)
where id = pg_temp.tok_id(701);
set local session_replication_role = origin;

insert into public.session_pull_requests(id, session_id, workspace_id, github_repository_id, branch_name,
  pull_request_number, pull_request_url, pull_request_state, is_draft, github_updated_at,
  github_observation_token) values
  (pg_temp.tok_id(801), pg_temp.tok_id(701), pg_temp.tok_id(101), pg_temp.tok_id(401), 'wallie/tok',
    17, 'https://github.test/tok/a1/pull/17', 'open', false, '2026-12-01 00:00:00Z', pg_temp.tok_id(901));
insert into public.repository_onboarding_status(id, workspace_id, github_repository_id, status,
  setup_branch_name, setup_pr_number, setup_pr_state, setup_pr_updated_at, setup_pr_observation_token) values
  (pg_temp.tok_id(802), pg_temp.tok_id(101), pg_temp.tok_id(401), 'pr_open', 'wallie/setup', 18, 'open',
    '2026-12-01 00:00:00Z', pg_temp.tok_id(902));
insert into public.session_pr_refresh_queue(session_id, workspace_id, status, claim_token, claim_generation,
  lease_expires_at) values
  (pg_temp.tok_id(701), pg_temp.tok_id(101), 'claimed', pg_temp.tok_id(903), 1,
    clock_timestamp() + interval '2 minutes');

create temp table token_cases (
  tbl text primary key, token text not null, visible text[] not null,
  authenticated_writes text[] not null, service_writes text[] not null,
  service_column_updates text[] not null default '{}'); -- beyond a table-wide UPDATE
insert into token_cases values
  ('session_pull_requests', 'github_observation_token', array[
    'branch_name', 'created_at', 'github_repository_id', 'github_updated_at', 'id', 'is_draft',
    'pull_request_number', 'pull_request_state', 'pull_request_url', 'session_id', 'updated_at',
    'workspace_id'],
    array[]::text[], array['INSERT', 'UPDATE', 'DELETE'], default),
  ('repository_onboarding_status', 'setup_pr_observation_token', array[
    'conflict_report', 'created_at', 'github_repository_id', 'id', 'installed_skill_hash',
    'installed_skill_version', 'last_error', 'setup_branch_name', 'setup_pr_number', 'setup_pr_state',
    'setup_pr_updated_at', 'setup_pr_url', 'status', 'updated_at', 'workspace_id'],
    array['INSERT', 'UPDATE', 'DELETE'], array['INSERT', 'UPDATE', 'DELETE'], default),
  ('session_pr_refresh_queue', 'claim_token', array[
    'attempt_count', 'claim_generation', 'context', 'last_error_code', 'last_observation_id',
    'lease_expires_at', 'next_attempt_at', 'requested_generation', 'session_id', 'status',
    'updated_at', 'workspace_id'],
    array[]::text[], array[]::text[], default),
  ('session_pr_epochs', 'observation_id', array[
    'acknowledged_fence_sha', 'acknowledged_head_sha', 'base_branch', 'branch_name', 'create_attempted',
    'created_at', 'epoch_number', 'fence_branch', 'github_repository_id', 'id', 'is_draft', 'pr_head_sha',
    'pr_number', 'pr_state', 'pr_updated_at', 'pr_url', 'repository_full_name', 'repository_id',
    'session_id', 'workspace_id'],
    array[]::text[], array[]::text[], default),
  ('session_validation_asset_withholdings', 'cleanup_claim_id', array[
    'asset_id', 'cleanup_available_at', 'purged_at', 'recorded_at', 'state', 'workspace_id'],
    array[]::text[], array['INSERT'], array['cleanup_available_at', 'cleanup_claim_id', 'purged_at']);
grant select on token_cases to service_role, authenticated, anon;

-- Catalog: grants -----------------------------------------------------------

select ok(not has_table_privilege('authenticated', 'public.' || tbl, 'SELECT'),
  tbl || ': authenticated has no table-wide SELECT')
from token_cases order by tbl;

select is(
  (select array_agg(a.attname::text order by a.attname)
   from pg_attribute a
   where a.attrelid = ('public.' || tbl)::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')),
  visible,
  tbl || ': authenticated can SELECT exactly the non-token columns')
from token_cases order by tbl;

select ok(not has_column_privilege('authenticated', 'public.' || tbl, token, 'SELECT'),
  tbl || ': authenticated cannot SELECT ' || token)
from token_cases order by tbl;

select is(
  array(select p from unnest(array['INSERT', 'UPDATE', 'DELETE']) p
        where has_table_privilege('authenticated', 'public.' || tbl, p)),
  authenticated_writes,
  tbl || ': authenticated keeps exactly its existing table write privileges')
from token_cases order by tbl;

select ok(
  not has_table_privilege('authenticated', 'public.' || tbl, 'TRUNCATE, REFERENCES, TRIGGER')
  and not exists (
    select 1 from pg_attribute a, aclexplode(a.attacl) acl
    where a.attrelid = ('public.' || tbl)::regclass and acl.grantee = 'authenticated'::regrole
      and acl.privilege_type <> 'SELECT'),
  tbl || ': authenticated gains no other table or column privilege')
from token_cases order by tbl;

select ok(
  not has_table_privilege('anon', 'public.' || tbl, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('anon', 'public.' || tbl, 'SELECT, INSERT, UPDATE, REFERENCES'),
  tbl || ': anon has no privilege')
from token_cases order by tbl;

select ok(
  not exists (
    select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    where c.oid = ('public.' || tbl)::regclass and acl.grantee = 0)
  and not exists (
    select 1 from pg_attribute a, aclexplode(a.attacl) acl
    where a.attrelid = ('public.' || tbl)::regclass and acl.grantee = 0),
  tbl || ': PUBLIC has no table or column privilege')
from token_cases order by tbl;

select ok(
  has_table_privilege('service_role', 'public.' || tbl, 'SELECT')
  and has_column_privilege('service_role', 'public.' || tbl, token, 'SELECT'),
  tbl || ': service_role keeps table-wide SELECT including ' || token)
from token_cases order by tbl;

select is(
  array(select p from unnest(array['INSERT', 'UPDATE', 'DELETE']) p
        where has_table_privilege('service_role', 'public.' || tbl, p)),
  service_writes,
  tbl || ': service_role keeps exactly its existing table write privileges')
from token_cases order by tbl;

select is(
  array(select a.attname::text from pg_attribute a
        where a.attrelid = ('public.' || tbl)::regclass and a.attnum > 0 and not a.attisdropped
          and not has_table_privilege('service_role', a.attrelid, 'UPDATE')
          and has_column_privilege('service_role', a.attrelid, a.attnum, 'UPDATE')
        order by a.attname),
  service_column_updates,
  tbl || ': service_role keeps exactly its existing column UPDATE privileges')
from token_cases order by tbl;

select is(
  (select array_agg(tablename::text order by tablename) from pg_publication_tables
   where pubname = 'supabase_realtime' and schemaname = 'public'
     and tablename in (select tbl from token_cases)),
  array['session_pr_refresh_queue', 'session_pull_requests'],
  'only these two tables are published; Realtime drops columns the subscriber cannot select');

-- service_role reads every column ------------------------------------------

set local role service_role;
select results_eq(
  $$select github_observation_token from public.session_pull_requests where id = pg_temp.tok_id(801)$$,
  $$values (pg_temp.tok_id(901))$$,
  'service_role reads github_observation_token');
select results_eq(
  $$select setup_pr_observation_token from public.repository_onboarding_status where id = pg_temp.tok_id(802)$$,
  $$values (pg_temp.tok_id(902))$$,
  'service_role reads setup_pr_observation_token');
select results_eq(
  $$select claim_token from public.session_pr_refresh_queue where session_id = pg_temp.tok_id(701)$$,
  $$values (pg_temp.tok_id(903))$$,
  'service_role reads claim_token');
select lives_ok(format('select * from public.%I', tbl), tbl || ': service_role select * still works')
from token_cases order by tbl;
reset role;

-- Ordinary member of A ------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '7c4e0000-0000-4000-8000-000000000002';

select lives_ok(
  format('select %s from public.%I', (select string_agg(quote_ident(c), ', ') from unnest(visible) c), tbl),
  tbl || ': member can read every non-token column')
from token_cases order by tbl;

select results_eq(
  $$select id, pull_request_number, pull_request_url from public.session_pull_requests$$,
  $$values (pg_temp.tok_id(801), 17, 'https://github.test/tok/a1/pull/17'::text)$$,
  'member still sees the session pull request through RLS');
select results_eq(
  $$select id, status, setup_pr_number from public.repository_onboarding_status$$,
  $$values (pg_temp.tok_id(802), 'pr_open'::text, 18)$$,
  'member still sees setup PR state through the membership policy');
select results_eq(
  $$select session_id, status, claim_generation from public.session_pr_refresh_queue$$,
  $$values (pg_temp.tok_id(701), 'claimed'::text, 1::bigint)$$,
  'member still sees refresh queue state through RLS');

select throws_ok(format('select %I from public.%I', token, tbl), '42501', null,
  tbl || ': selecting ' || token || ' is denied')
from token_cases order by tbl;
select throws_ok(format('select count(*) from public.%I where %I is not null', tbl, token), '42501', null,
  tbl || ': filtering on ' || token || ' is denied')
from token_cases order by tbl;
select throws_ok(format('select * from public.%I', tbl), '42501', null,
  tbl || ': select * is denied')
from token_cases order by tbl;
select throws_ok(format('select t from public.%I t', tbl), '42501', null,
  tbl || ': a whole-row reference is denied')
from token_cases order by tbl;

-- Security-invoker readers built on these tables still evaluate as a member.
select lives_ok($$select * from public.session_pr_verification_currentness$$,
  'security-invoker currentness view still evaluates for members');
select lives_ok($$select public.get_session_list_page('tok-hide-a')$$,
  'session list RPC still reads pull requests for members');
select lives_ok($$select public.get_filtered_pipeline_dashboard_page(pg_temp.tok_id(101), search_query => 'pr #17')$$,
  'pipeline dashboard RPC still reads pull requests for members');

-- An ordinary member cannot write setup state (manage policy is owner/admin only).
select is(
  pg_temp.tok_affected($$update public.repository_onboarding_status set last_error = 'member write'
     where id = pg_temp.tok_id(802)$$),
  0::bigint,
  'ordinary member still cannot update setup state');

reset role;

-- Owner of A: unchanged manager writes --------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = '7c4e0000-0000-4000-8000-000000000001';

select is(
  pg_temp.tok_affected($$update public.repository_onboarding_status set last_error = 'owner write'
     where id = pg_temp.tok_id(802) returning id, last_error$$),
  1::bigint,
  'owner keeps UPDATE on setup state with RETURNING of visible columns');
select throws_ok(
  $$update public.repository_onboarding_status set last_error = 'x' where id = pg_temp.tok_id(802)
    returning setup_pr_observation_token$$,
  '42501', null,
  'owner cannot read setup_pr_observation_token back through RETURNING');
select throws_ok($$update public.session_pull_requests set is_draft = true where id = pg_temp.tok_id(801)$$,
  '42501', null, 'members still cannot update session pull requests');
select throws_ok($$update public.session_pr_refresh_queue set status = 'current'$$,
  '42501', null, 'members still cannot update the refresh queue');

reset role;

-- Owner of B: cross-workspace isolation ------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = '7c4e0000-0000-4000-8000-000000000003';

select is((select count(*) from public.session_pull_requests where workspace_id = pg_temp.tok_id(101)),
  0::bigint, 'foreign owner cannot see workspace A pull requests');
select is((select count(*) from public.repository_onboarding_status where workspace_id = pg_temp.tok_id(101)),
  0::bigint, 'foreign owner cannot see workspace A setup state');
select is((select count(*) from public.session_pr_refresh_queue where workspace_id = pg_temp.tok_id(101)),
  0::bigint, 'foreign owner cannot see workspace A refresh state');

reset role;

-- Anonymous -----------------------------------------------------------------

set local role anon;
set local request.jwt.claim.role = 'anon';
set local request.jwt.claim.sub = '';

select throws_ok(format('select workspace_id from public.%I', tbl), '42501', null,
  tbl || ': anon cannot read any column')
from token_cases order by tbl;

reset role;

select * from finish();
rollback;
