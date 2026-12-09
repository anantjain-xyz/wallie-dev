-- Migration: validate_workspace_scope_fk_child_tables
--
-- Second half of 20261220183100_workspace_scope_fk_child_tables, in its own
-- transaction: VALIDATE CONSTRAINT scans under SHARE UPDATE EXCLUSIVE, which
-- does not block reads or writes. The ACCESS EXCLUSIVE statements come after
-- the scans and need none of their own.

set lock_timeout = '5s';

alter table public.session_browser_asset_withholdings
  validate constraint session_browser_asset_withholdings_workspace_id_present;
alter table public.session_validation_asset_withholdings
  validate constraint session_validation_asset_withholdings_workspace_id_present;
alter table public.session_visual_proof_withholdings
  validate constraint session_visual_proof_withholdings_workspace_id_present;
alter table public.factory_benchmark_schedule_evaluations
  validate constraint factory_benchmark_schedule_evaluations_workspace_id_present;

alter table public.session_browser_asset_withholdings
  validate constraint session_browser_asset_withholdings_asset_workspace_fkey;
alter table public.session_validation_asset_withholdings
  validate constraint session_validation_asset_withholdings_asset_workspace_fkey;
alter table public.session_visual_proof_withholdings
  validate constraint session_visual_proof_withholdings_asset_workspace_fkey;
alter table public.factory_benchmark_schedule_evaluations
  validate constraint factory_benchmark_schedule_evaluations_attempt_workspace_fkey;

-- Each SET NOT NULL below is proven by the *_workspace_id_present check
-- validated above, so Postgres skips the table scan squawk warns about. The
-- check is then redundant with the column constraint and is dropped.
-- squawk-ignore adding-not-nullable-field
alter table public.session_browser_asset_withholdings alter column workspace_id set not null;
-- Proven by the validated session_validation_asset_withholdings_workspace_id_present.
-- squawk-ignore adding-not-nullable-field
alter table public.session_validation_asset_withholdings alter column workspace_id set not null;
-- Proven by the validated session_visual_proof_withholdings_workspace_id_present.
-- squawk-ignore adding-not-nullable-field
alter table public.session_visual_proof_withholdings alter column workspace_id set not null;
-- Proven by the validated factory_benchmark_schedule_evaluations_workspace_id_present.
-- squawk-ignore adding-not-nullable-field
alter table public.factory_benchmark_schedule_evaluations alter column workspace_id set not null;

-- Redundant now that the column is NOT NULL.
-- squawk-ignore ban-drop-constraint
alter table public.session_browser_asset_withholdings drop constraint session_browser_asset_withholdings_workspace_id_present;
-- Redundant now that the column is NOT NULL.
-- squawk-ignore ban-drop-constraint
alter table public.session_validation_asset_withholdings drop constraint session_validation_asset_withholdings_workspace_id_present;
-- Redundant now that the column is NOT NULL.
-- squawk-ignore ban-drop-constraint
alter table public.session_visual_proof_withholdings drop constraint session_visual_proof_withholdings_workspace_id_present;
-- Redundant now that the column is NOT NULL.
-- squawk-ignore ban-drop-constraint
alter table public.factory_benchmark_schedule_evaluations drop constraint factory_benchmark_schedule_evaluations_workspace_id_present;

-- The validated composite foreign keys (same parent, same ON DELETE CASCADE,
-- workspace_id NOT NULL) enforce everything the single-column keys did. Keeping
-- both would give PostgREST two relationships to the same parent.
-- squawk-ignore ban-drop-constraint
alter table public.session_browser_asset_withholdings drop constraint session_browser_asset_withholdings_asset_id_fkey;
-- Subsumed by session_validation_asset_withholdings_asset_workspace_fkey.
-- squawk-ignore ban-drop-constraint
alter table public.session_validation_asset_withholdings drop constraint session_validation_asset_withholdings_asset_id_fkey;
-- Subsumed by session_visual_proof_withholdings_asset_workspace_fkey.
-- squawk-ignore ban-drop-constraint
alter table public.session_visual_proof_withholdings drop constraint session_visual_proof_withholdings_asset_id_fkey;
-- Subsumed by factory_benchmark_schedule_evaluations_attempt_workspace_fkey.
-- squawk-ignore ban-drop-constraint
alter table public.factory_benchmark_schedule_evaluations drop constraint factory_benchmark_schedule_evaluations_attempt_id_fkey;
