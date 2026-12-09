-- Four child tables carry their parent's workspace_id, kept equal to it by a
-- composite foreign key (20261220183100_workspace_scope_fk_child_tables):
--
--   session_browser_asset_withholdings     -> session_browser_verification_assets
--   session_validation_asset_withholdings  -> session_validation_assets
--   session_visual_proof_withholdings      -> session_visual_proof_assets
--   factory_benchmark_schedule_evaluations -> factory_evaluation_attempts
--
-- A BEFORE INSERT trigger fills workspace_id from the parent when a writer
-- omits it; a supplied value that differs from the parent's is rejected.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.scope_id(slot integer) returns uuid language sql immutable as $$
  select ('5c0e0000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

create temp table scoped_children(child text primary key, parent text not null, parent_key text not null,
  fkey text not null, old_fkey text not null);
insert into scoped_children values
  ('session_browser_asset_withholdings', 'session_browser_verification_assets', 'asset_id',
    'session_browser_asset_withholdings_asset_workspace_fkey', 'session_browser_asset_withholdings_asset_id_fkey'),
  ('session_validation_asset_withholdings', 'session_validation_assets', 'asset_id',
    'session_validation_asset_withholdings_asset_workspace_fkey', 'session_validation_asset_withholdings_asset_id_fkey'),
  ('session_visual_proof_withholdings', 'session_visual_proof_assets', 'asset_id',
    'session_visual_proof_withholdings_asset_workspace_fkey', 'session_visual_proof_withholdings_asset_id_fkey'),
  ('factory_benchmark_schedule_evaluations', 'factory_evaluation_attempts', 'attempt_id',
    'factory_benchmark_schedule_evaluations_attempt_workspace_fkey',
    'factory_benchmark_schedule_evaluations_attempt_id_fkey');

-- Catalog ---------------------------------------------------------------------

select ok(
  (select attnotnull and atttypid = 'uuid'::regtype from pg_catalog.pg_attribute
   where attrelid = ('public.' || child)::regclass and attname = 'workspace_id' and not attisdropped),
  child || ': workspace_id is a NOT NULL uuid')
from scoped_children order by child;

select is(
  (select pg_catalog.pg_get_constraintdef(con.oid) from pg_catalog.pg_constraint con
   where con.conrelid = ('public.' || child)::regclass and con.conname = fkey and con.convalidated),
  'FOREIGN KEY (' || parent_key || ', workspace_id) REFERENCES ' || parent || '(id, workspace_id) ON DELETE CASCADE',
  child || ': a validated composite foreign key ties workspace_id to the parent''s')
from scoped_children order by child;

select is(
  (select array_agg(con.conname::text order by con.conname) from pg_catalog.pg_constraint con
   where con.conrelid = ('public.' || child)::regclass and con.contype = 'f'
     and con.confrelid = ('public.' || parent)::regclass),
  array[fkey],
  child || ': the composite key replaces ' || old_fkey || ' as the only key to the parent')
from scoped_children order by child;

select is(
  (select count(*) from pg_catalog.pg_constraint con
   where con.conrelid = ('public.' || child)::regclass and con.conname like '%workspace_id_present'),
  0::bigint,
  child || ': the migration''s NOT VALID null check is gone once NOT NULL holds')
from scoped_children order by child;

select ok(
  exists (select 1 from pg_catalog.pg_trigger trigger
    join pg_catalog.pg_proc procedure on procedure.oid = trigger.tgfoid
    where trigger.tgrelid = ('public.' || child)::regclass and trigger.tgname = 'derive_workspace_id'
      and trigger.tgenabled = 'O' and not procedure.prosecdef
      and procedure.proconfig @> array['search_path=""']
      and not has_function_privilege('service_role', procedure.oid, 'EXECUTE')
      and not has_function_privilege('authenticated', procedure.oid, 'EXECUTE')
      and not has_function_privilege('anon', procedure.oid, 'EXECUTE')),
  child || ': an enabled invoker trigger with an empty search_path derives workspace_id')
from scoped_children order by child;

-- Every row, including any backfilled by the migration, matches its parent.
select is(
  (select count(*) from public.session_browser_asset_withholdings child
   left join public.session_browser_verification_assets parent on parent.id = child.asset_id
   where parent.workspace_id is distinct from child.workspace_id)
  + (select count(*) from public.session_validation_asset_withholdings child
   left join public.session_validation_assets parent on parent.id = child.asset_id
   where parent.workspace_id is distinct from child.workspace_id)
  + (select count(*) from public.session_visual_proof_withholdings child
   left join public.session_visual_proof_assets parent on parent.id = child.asset_id
   where parent.workspace_id is distinct from child.workspace_id)
  + (select count(*) from public.factory_benchmark_schedule_evaluations child
   left join public.factory_evaluation_attempts parent on parent.id = child.attempt_id
   where parent.workspace_id is distinct from child.workspace_id),
  0::bigint,
  'every existing child row carries its parent''s workspace_id');

-- Fixture ---------------------------------------------------------------------
-- Two workspaces. Parent rows are written with triggers off so the fixture
-- needs none of their own ancestors; every child write below runs with
-- triggers and foreign keys on.
insert into public.workspaces(id, slug, name) values
  (pg_temp.scope_id(1), 'scope-home', 'Scope home'),
  (pg_temp.scope_id(2), 'scope-foreign', 'Scope foreign');

set local session_replication_role = replica;
insert into public.session_browser_verification_assets(id, run_id, workspace_id, session_id, evidence_key,
  browser_session_id, approval_scope_id, required, storage_path, sha256, content_type, size_bytes)
select pg_temp.scope_id(slot), pg_temp.scope_id(20), pg_temp.scope_id(1), pg_temp.scope_id(10),
  'browser:screenshot:scope-' || slot, pg_temp.scope_id(slot + 100), 'scope', false,
  pg_temp.scope_id(1)::text || '/' || pg_temp.scope_id(20)::text || '/browser/' || pg_temp.scope_id(slot)::text || '.png',
  repeat('a', 64), 'image/png', 10
from generate_series(301, 303) slot;
insert into public.session_validation_assets(id, run_id, workspace_id, session_id, evidence_key, kind,
  required, storage_path, sha256, content_type, size_bytes)
select pg_temp.scope_id(slot), pg_temp.scope_id(20), pg_temp.scope_id(1), pg_temp.scope_id(10),
  'tests/scope-' || slot, 'report', false,
  pg_temp.scope_id(1)::text || '/' || pg_temp.scope_id(20)::text || '/' || pg_temp.scope_id(slot)::text,
  repeat('b', 64), 'text/plain', 10
from generate_series(401, 403) slot;
insert into public.session_visual_proof_assets(id, run_id, workspace_id, session_id, evidence_key, label,
  required, storage_path, sha256, content_type, size_bytes, width_px, height_px)
select pg_temp.scope_id(slot), pg_temp.scope_id(20), pg_temp.scope_id(1), pg_temp.scope_id(10),
  'tests/scope-' || slot, 'scope-' || slot, false,
  pg_temp.scope_id(1)::text || '/' || pg_temp.scope_id(20)::text || '/visual-proofs/' || pg_temp.scope_id(slot)::text || '.png',
  repeat('c', 64), 'image/png', 10, 1280, 900
from generate_series(501, 503) slot;
insert into public.factory_evaluation_attempts(id, job_id, workspace_id, factory_id, attempt_number,
  claimed_at, lease_expires_at)
select pg_temp.scope_id(slot), pg_temp.scope_id(slot + 100), pg_temp.scope_id(1), pg_temp.scope_id(30), 1,
  now(), now() + interval '5 minutes'
from generate_series(601, 603) slot;
insert into public.factory_benchmark_schedule_trials(trial_id, workspace_id, factory_id, experiment_id,
  run_id, reserve_usd)
values (pg_temp.scope_id(700), pg_temp.scope_id(1), pg_temp.scope_id(30), pg_temp.scope_id(40),
  pg_temp.scope_id(20), 1);
set local session_replication_role = origin;

-- Insert without workspace_id: the trigger fills in the parent's ---------------

insert into public.session_browser_asset_withholdings(asset_id, state) values (pg_temp.scope_id(301), 'expired');
insert into public.session_visual_proof_withholdings(asset_id, state) values (pg_temp.scope_id(501), 'expired');
insert into public.factory_benchmark_schedule_evaluations(attempt_id, trial_id, reserve_usd)
values (pg_temp.scope_id(601), pg_temp.scope_id(700), 1);
-- Workers write validation withholdings as service_role; the invoker trigger
-- reads the asset with that role's privileges.
set local role service_role;
insert into public.session_validation_asset_withholdings(asset_id, state) values (pg_temp.scope_id(401), 'expired');
reset role;

select is((select workspace_id from public.session_browser_asset_withholdings where asset_id = pg_temp.scope_id(301)),
  pg_temp.scope_id(1), 'session_browser_asset_withholdings: an insert without workspace_id gets the asset''s');
select is((select workspace_id from public.session_validation_asset_withholdings where asset_id = pg_temp.scope_id(401)),
  pg_temp.scope_id(1), 'session_validation_asset_withholdings: a service_role insert without workspace_id gets the asset''s');
select is((select workspace_id from public.session_visual_proof_withholdings where asset_id = pg_temp.scope_id(501)),
  pg_temp.scope_id(1), 'session_visual_proof_withholdings: an insert without workspace_id gets the asset''s');
select is((select workspace_id from public.factory_benchmark_schedule_evaluations where attempt_id = pg_temp.scope_id(601)),
  pg_temp.scope_id(1), 'factory_benchmark_schedule_evaluations: an insert without workspace_id gets the attempt''s');

-- The writers' ON CONFLICT upserts still resolve against the existing row.
insert into public.session_browser_asset_withholdings(asset_id, state) values (pg_temp.scope_id(301), 'erased')
on conflict (asset_id) do update set state = 'erased';
select is((select (state, workspace_id)::text from public.session_browser_asset_withholdings
  where asset_id = pg_temp.scope_id(301)), ('erased', pg_temp.scope_id(1))::text,
  'an upsert onto an existing withholding keeps its workspace_id');

-- A matching workspace_id is accepted as supplied ------------------------------

select lives_ok($$insert into public.session_browser_asset_withholdings(asset_id, workspace_id, state)
  values (pg_temp.scope_id(302), pg_temp.scope_id(1), 'expired')$$,
  'session_browser_asset_withholdings: the asset''s own workspace_id is accepted');
select lives_ok($$insert into public.session_validation_asset_withholdings(asset_id, workspace_id, state)
  values (pg_temp.scope_id(402), pg_temp.scope_id(1), 'redacted')$$,
  'session_validation_asset_withholdings: the asset''s own workspace_id is accepted');
select lives_ok($$insert into public.session_visual_proof_withholdings(asset_id, workspace_id, state)
  values (pg_temp.scope_id(502), pg_temp.scope_id(1), 'expired')$$,
  'session_visual_proof_withholdings: the asset''s own workspace_id is accepted');
select lives_ok($$insert into public.factory_benchmark_schedule_evaluations(attempt_id, workspace_id, trial_id, reserve_usd)
  values (pg_temp.scope_id(602), pg_temp.scope_id(1), pg_temp.scope_id(700), 1)$$,
  'factory_benchmark_schedule_evaluations: the attempt''s own workspace_id is accepted');

-- Another workspace's id is rejected on insert and on update -------------------

select throws_ok($$insert into public.session_browser_asset_withholdings(asset_id, workspace_id, state)
  values (pg_temp.scope_id(303), pg_temp.scope_id(2), 'expired')$$, '23503', null,
  'session_browser_asset_withholdings: another workspace''s id is rejected');
select throws_ok($$insert into public.session_validation_asset_withholdings(asset_id, workspace_id, state)
  values (pg_temp.scope_id(403), pg_temp.scope_id(2), 'redacted')$$, '23503', null,
  'session_validation_asset_withholdings: another workspace''s id is rejected');
select throws_ok($$insert into public.session_visual_proof_withholdings(asset_id, workspace_id, state)
  values (pg_temp.scope_id(503), pg_temp.scope_id(2), 'expired')$$, '23503', null,
  'session_visual_proof_withholdings: another workspace''s id is rejected');
select throws_ok($$insert into public.factory_benchmark_schedule_evaluations(attempt_id, workspace_id, trial_id, reserve_usd)
  values (pg_temp.scope_id(603), pg_temp.scope_id(2), pg_temp.scope_id(700), 1)$$, '23503', null,
  'factory_benchmark_schedule_evaluations: another workspace''s id is rejected');

select throws_ok($$update public.session_browser_asset_withholdings set workspace_id = pg_temp.scope_id(2)
  where asset_id = pg_temp.scope_id(301)$$, '23503', null,
  'session_browser_asset_withholdings: workspace_id cannot be moved to another workspace');
select throws_ok($$update public.session_validation_asset_withholdings set workspace_id = pg_temp.scope_id(2)
  where asset_id = pg_temp.scope_id(401)$$, '23503', null,
  'session_validation_asset_withholdings: workspace_id cannot be moved to another workspace');
select throws_ok($$update public.session_visual_proof_withholdings set workspace_id = pg_temp.scope_id(2)
  where asset_id = pg_temp.scope_id(501)$$, '23503', null,
  'session_visual_proof_withholdings: workspace_id cannot be moved to another workspace');
select throws_ok($$update public.factory_benchmark_schedule_evaluations set workspace_id = pg_temp.scope_id(2)
  where attempt_id = pg_temp.scope_id(601)$$, '23503', null,
  'factory_benchmark_schedule_evaluations: workspace_id cannot be moved to another workspace');

-- A missing parent is still a foreign key violation ---------------------------

select throws_ok($$insert into public.session_browser_asset_withholdings(asset_id, state)
  values (pg_temp.scope_id(999), 'expired')$$, '23503', null,
  'session_browser_asset_withholdings: an unknown asset is rejected');
select throws_ok($$insert into public.session_validation_asset_withholdings(asset_id, state)
  values (pg_temp.scope_id(999), 'redacted')$$, '23503', null,
  'session_validation_asset_withholdings: an unknown asset is rejected');
select throws_ok($$insert into public.session_visual_proof_withholdings(asset_id, state)
  values (pg_temp.scope_id(999), 'expired')$$, '23503', null,
  'session_visual_proof_withholdings: an unknown asset is rejected');
select throws_ok($$insert into public.factory_benchmark_schedule_evaluations(attempt_id, trial_id, reserve_usd)
  values (pg_temp.scope_id(999), pg_temp.scope_id(700), 1)$$, '23503', null,
  'factory_benchmark_schedule_evaluations: an unknown attempt is rejected');

-- Deleting a parent still cascades to its child ------------------------------
-- The parents' history guards allow a delete once the owning session (or
-- evaluation job) is gone; the fixture never created one.

delete from public.session_browser_verification_assets where id = pg_temp.scope_id(301);
delete from public.session_validation_assets where id = pg_temp.scope_id(401);
delete from public.session_visual_proof_assets where id = pg_temp.scope_id(501);
delete from public.factory_evaluation_attempts where id = pg_temp.scope_id(601);

select is((select count(*) from public.session_browser_asset_withholdings
  where asset_id in (pg_temp.scope_id(301), pg_temp.scope_id(302))), 1::bigint,
  'session_browser_asset_withholdings: deleting an asset deletes exactly its withholding');
select is((select count(*) from public.session_validation_asset_withholdings
  where asset_id in (pg_temp.scope_id(401), pg_temp.scope_id(402))), 1::bigint,
  'session_validation_asset_withholdings: deleting an asset deletes exactly its withholding');
select is((select count(*) from public.session_visual_proof_withholdings
  where asset_id in (pg_temp.scope_id(501), pg_temp.scope_id(502))), 1::bigint,
  'session_visual_proof_withholdings: deleting an asset deletes exactly its withholding');
select is((select count(*) from public.factory_benchmark_schedule_evaluations
  where attempt_id in (pg_temp.scope_id(601), pg_temp.scope_id(602))), 1::bigint,
  'factory_benchmark_schedule_evaluations: deleting an attempt deletes exactly its reservation');

select * from finish();
rollback;
