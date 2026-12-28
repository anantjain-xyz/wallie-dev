-- Migration: keep_diagnoses_through_judge_settings
--
-- A failure diagnosis borrows the evaluation judge's key. Saving any judge setting,
-- such as allowing video, adds a profile revision, and a pending diagnosis was
-- authorized only while its pinned revision was the newest one. It ended as
-- authorization_revoked although nobody had lost access.
--
-- The stored key now records the revision that supplied it. A diagnosis stays
-- authorized while that key is the one it was admitted with and its provider route
-- is still approved. Removing or replacing the key, or changing the route, still
-- stops it. Signatures and grants are unchanged.

set lock_timeout = '5s';

alter table internal.factory_judge_credential_heads add column key_revision integer;

-- One row per workspace that has a key. The revision that first supplied the key was
-- not recorded, so the current one is used. Older pins were already refused.
update internal.factory_judge_credential_heads head set key_revision = profile.revision
from public.factory_judge_profile_revisions profile
where (profile.workspace_id, profile.id) = (head.workspace_id, head.profile_revision_id);

-- The table has at most one small row per workspace, so the scan is brief.
-- squawk-ignore adding-not-nullable-field
alter table internal.factory_judge_credential_heads alter column key_revision set not null;

CREATE OR REPLACE FUNCTION internal.factory_diagnosis_authority_current(p_diagnosis internal.factory_diagnoses)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.workspaces workspace
    join public.factories factory on factory.workspace_id = workspace.id
    join public.workspace_members member on member.workspace_id = workspace.id
    join internal.factory_judge_credential_heads head on head.workspace_id = workspace.id
    join public.factory_judge_profile_revisions approved on (approved.workspace_id, approved.id) =
      (head.workspace_id, head.profile_revision_id)
    join public.factory_judge_profile_revisions pinned on pinned.workspace_id = workspace.id
    where (workspace.id, factory.id, member.id, member.user_id, pinned.id) =
      (p_diagnosis.workspace_id, p_diagnosis.factory_id, p_diagnosis.requested_by_member_id,
       p_diagnosis.requested_by_user_id, p_diagnosis.profile_revision_id)
      -- The key the diagnosis was admitted with is still stored, and its route
      -- is still the one approved to receive evidence. Other settings may change.
      and head.key_revision <= pinned.revision and approved.provider_route = p_diagnosis.provider_route
      and workspace.deletion_requested_at is null and factory.status = 'active' and member.kind = 'human' and member.is_active
      and (member.role in ('owner', 'admin') or exists (
        select 1 from public.factory_members grant_row where (grant_row.workspace_id, grant_row.factory_id, grant_row.member_id) =
          (workspace.id, factory.id, member.id) and grant_row.role = 'manager' and grant_row.revoked_at is null
      ))
  ) and cardinality(p_diagnosis.skill_revision_ids) = (
    select count(*) from public.factory_skill_revisions skill where (skill.workspace_id, skill.factory_id) =
      (p_diagnosis.workspace_id, p_diagnosis.factory_id) and skill.id = any(p_diagnosis.skill_revision_ids) and skill.revoked_at is null
  );
$function$;

CREATE OR REPLACE FUNCTION public.begin_factory_diagnosis(p_workspace_id uuid, p_factory_id uuid, p_diagnosis_id uuid, p_attempt_id uuid, p_lease_id uuid, p_evidence_digest text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare diagnosis internal.factory_diagnoses; cipher text; denied text; opened_at timestamptz;
begin
  perform internal.assert_checkpoint_publication_service();
  select * into diagnosis from internal.factory_diagnoses job
  where (job.workspace_id, job.factory_id, job.id, job.attempt_id, job.lease_id) =
    (p_workspace_id, p_factory_id, p_diagnosis_id, p_attempt_id, p_lease_id)
    and job.status = 'claimed' and job.lease_expires_at > clock_timestamp() and job.evidence_digest = p_evidence_digest;
  if not found then return null; end if;
  -- Manager revocation, skill revocation and session retention use the
  -- workspace/factory fences before the diagnosis row. Match that order.
  begin
    perform internal.assert_factory_manager(diagnosis.workspace_id, diagnosis.factory_id, diagnosis.requested_by_user_id);
  exception when insufficient_privilege or no_data_found then denied := 'authorization_revoked'; end;
  select * into diagnosis from internal.factory_diagnoses job
  where (job.workspace_id, job.factory_id, job.id, job.attempt_id, job.lease_id) =
    (p_workspace_id, p_factory_id, p_diagnosis_id, p_attempt_id, p_lease_id)
    and job.status = 'claimed' and job.lease_expires_at > clock_timestamp() and job.evidence_digest = p_evidence_digest for update;
  if not found then return null; end if;
  -- Lock the key before the authority check, so that a key replaced
  -- meanwhile is refused here and never released for this diagnosis.
  select head.encrypted_api_key into cipher from internal.factory_judge_credential_heads head
  where head.workspace_id = diagnosis.workspace_id for share;
  if denied is not null or not internal.factory_diagnosis_authority_current(diagnosis) then denied := 'authorization_revoked';
  elsif not internal.factory_diagnosis_sources_current(diagnosis) then denied := 'evidence_unavailable'; end if;
  if denied is not null then
    update internal.factory_diagnoses set status = denied, finished_at = clock_timestamp() where id = diagnosis.id;
    return null;
  end if;
  opened_at := clock_timestamp();
  if opened_at >= diagnosis.lease_expires_at then return null; end if;
  update internal.factory_diagnoses set status = 'running', started_at = opened_at,
    deadline_at = least(opened_at + max_execution_ms * interval '1 millisecond', lease_expires_at)
  where id = diagnosis.id returning * into diagnosis;
  return jsonb_build_object('encrypted_api_key', cipher, 'deadline_at', diagnosis.deadline_at);
end;
$function$;

CREATE OR REPLACE FUNCTION public.configure_factory_judge_profile(p_workspace_id uuid, p_actor_user_id uuid, p_expected_revision integer, p_model_id text, p_provider_route text, p_allow_images boolean, p_allow_video boolean, p_encrypted_api_key text DEFAULT NULL::text)
 RETURNS public.factory_judge_profile_revisions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor_id uuid; previous public.factory_judge_profile_revisions; result public.factory_judge_profile_revisions; cipher text;
begin
  actor_id := internal.assert_factory_evaluation_workspace_manager(p_workspace_id, p_actor_user_id);
  if p_expected_revision is null or p_expected_revision < 0
    or p_model_id is null or octet_length(p_model_id) > 160 or p_model_id like 'openrouter/%'
    or p_model_id !~ '^[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*$'
    or p_provider_route is null or octet_length(p_provider_route) > 120
    or p_provider_route !~ '^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)?$'
    or p_allow_images is null or p_allow_video is null
    or octet_length(p_encrypted_api_key) > 6045
    or p_encrypted_api_key !~ '^v2[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]{22}$' then
    raise exception 'Invalid judge profile.' using errcode = '22023';
  end if;
  previous := internal.editable_factory_judge_profile(p_workspace_id, p_expected_revision);
  cipher := p_encrypted_api_key;
  if cipher is null then
    select head.encrypted_api_key into cipher from internal.factory_judge_credential_heads head
      where (head.workspace_id, head.profile_revision_id) = (p_workspace_id, previous.id);
    if cipher is null then raise exception 'A dedicated judge credential is required.' using errcode = '22023'; end if;
  end if;
  insert into public.factory_judge_profile_revisions(
    workspace_id, revision, enabled, model_id, provider_route, allow_images, allow_video, approved_by_member_id
  ) values (p_workspace_id, p_expected_revision + 1, true, p_model_id, p_provider_route, p_allow_images, p_allow_video, actor_id)
  returning * into result;
  insert into internal.factory_judge_credential_heads as head(workspace_id, profile_revision_id, encrypted_api_key, key_revision)
    values (p_workspace_id, result.id, cipher, result.revision)
    on conflict (workspace_id) do update set profile_revision_id = excluded.profile_revision_id,
      encrypted_api_key = excluded.encrypted_api_key,
      key_revision = case when p_encrypted_api_key is null then head.key_revision else excluded.key_revision end;
  return result;
end;
$function$;
