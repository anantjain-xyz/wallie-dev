-- Harness-captured visual proofs are full-page PNG command reports. They are
-- stored separately from the isolated browser runtime so delivery-policy
-- browser:* requirements can never be satisfied by a command capture.
update storage.buckets set public = false, file_size_limit = 8388608,
  allowed_mime_types = array['text/plain','application/json','image/png','video/webm']
where id = 'session-validation-evidence';

create table public.session_visual_proof_assets (
  id uuid primary key,
  run_id uuid not null references public.session_validation_evidence(run_id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  evidence_key text not null check (length(btrim(evidence_key)) between 1 and 200),
  label text not null check (length(btrim(label)) between 1 and 200),
  -- Copied from the frozen plan's report declaration when the proof is recorded.
  required boolean not null,
  storage_path text not null unique,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  content_type text not null check (content_type = 'image/png'),
  size_bytes integer not null check (size_bytes between 1 and 2097152),
  width_px integer not null check (width_px between 1 and 2560),
  height_px integer not null check (height_px between 1 and 8000),
  created_at timestamptz not null default clock_timestamp(),
  unique (run_id, evidence_key),
  check (storage_path = workspace_id::text || '/' || run_id::text || '/visual-proofs/' || id::text || '.png')
);
create index session_visual_proof_assets_workspace_idx on public.session_visual_proof_assets(workspace_id);
create index session_visual_proof_assets_session_idx on public.session_visual_proof_assets(session_id);
create index session_visual_proof_assets_run_idx on public.session_visual_proof_assets(run_id);

create table public.session_visual_proof_withholdings (
  asset_id uuid primary key references public.session_visual_proof_assets(id) on delete cascade,
  state text not null check (state in ('expired', 'erased')),
  recorded_at timestamptz not null default clock_timestamp(),
  purged_at timestamptz,
  cleanup_claim_id uuid,
  cleanup_available_at timestamptz not null default clock_timestamp(),
  check (purged_at is null or cleanup_claim_id is null)
);
create index session_visual_proof_withholdings_pending_idx
  on public.session_visual_proof_withholdings(cleanup_available_at, asset_id) where purged_at is null;
create unique index session_visual_proof_withholdings_claim_idx
  on public.session_visual_proof_withholdings(cleanup_claim_id) where cleanup_claim_id is not null;

alter table public.session_visual_proof_assets enable row level security;
alter table public.session_visual_proof_withholdings enable row level security;
revoke all on public.session_visual_proof_assets, public.session_visual_proof_withholdings
  from public, anon, authenticated, service_role;
grant select on public.session_visual_proof_assets to authenticated, service_role;
grant select on public.session_visual_proof_withholdings to service_role;
create policy session_visual_proof_assets_read on public.session_visual_proof_assets for select to authenticated
  using (internal.can_access_session(session_id));

create function internal.guard_visual_proof_history()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'DELETE' and (not exists (select 1 from public.sessions where id = old.session_id)
    or not exists (select 1 from public.workspaces where id = old.workspace_id)
    or not exists (select 1 from public.session_validation_evidence where run_id = old.run_id)) then
    return old;
  end if;
  raise exception 'Visual proof history is immutable.' using errcode = '23514';
end;
$$;
revoke all on function internal.guard_visual_proof_history() from public, anon, authenticated, service_role;
create trigger visual_proof_assets_immutable before update or delete on public.session_visual_proof_assets
  for each row execute function internal.guard_visual_proof_history();

-- Authenticated review reads through Wallie's byte-verifying proxy.
create policy session_visual_proof_storage_proxy_only on storage.objects as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'session-validation-evidence' or split_part(name, '/', 3) <> 'visual-proofs')
  with check (bucket_id <> 'session-validation-evidence' or split_part(name, '/', 3) <> 'visual-proofs');

create function internal.visual_proof_run_erased(target_workspace_id uuid, target_run_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.agent_runs run
    join public.session_retained_content_erasures erasure
      on (erasure.workspace_id, erasure.session_id) = (run.workspace_id, run.session_id)
    where (run.workspace_id, run.id) = (target_workspace_id, target_run_id)
  );
$$;
revoke all on function internal.visual_proof_run_erased(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function internal.guard_browser_media_storage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  upload public.workspace_resource_operations;
  owner_id uuid;
  expected_mime text;
  mime text := new.metadata->>'mimetype';
  size_bytes text := new.metadata->>'size';
begin
  if tg_op = 'UPDATE' and old.bucket_id = 'session-validation-evidence'
    and split_part(old.name, '/', 3) in ('browser', 'visual-proofs')
    and (new.bucket_id, new.name) is distinct from (old.bucket_id, old.name) then
    raise exception 'Private media paths cannot be moved.' using errcode = '23514';
  end if;
  if new.bucket_id <> 'session-validation-evidence' then return new; end if;
  if split_part(new.name, '/', 3) = 'visual-proofs' then
    if new.name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/visual-proofs/[0-9a-f-]{36}[.]png$' then
      raise exception 'Invalid private visual proof object.' using errcode = '23514';
    end if;
    if mime is not null and mime <> 'image/png' then
      raise exception 'Invalid private visual proof object.' using errcode = '23514';
    end if;
    if size_bytes is not null or (tg_op = 'UPDATE' and old.metadata->>'size' is not null) then
      if mime is distinct from 'image/png' or not coalesce(size_bytes ~ '^[1-9][0-9]{0,6}$', false) then
        raise exception 'Invalid private visual proof object.' using errcode = '23514';
      end if;
      if size_bytes::integer > 2097152 then
        raise exception 'Private visual proof exceeds the size limit.' using errcode = '23514';
      end if;
    end if;
    owner_id := split_part(new.name, '/', 1)::uuid;
    perform internal.assert_workspace_accepts_work(owner_id);
    if internal.visual_proof_run_erased(owner_id, split_part(new.name, '/', 2)::uuid) then
      raise exception 'Visual proof content has been erased.' using errcode = 'PT409';
    end if;
    select op.* into upload from public.workspace_resource_operations op
    where (op.workspace_id, op.kind, op.storage_bucket, op.resource_id) =
      (owner_id, 'upload', new.bucket_id, new.name)
    for update;
    if not found or upload.settled_at is not null or upload.recovery_after <= clock_timestamp() then
      raise exception 'Visual proof upload reservation is not active.' using errcode = '23514';
    end if;
    return new;
  end if;
  if split_part(new.name, '/', 3) <> 'browser' and mime is distinct from 'image/png'
    and mime is distinct from 'video/webm' then
    if size_bytes is not null and (not coalesce(size_bytes ~ '^[0-9]{1,7}$', false)
      or size_bytes::numeric > 1048576) then
      raise exception 'Command evidence exceeds its size limit.' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/browser/[0-9a-f-]{36}[.](png|webm)$' then
    raise exception 'Invalid private browser media object.' using errcode = '23514';
  end if;
  expected_mime := case when new.name like '%.png' then 'image/png' else 'video/webm' end;
  if mime is not null and mime <> expected_mime then
    raise exception 'Invalid private browser media object.' using errcode = '23514';
  end if;
  if size_bytes is not null or (tg_op = 'UPDATE' and old.metadata->>'size' is not null) then
    if mime is distinct from expected_mime or not coalesce(size_bytes ~ '^[1-9][0-9]{0,6}$', false) then
      raise exception 'Invalid private browser media object.' using errcode = '23514';
    end if;
    if size_bytes::integer > (case when expected_mime = 'image/png' then 1048576 else 8388608 end) then
      raise exception 'Private browser media exceeds its size limit.' using errcode = '23514';
    end if;
  end if;
  owner_id := split_part(new.name, '/', 1)::uuid;
  perform internal.assert_workspace_accepts_work(owner_id);
  if internal.browser_media_run_erased(owner_id, split_part(new.name, '/', 2)::uuid) then
    raise exception 'Browser media content has been erased.' using errcode = 'PT409';
  end if;
  select op.* into upload from public.workspace_resource_operations op
  where (op.workspace_id, op.kind, op.storage_bucket, op.resource_id) =
    (owner_id, 'upload', new.bucket_id, new.name)
  for update;
  if not found or upload.settled_at is not null or upload.recovery_after <= clock_timestamp() then
    raise exception 'Browser media upload reservation is not active.' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Like browser media, a visual proof path is reserved only inside its own
-- workspace, never for an erased run, and never again once it is retained.
create function internal.guard_visual_proof_reservation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if split_part(new.resource_id, '/', 1) is distinct from new.workspace_id::text
    or new.resource_id !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/visual-proofs/[0-9a-f-]{36}[.]png$' then
    raise exception 'Invalid visual proof reservation path.' using errcode = '23514';
  end if;
  perform internal.assert_workspace_accepts_work(new.workspace_id);
  if internal.visual_proof_run_erased(new.workspace_id, split_part(new.resource_id, '/', 2)::uuid) then
    raise exception 'Visual proof content has been erased.' using errcode = 'PT409';
  end if;
  if exists(select 1 from public.session_visual_proof_assets asset where asset.storage_path = new.resource_id) then
    raise exception 'Visual proof path is already retained.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.guard_visual_proof_reservation() from public, anon, authenticated, service_role;
create trigger visual_proof_reservation_guard
  after insert or update of workspace_id, kind, storage_bucket, resource_id on public.workspace_resource_operations
  for each row when (new.kind = 'upload' and new.storage_bucket = 'session-validation-evidence'
    and split_part(new.resource_id, '/', 3) = 'visual-proofs')
  execute function internal.guard_visual_proof_reservation();

create function internal.record_session_visual_proofs(
  p_run_id uuid, p_commit_sha text, p_validation_tree_sha text, p_visual_proofs jsonb
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  evidence public.session_validation_evidence;
  proof jsonb;
  inserted integer := 0;
  total_bytes bigint := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  select * into evidence from public.session_validation_evidence where run_id = p_run_id;
  if not found or evidence.commit_sha is distinct from p_commit_sha
    or evidence.validation_tree_sha is distinct from p_validation_tree_sha then
    raise exception 'Visual proofs do not match the recorded validation checkpoint.' using errcode = 'PT409';
  end if;
  if internal.visual_proof_run_erased(evidence.workspace_id, evidence.run_id) then
    raise exception 'Visual proof content has been erased.' using errcode = 'PT409';
  end if;
  if jsonb_typeof(p_visual_proofs) is distinct from 'array'
    or jsonb_array_length(p_visual_proofs) > 10
    or pg_column_size(p_visual_proofs) > 131072 then
    raise exception 'Invalid visual proof manifest.' using errcode = '23514';
  end if;
  if exists (select 1 from public.session_visual_proof_assets asset where asset.run_id = p_run_id) then
    raise exception 'Visual proofs have already been recorded.' using errcode = 'PT409';
  end if;
  for proof in select * from jsonb_array_elements(p_visual_proofs) loop
    if jsonb_typeof(proof) is distinct from 'object'
      or not proof ?& array['id','evidenceKey','label','required','storagePath','sha256','contentType','sizeBytes','widthPx','heightPx']
      or (select count(*) from jsonb_object_keys(proof)) <> 10
      or jsonb_typeof(proof->'id') is distinct from 'string'
      or proof->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[a-f0-9]{12}$'
      or jsonb_typeof(proof->'evidenceKey') is distinct from 'string'
      or length(btrim(proof->>'evidenceKey')) not between 1 and 200
      or jsonb_typeof(proof->'label') is distinct from 'string'
      or length(btrim(proof->>'label')) not between 1 and 200
      or jsonb_typeof(proof->'required') is distinct from 'boolean'
      -- Every proof answers one screenshot report declared by the run's frozen
      -- plan, and carries that declaration's requiredness unchanged.
      or not exists (
        select 1 from public.session_validation_plans pinned
        cross join lateral jsonb_array_elements(pinned.plan->'commands') command
        cross join lateral jsonb_array_elements(coalesce(command->'reports', '[]'::jsonb)) report
        where (pinned.run_id, pinned.workspace_id, pinned.session_id) =
              (evidence.run_id, evidence.workspace_id, evidence.session_id)
          and report->>'kind' = 'screenshot'
          and (command->>'key') || '/' || (report->>'key') = proof->>'evidenceKey'
          and report->'required' = proof->'required'
      )
      or proof->>'storagePath' is distinct from evidence.workspace_id::text || '/' || evidence.run_id::text
        || '/visual-proofs/' || (proof->>'id') || '.png'
      or jsonb_typeof(proof->'sha256') is distinct from 'string' or proof->>'sha256' !~ '^[a-f0-9]{64}$'
      or proof->>'contentType' is distinct from 'image/png'
      or jsonb_typeof(proof->'sizeBytes') is distinct from 'number'
      or (proof->>'sizeBytes')::numeric <> trunc((proof->>'sizeBytes')::numeric)
      or (proof->>'sizeBytes')::numeric not between 1 and 2097152
      or jsonb_typeof(proof->'widthPx') is distinct from 'number'
      or (proof->>'widthPx')::numeric not between 1 and 2560
      or jsonb_typeof(proof->'heightPx') is distinct from 'number'
      or (proof->>'heightPx')::numeric not between 1 and 8000 then
      raise exception 'Invalid visual proof manifest.' using errcode = '23514';
    end if;
    total_bytes := total_bytes + (proof->>'sizeBytes')::bigint;
    if total_bytes > 10485760 or not exists (
      select 1 from storage.objects object
      where object.bucket_id = 'session-validation-evidence'
        and object.name = proof->>'storagePath'
        and object.metadata->>'size' = proof->>'sizeBytes'
        and object.metadata->>'mimetype' = 'image/png'
    ) then
      raise exception 'Visual proof asset is unavailable or exceeds the size limit.' using errcode = '23514';
    end if;
  end loop;
  if (select count(*) from jsonb_array_elements(p_visual_proofs)) <>
    (select count(distinct value->>'id') from jsonb_array_elements(p_visual_proofs))
    or (select count(*) from jsonb_array_elements(p_visual_proofs)) <>
    (select count(distinct value->>'evidenceKey') from jsonb_array_elements(p_visual_proofs)) then
    raise exception 'Visual proof identities must be unique.' using errcode = '23514';
  end if;
  insert into public.session_visual_proof_assets(
    id, run_id, workspace_id, session_id, evidence_key, label, required, storage_path, sha256,
    content_type, size_bytes, width_px, height_px
  )
  select (value->>'id')::uuid, evidence.run_id, evidence.workspace_id, evidence.session_id,
    value->>'evidenceKey', value->>'label', (value->>'required')::boolean, value->>'storagePath', value->>'sha256',
    'image/png', (value->>'sizeBytes')::integer, (value->>'widthPx')::integer, (value->>'heightPx')::integer
  from jsonb_array_elements(p_visual_proofs);
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;
revoke all on function internal.record_session_visual_proofs(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function internal.record_session_visual_proofs(uuid, text, text, jsonb) to service_role;

-- Command receipts and the visual proofs they depend on commit together. A
-- receipt can never be retained as passed while its proof manifest is absent.
create function public.record_session_validation_evidence_with_visual_proofs(
  p_run_id uuid, p_commit_sha text, p_validation_tree_sha text,
  p_records jsonb, p_assets jsonb, p_visual_proofs jsonb
) returns public.session_validation_evidence language plpgsql security invoker set search_path = '' as $$
declare result public.session_validation_evidence;
begin
  select * into strict result from internal.record_session_validation_evidence(
    p_run_id, p_commit_sha, p_validation_tree_sha, p_records, p_assets);
  perform internal.record_session_visual_proofs(p_run_id, p_commit_sha, p_validation_tree_sha, p_visual_proofs);
  return result;
end;
$$;
revoke all on function public.record_session_validation_evidence_with_visual_proofs(uuid, text, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.record_session_validation_evidence_with_visual_proofs(uuid, text, text, jsonb, jsonb, jsonb)
  to service_role;

-- Archived-session erasure withholds visual proof bytes alongside the other
-- private evidence families.
create function internal.withhold_erased_visual_proofs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.session_visual_proof_withholdings(asset_id, state)
  select asset.id, 'erased' from public.session_visual_proof_assets asset
  where (asset.workspace_id, asset.session_id) = (new.workspace_id, new.session_id)
  on conflict (asset_id) do update set state = 'erased'
  where session_visual_proof_withholdings.state <> 'erased';
  return new;
end;
$$;
revoke all on function internal.withhold_erased_visual_proofs() from public, anon, authenticated, service_role;
create trigger session_erasure_withholds_visual_proofs after insert
  on public.session_retained_content_erasures for each row
  execute function internal.withhold_erased_visual_proofs();

create function public.mark_expired_visual_proofs(
  p_workspace_limit integer default 4, p_item_limit integer default 25
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  policy public.workspace_run_retention;
  item_limit integer := least(greatest(coalesce(p_item_limit, 25), 1), 100);
  sweep_time timestamptz := statement_timestamp();
  evidence_cutoff timestamptz;
  total integer := 0;
  changed integer;
begin
  for target in
    select w.id from public.workspace_run_retention settings
    join public.workspaces w on w.id = settings.workspace_id
    where settings.evidence_days is not null and w.deletion_requested_at is null
    order by settings.last_swept_at asc nulls first, settings.workspace_id
    limit least(greatest(coalesce(p_workspace_limit, 4), 1), 10)
    for no key update of w skip locked
  loop
    select * into strict policy from public.workspace_run_retention where workspace_id = target;
    evidence_cutoff := sweep_time - internal.run_retention_duration(policy.evidence_days);
    insert into public.session_visual_proof_withholdings(asset_id, state)
    select asset.id, 'expired' from public.agent_runs run
    join public.session_validation_evidence evidence
      on (evidence.run_id, evidence.workspace_id, evidence.session_id) =
        (run.id, run.workspace_id, run.session_id)
    join public.session_visual_proof_assets asset
      on (asset.run_id, asset.workspace_id, asset.session_id) =
        (evidence.run_id, evidence.workspace_id, evidence.session_id)
    join public.sessions owner on (owner.id, owner.workspace_id) = (run.session_id, run.workspace_id)
    where run.workspace_id = target and run.status in ('success', 'error', 'canceled')
      and coalesce(run.finished_at, run.updated_at) <= evidence_cutoff
      and evidence.created_at <= evidence_cutoff
      -- Like text reports: optional proofs follow the retention window, while
      -- proofs a delivery policy may depend on wait for the session archive.
      and (not asset.required or owner.archived_at is not null)
      and not exists (select 1 from public.session_visual_proof_withholdings existing
        where existing.asset_id = asset.id)
    order by coalesce(run.finished_at, run.updated_at), run.id, asset.id
    limit item_limit for share of owner skip locked
    on conflict (asset_id) do nothing;
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$$;
revoke all on function public.mark_expired_visual_proofs(integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.mark_expired_visual_proofs(integer, integer) to service_role;

create function public.claim_visual_proof_purges(p_limit integer default 50)
returns table (asset_id uuid, storage_path text, claim_id uuid)
language sql security definer set search_path = '' as $$
  with due as materialized (
    select marker.asset_id, asset.storage_path, marker.cleanup_available_at,
      gen_random_uuid() as claim_id
    from public.session_visual_proof_withholdings marker
    join public.session_visual_proof_assets asset on asset.id = marker.asset_id
    join public.workspaces workspace on workspace.id = asset.workspace_id
    where marker.purged_at is null and marker.cleanup_available_at <= statement_timestamp()
      and workspace.deletion_requested_at is null
    order by marker.cleanup_available_at, marker.asset_id
    limit least(greatest(coalesce(p_limit, 50), 1), 100)
    for update of marker skip locked
  )
  update public.session_visual_proof_withholdings marker
  set cleanup_claim_id = due.claim_id, cleanup_available_at = clock_timestamp() + interval '2 min'
  from due where marker.asset_id = due.asset_id
  returning marker.asset_id, due.storage_path, due.claim_id;
$$;
revoke all on function public.claim_visual_proof_purges(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_visual_proof_purges(integer) to service_role;

create function public.complete_visual_proof_purges(p_claim_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare purged integer;
begin
  update public.session_visual_proof_withholdings marker
  set purged_at = clock_timestamp(), cleanup_claim_id = null
  from public.session_visual_proof_assets asset
  where marker.asset_id = asset.id
    and marker.cleanup_claim_id = any(p_claim_ids) and marker.purged_at is null
    and marker.cleanup_available_at > clock_timestamp()
    and not exists (select 1 from storage.objects object
      where (object.bucket_id, object.name) = ('session-validation-evidence', asset.storage_path));
  get diagnostics purged = row_count;
  return purged;
end;
$$;
revoke all on function public.complete_visual_proof_purges(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.complete_visual_proof_purges(uuid[]) to service_role;

-- Screenshot reports are persisted as visual proof assets, not text report
-- receipts. Align the frozen-plan receipt guard so a required screenshot never
-- makes a command receipt disagree with its pinned plan.
create or replace function internal.guard_validation_plan_receipt()
returns trigger language plpgsql security invoker set search_path='' as $$
declare pinned public.session_validation_plans; receipt jsonb; command jsonb; report_keys jsonb;
begin
  select * into pinned from public.session_validation_plans where run_id=new.run_id;
  if not found then return new; end if;
  for receipt in select * from jsonb_array_elements(new.records) loop
    select value into command from jsonb_array_elements(pinned.plan->'commands') where value->>'key'=receipt->>'key';
    select coalesce(jsonb_agg((command->>'key')||'/'||(value->>'key')),'[]'::jsonb) into report_keys
      from jsonb_array_elements(command->'reports')
      where value->'required'='true'::jsonb and coalesce(value->>'kind','') <> 'screenshot';
    if command is null or receipt->>'command' is distinct from command->>'command'
      or receipt->'reportKeys' is distinct from report_keys
      or receipt->>'status'='passed' and (new.commit_sha<>pinned.commit_sha or new.validation_tree_sha<>pinned.validation_tree_sha) then
      raise exception 'Validation receipt does not match its pinned plan.' using errcode='23514';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function internal.guard_validation_plan_receipt() from public,anon,authenticated,service_role;

-- Factory command gates also require every screenshot the frozen plan marks
-- required, so a retained passed receipt cannot outlive its visual proof. The
-- text-report clause is unchanged from 20261122231526.
create or replace function internal.factory_workflow_command_evidence_passes(
  p_plan public.session_validation_plans, p_key text
) returns boolean language sql stable set search_path = '' as $$
  select count(*) = 1 and coalesce(bool_and(
    receipt->>'provenance' = 'harness' and receipt->>'status' = 'passed' and receipt->'exitCode' = '0'::jsonb
    and receipt->>'commitSha' = p_plan.commit_sha and receipt->>'finalCommitSha' = p_plan.commit_sha
    and receipt->>'treeSha' = p_plan.validation_tree_sha and receipt->>'finalTreeSha' = p_plan.validation_tree_sha
    and receipt->'missingRequiredReports' = '[]'::jsonb
    and exists (select 1 from jsonb_array_elements(p_plan.plan->'commands') command
      where command->>'key' = p_key and command->>'command' = receipt->>'command')
    and not exists (
      select 1 from jsonb_array_elements_text(receipt->'reportKeys') required(key)
      where not exists (
        select 1 from jsonb_array_elements(evidence.assets) manifest
        join public.session_validation_assets asset
          on (asset.run_id, asset.workspace_id, asset.session_id, asset.id::text, asset.evidence_key) =
             (evidence.run_id, evidence.workspace_id, evidence.session_id, manifest->>'id', required.key)
        join storage.objects object on object.bucket_id = 'session-validation-evidence'
          and object.name = asset.storage_path and object.metadata->>'size' = asset.size_bytes::text
          and object.metadata->>'mimetype' = asset.content_type
        where manifest->>'key' = required.key and asset.required and asset.kind <> 'log'
          and manifest->'required' = 'true'::jsonb
          and (asset.storage_path, asset.sha256, asset.content_type, asset.size_bytes::text, asset.kind) =
            (manifest->>'storagePath', manifest->>'sha256', manifest->>'contentType', manifest->>'sizeBytes', manifest->>'kind')
          and not exists (select 1 from public.session_validation_asset_withholdings withheld where withheld.asset_id = asset.id)
      )
    )
    -- Required screenshots are recorded as visual proofs instead of text
    -- report keys. Each one the frozen plan declares must remain retained.
    and not exists (
      select 1 from jsonb_array_elements(p_plan.plan->'commands') command
      cross join lateral jsonb_array_elements(coalesce(command->'reports', '[]'::jsonb)) report
      where command->>'key' = p_key and report->>'kind' = 'screenshot' and report->'required' = 'true'::jsonb
        and not exists (
          select 1 from public.session_visual_proof_assets proof
          join storage.objects object on object.bucket_id = 'session-validation-evidence'
            and object.name = proof.storage_path and object.metadata->>'size' = proof.size_bytes::text
            and object.metadata->>'mimetype' = proof.content_type
          where (proof.run_id, proof.workspace_id, proof.session_id, proof.evidence_key) =
                (evidence.run_id, evidence.workspace_id, evidence.session_id, p_key || '/' || (report->>'key'))
            and proof.required
            and not exists (select 1 from public.session_visual_proof_withholdings withheld where withheld.asset_id = proof.id)
        )
    )), false)
  from public.session_validation_evidence evidence
  cross join lateral jsonb_array_elements(evidence.records) receipt
  where (evidence.run_id, evidence.workspace_id, evidence.session_id, evidence.job_id, evidence.attempt_count,
         evidence.repository_id, evidence.commit_sha, evidence.validation_tree_sha) =
        (p_plan.run_id, p_plan.workspace_id, p_plan.session_id, p_plan.job_id, p_plan.attempt_count,
         p_plan.repository_id, p_plan.commit_sha, p_plan.validation_tree_sha)
    and receipt->>'key' = p_key;
$$;

-- Failure cohort evidence follows the same split: a planned required
-- screenshot is a retained visual proof, never a text report asset. The rest
-- is unchanged from 20261122024955.
create or replace function internal.factory_failure_member_evidence_state(p_member internal.factory_failure_cohort_members)
returns text language plpgsql stable set search_path = '' as $$
declare
  score public.factory_evaluation_receipts;
  validation public.session_validation_evidence;
  observed_record jsonb;
  frozen_plan public.session_validation_plans;
  planned_command jsonb;
begin
  if p_member.source_kind = 'scorer' then
    select * into score from public.factory_evaluation_receipts receipt
    where (receipt.attempt_id, receipt.workspace_id, receipt.factory_id, receipt.session_id,
           receipt.run_id, receipt.job_id, receipt.scorer_revision_id, receipt.target_commit_sha) =
      (p_member.evaluation_attempt_id, p_member.workspace_id, p_member.factory_id, p_member.session_id,
       p_member.run_id, p_member.evaluation_job_id, p_member.scorer_revision_id, p_member.target_commit_sha);
    if not found then return 'unavailable'; end if;
    return internal.factory_evaluation_receipt_evidence_availability(score);
  end if;

  select * into validation from public.session_validation_evidence receipt
  where (receipt.run_id, receipt.workspace_id, receipt.session_id, receipt.attempt_count,
         receipt.commit_sha, receipt.validation_tree_sha) =
    (p_member.validation_run_id, p_member.workspace_id, p_member.session_id, p_member.run_attempt_count,
     p_member.target_commit_sha, p_member.target_tree_sha);
  if not found then return 'unavailable'; end if;
  select item.value into observed_record
  from jsonb_array_elements(validation.records) item(value)
  where item.value->>'key' = p_member.validation_record_key;
  if not found then return 'unavailable'; end if;

  if exists (
    select 1 from public.session_validation_assets asset
    join public.session_validation_asset_withholdings withholding on withholding.asset_id = asset.id
    where (asset.workspace_id, asset.session_id, asset.run_id) =
      (p_member.workspace_id, p_member.session_id, p_member.run_id)
      and (
        asset.evidence_key = p_member.validation_record_key || '/log'
        or (observed_record->'reportKeys') ? asset.evidence_key
      )
  ) then return 'withheld'; end if;

  select * into frozen_plan
  from public.session_validation_plans plan where plan.run_id = validation.run_id;
  if found then
    if (frozen_plan.workspace_id, frozen_plan.session_id, frozen_plan.job_id, frozen_plan.attempt_count,
        frozen_plan.repository_id, frozen_plan.commit_sha, frozen_plan.validation_tree_sha) is distinct from
      (validation.workspace_id, validation.session_id, validation.job_id, validation.attempt_count,
       validation.repository_id, validation.commit_sha, validation.validation_tree_sha) then
      return 'unavailable';
    end if;
    select command.value into planned_command
    from jsonb_array_elements(frozen_plan.plan->'commands') command(value)
    where command.value->>'key' = p_member.validation_record_key;
    if not found then return 'unavailable'; end if;
    -- Required screenshots are retained as visual proofs, not text reports.
    if exists (
      select 1 from jsonb_array_elements(planned_command->'reports') report(value)
      join public.session_visual_proof_assets proof
        on (proof.workspace_id, proof.session_id, proof.run_id, proof.evidence_key) =
          (p_member.workspace_id, p_member.session_id, p_member.run_id,
           (planned_command->>'key') || '/' || (report.value->>'key'))
      join public.session_visual_proof_withholdings withholding on withholding.asset_id = proof.id
      where report.value->>'kind' = 'screenshot' and report.value->'required' = 'true'::jsonb
    ) then return 'withheld'; end if;
    if exists (
      select 1 from jsonb_array_elements(planned_command->'reports') report(value)
      where report.value->>'kind' = 'screenshot' and report.value->'required' = 'true'::jsonb
        and not exists (
          select 1 from public.session_visual_proof_assets proof
          join storage.objects object on object.bucket_id = 'session-validation-evidence' and object.name = proof.storage_path
          where (proof.workspace_id, proof.session_id, proof.run_id, proof.evidence_key) =
            (p_member.workspace_id, p_member.session_id, p_member.run_id,
             (planned_command->>'key') || '/' || (report.value->>'key'))
            and proof.required
            and object.metadata->>'size' = proof.size_bytes::text and object.metadata->>'mimetype' = proof.content_type
        )
    ) then return 'unavailable'; end if;
  end if;

  -- Planned commands expect exact log and report assets. Older receipts
  -- without a plan still identify their required reports.
  if exists (
    select 1 from (
      select (planned_command->>'key') || '/log' as evidence_key, 'log' as kind
      where planned_command is not null
      union all
      select (planned_command->>'key') || '/' || (report.value->>'key'), report.value->>'kind'
      from jsonb_array_elements(planned_command->'reports') report(value)
      where report.value->'required' = 'true'::jsonb and report.value->>'kind' is distinct from 'screenshot'
      union all
      select report.evidence_key, null
      from jsonb_array_elements_text(
        case when jsonb_typeof(observed_record->'reportKeys') = 'array' then observed_record->'reportKeys' else '[]'::jsonb end
      ) report(evidence_key)
      where planned_command is null
    ) required
    where not exists (
      select 1 from public.session_validation_assets asset
      join storage.objects object on object.bucket_id = 'session-validation-evidence' and object.name = asset.storage_path
      where (asset.workspace_id, asset.session_id, asset.run_id, asset.evidence_key) =
        (p_member.workspace_id, p_member.session_id, p_member.run_id, required.evidence_key)
        and (required.kind is null or asset.kind = required.kind)
        and object.metadata->>'size' = asset.size_bytes::text and object.metadata->>'mimetype' = asset.content_type
    )
  ) then return 'unavailable'; end if;
  return 'available';
end;
$$;

-- Improvement proposals hold the objects behind cited failure evidence through
-- settlement; that now includes required visual proofs. The rest is unchanged
-- from 20261122043250.
create or replace function internal.lock_factory_improvement_source_objects(diagnosis internal.factory_diagnoses)
returns void language plpgsql set search_path = '' as $$
begin
  perform object.id from storage.objects object
  join (
    with members as materialized (
      select member.* from internal.factory_failure_cohort_members member
      where (member.workspace_id, member.factory_id, member.cohort_id) =
        (diagnosis.workspace_id, diagnosis.factory_id, diagnosis.cohort_id)
        and member.id = any(diagnosis.member_ids)
    ), scored_assets as materialized (
      select member.workspace_id, member.session_id, member.run_id,
        (reference.value->>'id')::uuid as asset_id, reference.value->>'kind' as kind
      from members member
      join public.factory_evaluation_receipts receipt on
        (receipt.workspace_id, receipt.factory_id, receipt.session_id, receipt.run_id, receipt.attempt_id,
         receipt.job_id, receipt.scorer_revision_id, receipt.target_commit_sha) =
        (member.workspace_id, member.factory_id, member.session_id, member.run_id, member.evaluation_attempt_id,
         member.evaluation_job_id, member.scorer_revision_id, member.target_commit_sha)
      cross join lateral jsonb_array_elements(receipt.result->'evidence') reference(value)
      where member.source_kind = 'scorer'
        and reference.value->>'kind' in ('validation_report', 'browser_screenshot', 'browser_recording')
    )
    select asset.storage_path from members member
    join public.session_validation_evidence receipt on
      (receipt.workspace_id, receipt.session_id, receipt.run_id, receipt.attempt_count, receipt.commit_sha,
       receipt.validation_tree_sha) =
      (member.workspace_id, member.session_id, member.validation_run_id, member.run_attempt_count,
       member.target_commit_sha, member.target_tree_sha)
    cross join lateral jsonb_array_elements(receipt.records) command(value)
    join public.session_validation_assets asset on (asset.workspace_id, asset.session_id, asset.run_id) =
      (member.workspace_id, member.session_id, member.run_id)
    left join public.session_validation_plans plan on plan.run_id = member.run_id
    where member.source_kind = 'validation' and command.value->>'key' = member.validation_record_key
      and (
        asset.evidence_key = member.validation_record_key || '/log'
        or command.value->'reportKeys' ? asset.evidence_key
        or exists (select 1 from jsonb_array_elements(plan.plan->'commands') planned(value)
          cross join lateral jsonb_array_elements(planned.value->'reports') report(value)
          where planned.value->>'key' = member.validation_record_key and report.value->'required' = 'true'
            and asset.evidence_key = member.validation_record_key || '/' || (report.value->>'key'))
      )
    union
    select asset.storage_path from scored_assets ref join public.session_validation_assets asset on
      (asset.workspace_id, asset.session_id, asset.run_id, asset.id) =
      (ref.workspace_id, ref.session_id, ref.run_id, ref.asset_id)
    where ref.kind = 'validation_report' and asset.kind = 'report'
    union
    select asset.storage_path from scored_assets ref join public.session_browser_verification_assets asset on
      (asset.workspace_id, asset.session_id, asset.run_id, asset.id) =
      (ref.workspace_id, ref.session_id, ref.run_id, ref.asset_id)
    where ref.kind in ('browser_screenshot','browser_recording')
    union
    select proof.storage_path from members member
    join public.session_validation_plans plan on plan.run_id = member.run_id
    cross join lateral jsonb_array_elements(plan.plan->'commands') planned(value)
    cross join lateral jsonb_array_elements(planned.value->'reports') report(value)
    join public.session_visual_proof_assets proof on
      (proof.workspace_id, proof.session_id, proof.run_id, proof.evidence_key) =
      (member.workspace_id, member.session_id, member.run_id,
       member.validation_record_key || '/' || (report.value->>'key'))
    where member.source_kind = 'validation' and planned.value->>'key' = member.validation_record_key
      and report.value->>'kind' = 'screenshot' and report.value->'required' = 'true'
  ) source on object.name = source.storage_path
  where object.bucket_id = 'session-validation-evidence'
  order by object.id for share of object nowait;
exception when lock_not_available then
  raise exception 'Evidence storage is changing. Retry saving the proposal.' using errcode = 'PT409';
end;
$$;
