begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Workspace members may read canonical PR epochs and validation-asset
-- withholdings, but never the worker-only tokens they carry:
--   session_pr_epochs.observation_id (proof for finish_session_pr_observation)
--   session_validation_asset_withholdings.cleanup_claim_id (purge claim)
-- internal_token_column_privileges.sql checks the grants of both tables.

create function pg_temp.tok2_id(slot integer) returns uuid language sql immutable as $$
  select ('5f320000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Fixture: a session in the seeded workspace (owner a1b2…0001, member
-- a1b2…0002) with one canonical PR epoch and one withheld validation asset.
create temp table tok2_fixture as select * from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
  'token-followups', 'Token followups fixture', 'codex', 'gpt-5.5', null, null,
  '12b2c3d4-0001-4000-8000-000000000001', null);
grant select on tok2_fixture to authenticated;

insert into public.session_git_roots(session_id, workspace_id, repository_id, repository_full_name, base_branch,
  initial_base_sha)
select session_id, 'b1b2c3d4-0001-4000-8000-000000000001', '12b2c3d4-0001-4000-8000-000000000001',
  'acme-corp/webapp', 'main', repeat('a', 40)
from tok2_fixture;
insert into public.session_pr_epochs(id, session_id, workspace_id, epoch_number, repository_id,
  repository_full_name, github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url,
  pr_state, is_draft, observation_id)
select pg_temp.tok2_id(801), session_id, 'b1b2c3d4-0001-4000-8000-000000000001', 1,
  '12b2c3d4-0001-4000-8000-000000000001', 'acme-corp/webapp', 100001, 'main',
  'wallie/sessions/' || session_id::text || '/' || pg_temp.tok2_id(801)::text,
  'refs/wallie/fences/' || pg_temp.tok2_id(801)::text, 27, 'https://github.test/acme-corp/webapp/pull/27',
  'open', false, pg_temp.tok2_id(901)
from tok2_fixture;

-- The run catalog matches receipts to the run's attempt.
update public.agent_runs set attempt_count = 1 where id = (select run_id from tok2_fixture);
insert into public.session_validation_evidence(run_id, workspace_id, session_id, job_id, attempt_count,
  repository_id, repository_full_name, commit_sha, validation_tree_sha, records, assets)
select run_id, 'b1b2c3d4-0001-4000-8000-000000000001', session_id, job_id, 1,
  '12b2c3d4-0001-4000-8000-000000000001', 'acme-corp/webapp', repeat('b', 40), repeat('c', 40),
  '[]'::jsonb, '[]'::jsonb
from tok2_fixture;
insert into public.session_validation_assets(id, run_id, workspace_id, session_id, evidence_key, kind,
  required, storage_path, sha256, content_type, size_bytes)
select pg_temp.tok2_id(802), run_id, 'b1b2c3d4-0001-4000-8000-000000000001', session_id,
  'tests/token-followups', 'report', false,
  'b1b2c3d4-0001-4000-8000-000000000001/' || run_id::text || '/' || pg_temp.tok2_id(802)::text,
  repeat('e', 64), 'text/plain', 20
from tok2_fixture;
insert into public.session_validation_asset_withholdings(asset_id, state, cleanup_claim_id) values
  (pg_temp.tok2_id(802), 'expired', pg_temp.tok2_id(902));

-- A foreign workspace owner.
insert into auth.users(id, email) values (pg_temp.tok2_id(3), 'tok2-foreign@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.tok2_id(102), 'tok2-foreign', 'Token followups B');
insert into public.workspace_members(workspace_id, user_id, kind, role) values
  (pg_temp.tok2_id(102), pg_temp.tok2_id(3), 'human', 'owner');

-- service_role reads every column ------------------------------------------

set local role service_role;
select results_eq(
  $$select observation_id from public.session_pr_epochs where id = pg_temp.tok2_id(801)$$,
  $$values (pg_temp.tok2_id(901))$$,
  'service_role reads observation_id');
select results_eq(
  $$select cleanup_claim_id from public.session_validation_asset_withholdings where asset_id = pg_temp.tok2_id(802)$$,
  $$values (pg_temp.tok2_id(902))$$,
  'service_role reads cleanup_claim_id');
reset role;

-- Ordinary member of the seeded workspace -----------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = 'a1b2c3d4-0002-4000-8000-000000000002';

-- The exact column list read by GET /api/sessions/[sessionId]/pull-request.
select results_eq(
  $$select id, epoch_number, repository_id, github_repository_id, repository_full_name, base_branch,
      branch_name, pr_number, pr_url, pr_state, is_draft
    from public.session_pr_epochs where session_id = (select session_id from tok2_fixture)$$,
  $$select pg_temp.tok2_id(801), 1, '12b2c3d4-0001-4000-8000-000000000001'::uuid, 100001::bigint,
      'acme-corp/webapp'::text, 'main'::text,
      'wallie/sessions/' || (select session_id from tok2_fixture)::text || '/' || pg_temp.tok2_id(801)::text,
      27, 'https://github.test/acme-corp/webapp/pull/27'::text, 'open'::text, false$$,
  'member still reads the pull-request route''s epoch columns through RLS');
-- The exact column read by readPrivateValidationAsset.
select results_eq(
  $$select state from public.session_validation_asset_withholdings where asset_id = pg_temp.tok2_id(802)$$,
  $$values ('expired'::text)$$,
  'member still reads withholding state through RLS');

-- Readers that run as the member and touch these tables still evaluate.
select lives_ok($$select * from public.session_pr_verification_currentness$$,
  'security-invoker currentness view (joins session_pr_epochs) still evaluates for members');
select results_eq(
  $$select availability, downloadable from public.list_run_artifacts(
      'b1b2c3d4-0001-4000-8000-000000000001', (select run_id from tok2_fixture),
      p_artifact_id => pg_temp.tok2_id(802))$$,
  $$values ('expired'::text, false)$$,
  'security-invoker list_run_artifacts still reads withholding state for members');
select lives_ok(
  $$select count(*) from storage.objects where bucket_id = 'session-validation-evidence'$$,
  'the validation storage read policy still evaluates its withholding check for members');

-- Members still cannot write either table.
select throws_ok($$update public.session_pr_epochs set is_draft = true where id = pg_temp.tok2_id(801)$$,
  '42501', null, 'members still cannot update canonical PR epochs');
select throws_ok(
  $$insert into public.session_validation_asset_withholdings(asset_id, state) values (pg_temp.tok2_id(803), 'redacted')$$,
  '42501', null, 'members still cannot insert withholdings');
reset role;

-- Foreign workspace owner: cross-workspace isolation ------------------------

set local role authenticated;
set local request.jwt.claim.sub = '5f320000-0000-4000-8000-000000000003';
select is((select count(*) from public.session_pr_epochs where id = pg_temp.tok2_id(801)),
  0::bigint, 'foreign owner cannot see the epoch');
select is((select count(*) from public.session_validation_asset_withholdings where asset_id = pg_temp.tok2_id(802)),
  0::bigint, 'foreign owner cannot see the withholding');
reset role;

select * from finish();
rollback;
