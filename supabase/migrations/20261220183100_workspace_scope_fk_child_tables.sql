-- Migration: workspace_scope_fk_child_tables
--
-- Four child tables were tenant scoped only through a single-column foreign key
-- to a workspace-scoped parent. Give each its own workspace_id, kept equal to
-- the parent's by a composite foreign key:
--
--   session_browser_asset_withholdings     -> session_browser_verification_assets
--   session_validation_asset_withholdings  -> session_validation_assets
--   session_visual_proof_withholdings      -> session_visual_proof_assets
--   factory_benchmark_schedule_evaluations -> factory_evaluation_attempts
--
-- This migration adds and backfills the column and adds its checks NOT VALID.
-- 20261220183200_validate_workspace_scope_fk_child_tables validates them in a
-- separate transaction, sets NOT NULL, and drops the single-column foreign keys
-- the composite ones replace.

set lock_timeout = '5s';

-- Parents gain an (id, workspace_id) key for the composite foreign keys.
create unique index session_browser_verification_assets_id_workspace_key
  on public.session_browser_verification_assets(id, workspace_id);
create unique index session_validation_assets_id_workspace_key
  on public.session_validation_assets(id, workspace_id);
create unique index session_visual_proof_assets_id_workspace_key
  on public.session_visual_proof_assets(id, workspace_id);
create unique index factory_evaluation_attempts_id_workspace_key
  on public.factory_evaluation_attempts(id, workspace_id);

alter table public.session_browser_asset_withholdings add column workspace_id uuid;
alter table public.session_validation_asset_withholdings add column workspace_id uuid;
alter table public.session_visual_proof_withholdings add column workspace_id uuid;
alter table public.factory_benchmark_schedule_evaluations add column workspace_id uuid;

-- An insert that omits workspace_id gets the parent's, so the SQL writers
-- (erase_session_retained_content, mark_expired_workspace_run_content,
-- mark_expired_visual_proofs, withhold_erased_visual_proofs,
-- begin_factory_judge_invocation) keep working unchanged. A supplied value is
-- kept, and the composite foreign key rejects one that differs from the
-- parent's. A missing parent stays a foreign key violation (23503).
create function internal.derive_browser_asset_withholding_workspace()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.workspace_id is null then
    select asset.workspace_id into new.workspace_id
    from public.session_browser_verification_assets asset
    where asset.id = new.asset_id;
    if not found then
      raise exception 'Browser verification asset is unavailable.' using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

create function internal.derive_validation_asset_withholding_workspace()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.workspace_id is null then
    select asset.workspace_id into new.workspace_id
    from public.session_validation_assets asset
    where asset.id = new.asset_id;
    if not found then
      raise exception 'Validation evidence asset is unavailable.' using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

create function internal.derive_visual_proof_withholding_workspace()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.workspace_id is null then
    select asset.workspace_id into new.workspace_id
    from public.session_visual_proof_assets asset
    where asset.id = new.asset_id;
    if not found then
      raise exception 'Visual proof asset is unavailable.' using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

create function internal.derive_benchmark_schedule_evaluation_workspace()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.workspace_id is null then
    select attempt.workspace_id into new.workspace_id
    from public.factory_evaluation_attempts attempt
    where attempt.id = new.attempt_id;
    if not found then
      raise exception 'Factory evaluation attempt is unavailable.' using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function internal.derive_browser_asset_withholding_workspace(),
  internal.derive_validation_asset_withholding_workspace(),
  internal.derive_visual_proof_withholding_workspace(),
  internal.derive_benchmark_schedule_evaluation_workspace()
  from public, anon, authenticated, service_role;

create trigger derive_workspace_id before insert on public.session_browser_asset_withholdings
  for each row execute function internal.derive_browser_asset_withholding_workspace();
create trigger derive_workspace_id before insert on public.session_validation_asset_withholdings
  for each row execute function internal.derive_validation_asset_withholding_workspace();
create trigger derive_workspace_id before insert on public.session_visual_proof_withholdings
  for each row execute function internal.derive_visual_proof_withholding_workspace();
create trigger derive_workspace_id before insert on public.factory_benchmark_schedule_evaluations
  for each row execute function internal.derive_benchmark_schedule_evaluation_workspace();

update public.session_browser_asset_withholdings child
set workspace_id = parent.workspace_id
from public.session_browser_verification_assets parent
where parent.id = child.asset_id;
update public.session_validation_asset_withholdings child
set workspace_id = parent.workspace_id
from public.session_validation_assets parent
where parent.id = child.asset_id;
update public.session_visual_proof_withholdings child
set workspace_id = parent.workspace_id
from public.session_visual_proof_assets parent
where parent.id = child.asset_id;
update public.factory_benchmark_schedule_evaluations child
set workspace_id = parent.workspace_id
from public.factory_evaluation_attempts parent
where parent.id = child.attempt_id;

-- Enforced for new rows now; validated for the backfilled rows in the next
-- migration, which then sets NOT NULL without a scan.
alter table public.session_browser_asset_withholdings
  add constraint session_browser_asset_withholdings_workspace_id_present
  check (workspace_id is not null) not valid;
alter table public.session_validation_asset_withholdings
  add constraint session_validation_asset_withholdings_workspace_id_present
  check (workspace_id is not null) not valid;
alter table public.session_visual_proof_withholdings
  add constraint session_visual_proof_withholdings_workspace_id_present
  check (workspace_id is not null) not valid;
alter table public.factory_benchmark_schedule_evaluations
  add constraint factory_benchmark_schedule_evaluations_workspace_id_present
  check (workspace_id is not null) not valid;

alter table public.session_browser_asset_withholdings
  add constraint session_browser_asset_withholdings_asset_workspace_fkey
  foreign key (asset_id, workspace_id)
  references public.session_browser_verification_assets(id, workspace_id) on delete cascade
  not valid;
alter table public.session_validation_asset_withholdings
  add constraint session_validation_asset_withholdings_asset_workspace_fkey
  foreign key (asset_id, workspace_id)
  references public.session_validation_assets(id, workspace_id) on delete cascade
  not valid;
alter table public.session_visual_proof_withholdings
  add constraint session_visual_proof_withholdings_asset_workspace_fkey
  foreign key (asset_id, workspace_id)
  references public.session_visual_proof_assets(id, workspace_id) on delete cascade
  not valid;
alter table public.factory_benchmark_schedule_evaluations
  add constraint factory_benchmark_schedule_evaluations_attempt_workspace_fkey
  foreign key (attempt_id, workspace_id)
  references public.factory_evaluation_attempts(id, workspace_id) on delete cascade
  not valid;

-- authenticated reads this table through column grants: every column but the
-- cleanup claim token. The workspace id is not secret to a caller who can see
-- the row.
grant select (workspace_id) on public.session_validation_asset_withholdings to authenticated;
