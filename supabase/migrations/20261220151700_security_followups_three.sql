set local lock_timeout = '5s';

-- Security follow-ups, part three. Four independent parts:
--
--   1. The factory authorization helpers check that the factory belongs to the
--      workspace on every branch.
--   2. Two more worker-only tokens are hidden from browser roles.
--   3. Four legacy internal definer helpers are no longer executable by PUBLIC.
--   4. ensure_own_profile stores the caller's Auth email, not a caller-chosen
--      one.
--
-- Every statement is idempotent: CREATE OR REPLACE keeps each function's
-- signature, owner, and ACL, and the revokes and grants below restore exactly
-- the intended privileges on every run.

-- 1. Factory helpers check factory ownership ---------------------------------
--
-- The service-role and workspace owner/admin branches of
-- internal.can_access_factory and internal.can_manage_factory accepted any
-- target_factory_id, so an admin of workspace B passed
-- can_manage_factory(B, <factory of A>). Every current caller passes a pair
-- that a foreign key, the session row, or a factory join already ties together,
-- and still filters its data by that pair, so nothing leaked. Each branch now
-- requires public.factories(id = target_factory_id, workspace_id =
-- target_workspace_id) itself, so a caller that trusts the helper alone cannot
-- cross tenants. The factory-member branch already joined the factory and is
-- unchanged.
--
-- These helpers run once per row in many RLS policies. The added check is one
-- primary-key probe on public.factories in the branches that lacked it.
-- Signature, language, volatility, SECURITY DEFINER, search_path, and grants
-- are unchanged.

create or replace function internal.can_access_factory(target_workspace_id uuid, target_factory_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      auth.role() = 'service_role'
      and exists (
        select 1
        from public.factories factory
        where factory.id = target_factory_id
          and factory.workspace_id = target_workspace_id
      )
    )
    or exists (
      select 1
      from public.factories factory
      join public.workspaces workspace on workspace.id = factory.workspace_id
      join public.workspace_members workspace_member
        on workspace_member.workspace_id = workspace.id
      where factory.id = target_factory_id
        and factory.workspace_id = target_workspace_id
        and workspace.deletion_requested_at is null
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
        and workspace_member.role in ('owner', 'admin')
    )
    or exists (
      select 1
      from public.factories factory
      join public.factory_members member
        on member.workspace_id = factory.workspace_id and member.factory_id = factory.id
      join public.workspace_members workspace_member on workspace_member.id = member.member_id
      join public.workspaces workspace on workspace.id = factory.workspace_id
      where factory.workspace_id = target_workspace_id
        and factory.id = target_factory_id
        and workspace.deletion_requested_at is null
        and member.revoked_at is null
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
    ),
    false
  )
$$;

create or replace function internal.can_manage_factory(target_workspace_id uuid, target_factory_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      auth.role() = 'service_role'
      and exists (
        select 1
        from public.factories factory
        where factory.id = target_factory_id
          and factory.workspace_id = target_workspace_id
      )
    )
    or exists (
      select 1
      from public.factories factory
      join public.workspaces workspace on workspace.id = factory.workspace_id
      join public.workspace_members workspace_member
        on workspace_member.workspace_id = workspace.id
      where factory.id = target_factory_id
        and factory.workspace_id = target_workspace_id
        and workspace.deletion_requested_at is null
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
        and workspace_member.role in ('owner', 'admin')
    )
    or exists (
      select 1
      from public.factories factory
      join public.factory_members member
        on member.workspace_id = factory.workspace_id and member.factory_id = factory.id
      join public.workspace_members workspace_member on workspace_member.id = member.member_id
      join public.workspaces workspace on workspace.id = factory.workspace_id
      where factory.workspace_id = target_workspace_id
        and factory.id = target_factory_id
        and workspace.deletion_requested_at is null
        and member.revoked_at is null
        and member.role = 'manager'
        and workspace_member.user_id = auth.uid()
        and workspace_member.kind = 'human'
        and workspace_member.is_active
    ),
    false
  )
$$;

revoke all on function internal.can_access_factory(uuid, uuid) from public, anon;
grant execute on function internal.can_access_factory(uuid, uuid) to authenticated, service_role;
revoke all on function internal.can_manage_factory(uuid, uuid) from public, anon;
grant execute on function internal.can_manage_factory(uuid, uuid) to authenticated, service_role;

-- 2. Hide two more worker-only tokens -----------------------------------------
--
-- Same convention as 20261220121700_hide_internal_token_columns.sql: no
-- table-level SELECT for `authenticated`, column-level SELECT on every other
-- column, write privileges unchanged.
--
--   session_pr_epochs.observation_id is minted by begin_session_pr_observation
--   and accepted as the only proof by finish_session_pr_observation, both
--   service-role-only definers.
--
--   session_validation_asset_withholdings.cleanup_claim_id is set and consumed
--   only by the service-role purge claims (claim/complete_run_evidence_purges).
--
-- Neither table is in the Realtime publication. RLS-client reads name their
-- columns, the security-invoker view session_pr_verification_currentness does
-- not read observation_id from session_pr_epochs, and the only invoker function
-- `authenticated` can run over these tables (list_run_artifacts) reads
-- withholding state and asset_id only. Policies that read the withholdings
-- (its own and storage.objects session_validation_storage_read) use asset_id.

-- session_pr_epochs: authenticated holds SELECT only (writes go through
-- service-role RPCs).
revoke all on table public.session_pr_epochs from public, anon;
revoke select, insert, update, delete, truncate, references, trigger
  on table public.session_pr_epochs from authenticated;
grant select (
  id, session_id, workspace_id, epoch_number, repository_id, repository_full_name,
  github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url,
  pr_state, is_draft, pr_updated_at, pr_head_sha, create_attempted,
  acknowledged_head_sha, acknowledged_fence_sha, created_at
) on table public.session_pr_epochs to authenticated;

-- session_validation_asset_withholdings: authenticated holds SELECT only.
-- service_role's table SELECT/INSERT and its column UPDATE grants are untouched.
revoke all on table public.session_validation_asset_withholdings from public, anon;
revoke select, insert, update, delete, truncate, references, trigger
  on table public.session_validation_asset_withholdings from authenticated;
grant select (
  asset_id, state, recorded_at, purged_at, cleanup_available_at
) on table public.session_validation_asset_withholdings to authenticated;

-- 3. Legacy internal definer helpers lose PUBLIC execute ----------------------
--
-- anon could not reach these (no USAGE on schema internal), but a definer must
-- not be executable by PUBLIC. The roles that need each one:
--
--   can_manage_workspace(uuid): manager RLS policies evaluated as
--     authenticated (repository_onboarding_status, sandbox_capability_checks,
--     workspace_agent_config, workspace_linear_routing, workspace_onboarding,
--     workspace_repository_profiles).
--   current_user_workspace_ids(): membership RLS policies evaluated as
--     authenticated (workspaces, workspace_members, and 19 more tables), and
--     the invoker get_workspace_usage(uuid), executable by authenticated and
--     service_role.
--   current_workspace_member_id(uuid): the invoker trigger function
--     internal.enforce_session_refs() on public.sessions, which runs as
--     whichever role writes the session.
--
-- service_role keeps the explicit grant it already held on those three.
-- seed_workspace_sandbox_settings() is only a trigger function
-- (workspaces_seed_sandbox_settings); Postgres does not check EXECUTE on a
-- trigger function when the trigger fires, so only its owner keeps it.

revoke all on function internal.can_manage_workspace(uuid) from public, anon;
grant execute on function internal.can_manage_workspace(uuid) to authenticated, service_role;

revoke all on function internal.current_user_workspace_ids() from public, anon;
grant execute on function internal.current_user_workspace_ids() to authenticated, service_role;

revoke all on function internal.current_workspace_member_id(uuid) from public, anon;
grant execute on function internal.current_workspace_member_id(uuid) to authenticated, service_role;

revoke all on function internal.seed_workspace_sandbox_settings()
  from public, anon, authenticated, service_role;

-- 4. ensure_own_profile stores the caller's Auth email -------------------------
--
-- The app calls ensure_own_profile with `user.email` from
-- supabase.auth.getUser(), which is auth.users.email for the signed-in user.
-- The function stored actor_email unchecked, so a caller could set any address
-- as profiles.primary_email, which create_workspace copies into
-- workspace_members.email. The function now reads auth.users.email for
-- auth.uid() and ignores actor_email; the parameter stays so existing callers
-- and the signature are unchanged. As before, a missing or blank email keeps
-- the stored primary_email.

create or replace function public.ensure_own_profile(
  actor_email text default null,
  actor_full_name text default null,
  actor_avatar_url text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_user_id uuid := auth.uid();
  verified_email text;
  normalized_full_name text := nullif(btrim(actor_full_name), '');
  saved_profile public.profiles%rowtype;
begin
  if actor_user_id is null then
    raise exception 'Authenticated user required to ensure a profile'
      using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(actor_user_id::text, 0)
  );

  -- actor_email is accepted for compatibility and deliberately not used.
  select nullif(btrim(auth_user.email), '')
  into verified_email
  from auth.users auth_user
  where auth_user.id = actor_user_id;

  if normalized_full_name is not null
    and char_length(normalized_full_name) > 100 then
    normalized_full_name := null;
  end if;

  insert into public.profiles as profile (
    id,
    primary_email,
    full_name,
    avatar_url
  )
  values (
    actor_user_id,
    verified_email,
    normalized_full_name,
    nullif(btrim(actor_avatar_url), '')
  )
  on conflict (id)
  do update
    set primary_email = coalesce(excluded.primary_email, profile.primary_email),
        full_name = coalesce(nullif(btrim(profile.full_name), ''), excluded.full_name),
        avatar_url = case
          when profile.avatar_overridden then profile.avatar_url
          else coalesce(excluded.avatar_url, profile.avatar_url)
        end
  returning * into saved_profile;

  if nullif(btrim(saved_profile.full_name), '') is not null
    and char_length(btrim(saved_profile.full_name)) <= 100 then
    update public.workspace_members
    set full_name = btrim(saved_profile.full_name)
    where user_id = actor_user_id
      and kind = 'human'
      and nullif(btrim(full_name), '') is null;
  end if;

  update public.workspace_members
  set avatar_url = saved_profile.avatar_url
  where user_id = actor_user_id
    and kind = 'human'
    and avatar_url is distinct from saved_profile.avatar_url;

  return saved_profile;
end;
$$;

revoke all on function public.ensure_own_profile(text, text, text) from public, anon, service_role;
grant execute on function public.ensure_own_profile(text, text, text) to authenticated;
