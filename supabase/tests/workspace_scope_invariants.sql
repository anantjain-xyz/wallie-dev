-- Workspace scope of child tables. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Fix: 6650902c (#1176)
-- Only a parent whose workspace_id is never null can scope its children.
create temp view workspace_column as
select attribute.attrelid as table_oid, attribute.attnotnull as always_set
from pg_catalog.pg_attribute attribute join pg_catalog.pg_class relation on relation.oid = attribute.attrelid
where relation.relkind in ('r', 'p') and attribute.attname = 'workspace_id' and not attribute.attisdropped;
select is_empty($$
  select distinct child.oid::regclass::text as child, parent.table_oid::regclass::text as parent
  from pg_catalog.pg_constraint foreign_key
  join pg_catalog.pg_class child on child.oid = foreign_key.conrelid
  join workspace_column parent on parent.table_oid = foreign_key.confrelid and parent.always_set
  where foreign_key.contype = 'f' and child.relnamespace = 'public'::regnamespace
    and not exists (select 1 from workspace_column own where own.table_oid = child.oid and own.always_set)
$$, 'every public table that references a workspace-scoped table has its own non-null workspace_id');

-- Parents are written with triggers off so they need no ancestors of their own.
create function pg_temp.wsi_id(slot integer) returns uuid language sql immutable as $$
  select ('6650902c-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into public.workspaces(id, slug, name)
select pg_temp.wsi_id(slot), 'scope-invariant-' || slot, 'Scope ' || slot from generate_series(1, 3) slot;
create temp table parent_row as
select slot, pg_temp.wsi_id(1 + slot % 3) as workspace_id from generate_series(1, 48) slot;
set local session_replication_role = replica;
insert into public.session_browser_verification_assets(id, run_id, workspace_id, session_id, evidence_key,
  browser_session_id, approval_scope_id, required, storage_path, sha256, content_type, size_bytes)
select pg_temp.wsi_id(1000 + slot), pg_temp.wsi_id(20), workspace_id, pg_temp.wsi_id(10), 'browser:screenshot:' || slot,
  pg_temp.wsi_id(slot), 'scope', false,
  format('%s/%s/browser/%s.png', workspace_id, pg_temp.wsi_id(20), pg_temp.wsi_id(1000 + slot)),
  repeat('a', 64), 'image/png', 10 from parent_row;
insert into public.session_validation_assets(id, run_id, workspace_id, session_id, evidence_key, kind,
  required, storage_path, sha256, content_type, size_bytes)
select pg_temp.wsi_id(2000 + slot), pg_temp.wsi_id(20), workspace_id, pg_temp.wsi_id(10), 'tests/' || slot, 'report', false,
  format('%s/%s/%s', workspace_id, pg_temp.wsi_id(20), pg_temp.wsi_id(2000 + slot)),
  repeat('b', 64), 'text/plain', 10 from parent_row;
insert into public.session_visual_proof_assets(id, run_id, workspace_id, session_id, evidence_key, label,
  required, storage_path, sha256, content_type, size_bytes, width_px, height_px)
select pg_temp.wsi_id(3000 + slot), pg_temp.wsi_id(20), workspace_id, pg_temp.wsi_id(10), 'tests/' || slot, 'l' || slot, false,
  format('%s/%s/visual-proofs/%s.png', workspace_id, pg_temp.wsi_id(20), pg_temp.wsi_id(3000 + slot)),
  repeat('c', 64), 'image/png', 10, 1280, 900 from parent_row;
insert into public.factory_evaluation_attempts(id, job_id, workspace_id, factory_id, attempt_number, claimed_at, lease_expires_at)
select pg_temp.wsi_id(4000 + slot), pg_temp.wsi_id(slot), workspace_id, pg_temp.wsi_id(30), 1, now(), now() + interval '5 minutes'
from parent_row;
insert into public.factory_benchmark_schedule_trials(trial_id, workspace_id, factory_id, experiment_id, run_id, reserve_usd)
values (pg_temp.wsi_id(40), pg_temp.wsi_id(1), pg_temp.wsi_id(30), pg_temp.wsi_id(41), pg_temp.wsi_id(20), 1);
set local session_replication_role = origin;

-- Fix: 6650902c (#1176)
-- Each parent gets one child that names no workspace (0), or workspace 1, 2 or 3; slots cover every pair.
create temp table child_table(child text primary key, first_id integer, columns text, extra text);
insert into child_table values
  ('session_browser_asset_withholdings', 1000, 'asset_id, workspace_id, state', '''expired'''),
  ('session_validation_asset_withholdings', 2000, 'asset_id, workspace_id, state', '''expired'''),
  ('session_visual_proof_withholdings', 3000, 'asset_id, workspace_id, state', '''expired'''),
  ('factory_benchmark_schedule_evaluations', 4000, 'attempt_id, workspace_id, trial_id, reserve_usd',
    quote_literal(pg_temp.wsi_id(40)) || ', 1');
create temp table child_write(child text, slot integer, parent_workspace uuid, named_workspace uuid, stored text);
do $$
declare target record; stored text;
begin
  for target in
    select child_table.*, slot, workspace_id, pg_temp.wsi_id(nullif(slot % 4, 0)) as named_workspace
    from child_table cross join parent_row
  loop
    begin
      execute format('insert into public.%I(%s) values (%L, %L, %s) returning workspace_id', target.child, target.columns,
        pg_temp.wsi_id(target.first_id + target.slot), target.named_workspace, target.extra) into stored;
    exception when foreign_key_violation then
      stored := 'refused';
    end;
    insert into child_write values (target.child, target.slot, target.workspace_id, target.named_workspace, stored);
  end loop;
end;
$$;
select is_empty($$
  select child, parent_workspace, named_workspace, stored from child_write
  where stored is distinct from case when coalesce(named_workspace, parent_workspace) = parent_workspace
    then parent_workspace::text else 'refused' end
$$, 'a withholding or schedule evaluation always lands in its parent''s workspace, or is refused');

select * from finish();
rollback;
