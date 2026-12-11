begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Per-factory run retention: storage, grants, RLS, the guarded save, and the
-- sweep resolving every run's limits through its own session's factory.

create function pg_temp.frr(slot integer) returns uuid language sql immutable as $$
  select ('58900000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid;
$$;

set local request.jwt.claim.role = 'service_role';

-- Users: 1 owner, 2 plain member with a grant on factory A, 3 manager of factory
-- B who is only a workspace member, 4 owner of an unrelated workspace.
insert into auth.users(id, email) values
  (pg_temp.frr(1), 'frr-owner@example.test'),
  (pg_temp.frr(2), 'frr-member@example.test'),
  (pg_temp.frr(3), 'frr-factory-manager@example.test'),
  (pg_temp.frr(4), 'frr-foreign@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.frr(10), 'frr-fixture', 'Factory retention fixture'),
  (pg_temp.frr(11), 'frr-foreign', 'Foreign workspace');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.frr(21), pg_temp.frr(10), pg_temp.frr(1), 'human', 'owner'),
  (pg_temp.frr(22), pg_temp.frr(10), pg_temp.frr(2), 'human', 'member'),
  (pg_temp.frr(23), pg_temp.frr(10), pg_temp.frr(3), 'human', 'member'),
  (pg_temp.frr(24), pg_temp.frr(11), pg_temp.frr(4), 'human', 'owner');

-- Factory A is the workspace default. B and C are additional factories; C never
-- gets a retention row.
create temp table frr_factories(label text primary key, id uuid not null);
insert into frr_factories
select 'A', id from public.factories where workspace_id = pg_temp.frr(10) and is_default;
insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.frr(31), pg_temp.frr(10), 'Customer feedback', 'frr-feedback', false),
  (pg_temp.frr(32), pg_temp.frr(10), 'No policy', 'frr-no-policy', false),
  (pg_temp.frr(33), pg_temp.frr(10), 'Archived', 'frr-archived', false);
insert into frr_factories values ('B', pg_temp.frr(31)), ('C', pg_temp.frr(32)), ('D', pg_temp.frr(33));
insert into frr_factories
select 'F', id from public.factories where workspace_id = pg_temp.frr(11) and is_default;
grant select on frr_factories to authenticated, service_role;
create function pg_temp.factory(p_label text) returns uuid language sql stable as $$
  select id from frr_factories where label = p_label;
$$;

-- The default factory grant for member 2 is automatic; drop factory B access for
-- them and make user 3 the manager of factory B.
update public.factory_members set revoked_at = clock_timestamp(), revoked_by_member_id = pg_temp.frr(21)
where workspace_id = pg_temp.frr(10) and member_id = pg_temp.frr(23) and revoked_at is null;
insert into public.factory_members(workspace_id, factory_id, member_id, role, granted_by_member_id) values
  (pg_temp.frr(10), pg_temp.factory('B'), pg_temp.frr(23), 'manager', pg_temp.frr(21));

-- One pipeline, session, job and terminal run per factory A, B and C, finished
-- four days ago, with an ordered transcript and optional plus required evidence.
create temp table frr_scope(label text primary key, slot integer not null);
insert into frr_scope values ('A', 1), ('B', 2), ('C', 3);
insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.frr(100 + slot), pg_temp.frr(10), pg_temp.factory(label), 'Pipeline ' || label from frr_scope;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
select pg_temp.frr(110 + slot), pg_temp.frr(100 + slot), pg_temp.frr(10), 1, 'plan', 'Plan' from frr_scope;
-- Sessions wait on a human (rejected, no active job), so they are not stranded.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status)
select pg_temp.frr(120 + slot), pg_temp.frr(10), pg_temp.factory(label), slot, 'Session ' || label, 'Plan',
  pg_temp.frr(100 + slot), pg_temp.frr(110 + slot), 'rejected' from frr_scope;
insert into public.agent_jobs(id, workspace_id, session_id, trigger_type, status, attempt_count)
select pg_temp.frr(130 + slot), pg_temp.frr(10), pg_temp.frr(120 + slot), 'assignment', 'success', 1 from frr_scope;
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, run_type, model_provider, model_name,
  status, attempt_count, created_at, updated_at, finished_at)
select pg_temp.frr(140 + slot), pg_temp.frr(10), pg_temp.frr(120 + slot), pg_temp.frr(130 + slot), 'project',
  'codex', 'test', 'success', 1, now() - interval '5 days', now(), now() - interval '4 days'
from frr_scope;
insert into public.agent_run_events(agent_run_id, workspace_id, attempt_count, sequence, kind, payload)
select pg_temp.frr(140 + slot), pg_temp.frr(10), 1, 1, 'text', '{"text":"Ordered transcript body"}'::jsonb
from frr_scope;
insert into public.session_validation_evidence(
  run_id, workspace_id, session_id, job_id, attempt_count, repository_id,
  repository_full_name, commit_sha, validation_tree_sha, records, assets, created_at
)
select pg_temp.frr(140 + slot), pg_temp.frr(10), pg_temp.frr(120 + slot), pg_temp.frr(130 + slot), 1,
  pg_temp.frr(9), 'fixture/repository', repeat('a', 40), repeat('b', 40), '[]', '[]', now() - interval '3 days'
from frr_scope;
insert into public.session_validation_assets(
  id, run_id, workspace_id, session_id, evidence_key, kind, required, storage_path, sha256, content_type, size_bytes
)
select pg_temp.frr(150 + slot * 2 + (case when required then 1 else 0 end)), pg_temp.frr(140 + slot), pg_temp.frr(10),
  pg_temp.frr(120 + slot), case when required then 'required-report' else 'optional-report' end, 'report', required,
  pg_temp.frr(10)::text || '/' || pg_temp.frr(140 + slot)::text || '/' ||
    pg_temp.frr(150 + slot * 2 + (case when required then 1 else 0 end))::text, repeat('c', 64), 'text/plain', 13
from frr_scope cross join (values (true), (false)) fixture(required);

-- An old, superseded context revision per factory A, B and C.
insert into public.factory_context_sources(id, workspace_id, factory_id, repository_id, github_installation_id,
  upstream_repository_id, grant_id, grant_version, file_path)
select pg_temp.frr(160 + slot), pg_temp.frr(10), pg_temp.factory(label), pg_temp.frr(8), pg_temp.frr(7),
  58900 + slot, pg_temp.frr(6), 1, 'notes.md'
from frr_scope;
insert into public.factory_context_source_revisions(id, workspace_id, factory_id, source_id, upstream_revision,
  upstream_updated_at, media_type, content, content_bytes, content_sha256, created_at)
select pg_temp.frr(170 + slot), pg_temp.frr(10), pg_temp.factory(label), pg_temp.frr(160 + slot), repeat('d', 40),
  clock_timestamp() - interval '30 days', 'text/markdown', 'Old context ' || label,
  octet_length('Old context ' || label), encode(sha256(convert_to('Old context ' || label, 'UTF8')), 'hex'),
  clock_timestamp() - interval '30 days'
from frr_scope;

-- ---------------------------------------------------------------- storage

select has_table('public', 'factory_run_retention', 'per-factory retention table exists');
select col_is_pk('public', 'factory_run_retention', array['workspace_id', 'factory_id'],
  'one retention row per factory');
select fk_ok('public', 'factory_run_retention', array['workspace_id', 'factory_id'],
  'public', 'factories', array['workspace_id', 'id'], 'retention rows belong to a factory in the same workspace');
select throws_ok($$insert into public.factory_run_retention(workspace_id, factory_id, transcript_days)
  values (pg_temp.frr(10), pg_temp.factory('F'), 1)$$, '23503', null,
  'a retention row cannot pair a workspace with another workspace''s factory');
select throws_ok($$insert into public.factory_run_retention(workspace_id, factory_id, transcript_days)
  values (pg_temp.frr(10), pg_temp.factory('C'), 0)$$, '23514', null, 'limits stay within 1..3650 days');
select is((select count(*) from public.factory_run_retention where workspace_id = pg_temp.frr(10)), 0::bigint,
  'new factories start without a row, which keeps everything indefinitely');
select ok(exists(select 1 from pg_trigger where tgname = 'revoke_exports_on_stricter_retention'
  and tgrelid = 'public.factory_run_retention'::regclass), 'stricter factory limits revoke exports');

set local role service_role;
select is((select transcripts_expired + evidence_expired from public.mark_expired_workspace_run_content()), 0,
  'with no factory policy nothing expires');
select ok(not has_table_privilege(current_user, 'public.factory_run_retention', 'DELETE'),
  'workers cannot delete a factory policy');

-- ---------------------------------------------------------------- save

select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(2),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 1, 1, 1)$$,
  '42501', 'Workspace administrator access is required.', 'a plain member cannot change retention');
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('B'), pg_temp.frr(3),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 1, 1, 1)$$,
  '42501', 'Workspace administrator access is required.',
  'a factory manager who is not a workspace owner or admin cannot change retention');
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(4),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 1, 1, 1)$$,
  '42501', 'Workspace administrator access is required.', 'another workspace owner cannot change retention');
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('F'), pg_temp.frr(1),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 1, 1, 1)$$,
  'P0002', 'Factory is unavailable.', 'a factory from another workspace is not addressable');
reset role;
update public.factories set status = 'archived', archived_at = clock_timestamp() where id = pg_temp.factory('D');
set local role service_role;
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('D'), pg_temp.frr(1),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 1, 1, 1)$$,
  'P0002', 'Factory is unavailable.', 'archived factories must be restored before their limits change');
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(1),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', false, 1, 1, 1)$$,
  'PT422', 'Shorter retention limits require confirmation.', 'the first finite limit requires confirmation');
select is((public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(1),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 2, 2, 2)).transcript_days, 2,
  'a workspace owner sets factory A''s limits');
select is((public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('B'), pg_temp.frr(1),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 30, 30, 60)).context_days, 60,
  'factory B gets its own, longer limits');
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('B'), pg_temp.frr(1),
  '{"transcriptDays":2,"evidenceDays":2,"contextDays":2}', true, 1, 1, 1)$$,
  'PT409', 'Retention limits changed.', 'factory A''s limits are not accepted as factory B''s expected limits');
select is((public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(1),
  '{"transcriptDays":2,"evidenceDays":2,"contextDays":2}', false, 3, 2, 2)).transcript_days, 3,
  'an extension does not require confirmation');
select throws_ok($$select public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(1),
  '{"transcriptDays":2,"evidenceDays":2,"contextDays":2}', true, 1, 1, 1)$$,
  'PT409', 'Retention limits changed.', 'a stale confirmation cannot shorten newer limits');
select is((public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('A'), pg_temp.frr(1),
  '{"transcriptDays":3,"evidenceDays":2,"contextDays":2}', true, 1, 1, 1)).evidence_days, 1,
  'a confirmed shortening against the saved limits succeeds');
select results_eq($$select f.label || '=' || coalesce(p.transcript_days::text, '-') || '/' ||
    coalesce(p.evidence_days::text, '-') || '/' || coalesce(p.context_days::text, '-')
  from public.factory_run_retention p join frr_factories f on f.id = p.factory_id
  where p.workspace_id = pg_temp.frr(10) order by f.label$$,
  $$values ('A=1/1/1'), ('B=30/30/60')$$, 'each factory keeps its own saved limits');
select is((select count(*) from public.workspace_run_retention where workspace_id = pg_temp.frr(10)), 0::bigint,
  'factory saves never write the retired workspace table');
select throws_ok($$select public.save_workspace_run_retention(pg_temp.frr(10), pg_temp.frr(1),
  '{"transcriptDays":null,"evidenceDays":null,"contextDays":null}', true, 1, 1, 1)$$,
  'PT409', 'Run retention is saved per factory.', 'the retired workspace save asks the editor to reload');
select is((select count(*) from public.agent_run_transcript_expirations where workspace_id = pg_temp.frr(10)),
  0::bigint, 'saving limits does not sweep');

-- ---------------------------------------------------------------- sweep

create temp table frr_sweep as select * from public.mark_expired_workspace_run_content(10, 100);
select is((select transcripts_expired from frr_sweep), 1, 'only factory A''s transcript passes its own cutoff');
select is((select evidence_expired from frr_sweep), 1, 'only factory A''s optional evidence passes its own cutoff');
select results_eq($$select f.label from public.agent_run_transcript_expirations x
  join public.agent_runs r on r.id = x.run_id join public.sessions s on s.id = r.session_id
  join frr_factories f on f.id = s.factory_id order by f.label$$,
  $$values ('A')$$,
  'a factory B run is evaluated against B''s 30-day limit, not A''s 1-day limit');
select results_eq($$select f.label || ':' || a.evidence_key from public.session_validation_asset_withholdings w
  join public.session_validation_assets a on a.id = w.asset_id join public.sessions s on s.id = a.session_id
  join frr_factories f on f.id = s.factory_id order by 1$$,
  $$values ('A:optional-report')$$,
  'required evidence of an unarchived session stays, and other factories'' evidence is untouched');
select results_eq($$select f.label || '=' || (r.content is null)::text from public.factory_context_source_revisions r
  join frr_factories f on f.id = r.factory_id where r.workspace_id = pg_temp.frr(10) order by f.label$$,
  $$values ('A=true'), ('B=false'), ('C=false')$$,
  'historical context is purged only in the factory whose limit it passed');
select ok((select bool_and(last_swept_at is not null) from public.factory_run_retention
  where workspace_id = pg_temp.frr(10)), 'each swept factory records its own sweep time');
select is((select transcripts_expired + evidence_expired from public.mark_expired_workspace_run_content(10, 100)), 0,
  'repeating the sweep expires nothing new');

-- Fail closed: factory C has no policy row, so its sessions resolve no limits
-- and keep everything even though their content is older than every limit.
select is((select count(*) from public.agent_run_events where agent_run_id = pg_temp.frr(143)), 1::bigint,
  'a session whose factory has no policy keeps its transcript');
select ok(not exists(select 1 from public.session_validation_asset_withholdings
  where asset_id in (pg_temp.frr(156), pg_temp.frr(157))), 'a session whose factory has no policy keeps its evidence');

-- Shortening factory B alone now expires B's content and still leaves C alone.
select is((public.save_factory_run_retention(pg_temp.frr(10), pg_temp.factory('B'), pg_temp.frr(1),
  '{"transcriptDays":30,"evidenceDays":30,"contextDays":60}', true, 1, 30, 60)).transcript_days, 1,
  'factory B''s transcript limit shortens independently');
select is((select transcripts_expired from public.mark_expired_workspace_run_content(10, 100)), 1,
  'factory B''s transcript now expires under B''s own limit');
select is((select count(*) from public.session_validation_asset_withholdings w
  join public.session_validation_assets a on a.id = w.asset_id where a.session_id = pg_temp.frr(122)), 0::bigint,
  'factory B''s evidence still follows B''s 30-day evidence limit');
select is((select count(*) from public.agent_run_transcript_expirations where run_id = pg_temp.frr(143)), 0::bigint,
  'factory C still has no transcript expiry');

-- Visual proofs follow the same factory resolution.
reset role;
insert into public.session_visual_proof_assets(
  id, run_id, workspace_id, session_id, evidence_key, label, required, storage_path, sha256,
  content_type, size_bytes, width_px, height_px
)
select pg_temp.frr(180 + slot), pg_temp.frr(140 + slot), pg_temp.frr(10), pg_temp.frr(120 + slot),
  'tests/mobile', 'mobile', false,
  pg_temp.frr(10)::text || '/' || pg_temp.frr(140 + slot)::text || '/visual-proofs/' || pg_temp.frr(180 + slot)::text || '.png',
  repeat('e', 64), 'image/png', 120, 1280, 900
from frr_scope;
set local role service_role;
select is(public.mark_expired_visual_proofs(10, 100), 1, 'one optional visual proof expires');
select results_eq($$select f.label from public.session_visual_proof_withholdings w
  join public.session_visual_proof_assets a on a.id = w.asset_id join public.sessions s on s.id = a.session_id
  join frr_factories f on f.id = s.factory_id$$, $$values ('A')$$,
  'only factory A''s proof is past its factory''s evidence limit');

-- ---------------------------------------------------------------- RLS

reset role;
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '58900000-0000-4000-8000-000000000001';
select is((select count(*) from public.factory_run_retention where workspace_id = pg_temp.frr(10)), 2::bigint,
  'a workspace owner reads every factory''s limits');
select throws_ok($$update public.factory_run_retention set transcript_days = 3650$$, '42501', null,
  'browser roles cannot write limits directly');
select throws_ok($$insert into public.factory_run_retention(workspace_id, factory_id) values
  (pg_temp.frr(10), pg_temp.factory('C'))$$, '42501', null, 'browser roles cannot insert limits directly');
select ok(not has_function_privilege(current_user,
  'public.save_factory_run_retention(uuid,uuid,uuid,jsonb,boolean,integer,integer,integer)', 'EXECUTE'),
  'manager writes pass through the privileged route');

set local request.jwt.claim.sub = '58900000-0000-4000-8000-000000000002';
select results_eq($$select factory_id from public.factory_run_retention$$,
  $$select pg_temp.factory('A')$$, 'a member reads only the limits of factories they can access');

set local request.jwt.claim.sub = '58900000-0000-4000-8000-000000000003';
select results_eq($$select factory_id from public.factory_run_retention$$,
  $$select pg_temp.factory('B')$$, 'a factory manager reads their factory''s limits');

set local request.jwt.claim.sub = '58900000-0000-4000-8000-000000000004';
select is((select count(*) from public.factory_run_retention), 0::bigint,
  'another workspace cannot read these limits');

select * from finish();
rollback;
