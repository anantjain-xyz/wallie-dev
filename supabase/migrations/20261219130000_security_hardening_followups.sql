-- Security hardening follow-ups. Four independent, re-appliable parts:
--   1. Remove anon/PUBLIC execute from the only anon-executable public function.
--   2. Enable RLS on the nine service-only internal tables that lacked it.
--   3. Evaluate auth.uid() once per statement in nine owner-scoped policies.
--   4. Enforce same-workspace repository references on onboarding status and
--      sandbox capability check rows.

-- ---------------------------------------------------------------------------
-- Part 1: save_workspace_repository_profile is not an anonymous entry point.
-- ---------------------------------------------------------------------------
-- The init migration granted EXECUTE to authenticated but never revoked the
-- default PUBLIC grant, which made the function executable by anon. The
-- function is SECURITY INVOKER; its only application caller uses the
-- service-role client. Keep the existing authenticated and service_role grants.

revoke execute on function public.save_workspace_repository_profile(
  uuid, uuid, text, text[], text[], text, text, text, text[], text, text, jsonb
) from public, anon;

grant execute on function public.save_workspace_repository_profile(
  uuid, uuid, text, text[], text[], text, text, text, text[], text, text, jsonb
) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Part 2: service-only internal tables use RLS like their siblings.
-- ---------------------------------------------------------------------------
-- Matches the convention for the other internal tables: RLS enabled, not
-- forced, with no policies. Only postgres (owner, BYPASSRLS) and service_role
-- (BYPASSRLS) hold privileges on these tables, and every function that touches
-- them is owned by postgres, so enabling RLS does not change any current path.

alter table internal.benchmark_inference_providers enable row level security;
alter table internal.factory_benchmark_evaluation_blocks enable row level security;
alter table internal.factory_benchmark_inference_connections enable row level security;
alter table internal.factory_benchmark_inference_receipts enable row level security;
alter table internal.factory_benchmark_inference_requests enable row level security;
alter table internal.factory_benchmark_live_sandbox_bindings enable row level security;
alter table internal.factory_routing_canary_alert_state enable row level security;
alter table internal.factory_routing_canary_override_requests enable row level security;
alter table internal.workspace_issue_counters enable row level security;

-- ---------------------------------------------------------------------------
-- Part 3: evaluate auth.uid() once per statement (advisor auth_rls_initplan).
-- ---------------------------------------------------------------------------
-- ALTER POLICY keeps each policy's name, command, roles, and permissive kind.
-- Only the auth.uid() calls are wrapped in a scalar subselect.

alter policy workspace_members_update_own_preferences
  on public.workspace_members
  using (
    user_id = (select auth.uid())
    and workspace_id in (select internal.current_user_workspace_ids())
  )
  with check (
    user_id = (select auth.uid())
    and workspace_id in (select internal.current_user_workspace_ids())
  );

alter policy profiles_select_self
  on public.profiles
  using (id = (select auth.uid()));

alter policy profiles_insert_self
  on public.profiles
  with check (id = (select auth.uid()));

alter policy profiles_update_self
  on public.profiles
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

alter policy user_codex_credentials_select_self
  on public.user_codex_credentials
  using (user_id = (select auth.uid()));

alter policy user_codex_credentials_delete_self
  on public.user_codex_credentials
  using (user_id = (select auth.uid()));

alter policy user_claude_code_credentials_select_self
  on public.user_claude_code_credentials
  using (user_id = (select auth.uid()));

alter policy user_claude_code_credentials_delete_self
  on public.user_claude_code_credentials
  using (user_id = (select auth.uid()));

alter policy factory_oauth_grants_read
  on public.factory_oauth_grants
  using (
    exists (
      select 1
      from public.workspace_members member
      where member.workspace_id = factory_oauth_grants.workspace_id
        and member.user_id = (select auth.uid())
        and member.kind = 'human'::public.member_kind
        and member.is_active
        and (
          member.id = factory_oauth_grants.consenting_member_id
          or member.role = any (array['owner'::public.member_role, 'admin'::public.member_role])
        )
    )
  );

-- ---------------------------------------------------------------------------
-- Part 4: repository references stay inside the row's workspace.
-- ---------------------------------------------------------------------------
-- Follows internal.enforce_*_refs(): a SECURITY INVOKER trigger built on
-- internal.assert_workspace_match. A repository the writer cannot see under
-- RLS is reported as missing (23503); a visible repository in another
-- workspace is rejected with 23514. NULL repository ids are allowed, as in the
-- sibling triggers (sandbox_capability_checks.github_repository_id is
-- nullable and is set to NULL when its repository is deleted).
--
-- A trigger guards new writes only. Updates that do not change workspace_id
-- or github_repository_id do not re-check the reference.
--
-- BEFORE triggers fire in name order. The names below sort after each table's
-- *_workspace_admission trigger so a write to a deleted or fenced workspace
-- still reports the admission error first.

create or replace function internal.enforce_repository_onboarding_status_refs()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform internal.assert_workspace_match(
    new.workspace_id,
    'public.github_repositories',
    new.github_repository_id,
    'github_repository_id'
  );

  return new;
end;
$$;

create or replace function internal.enforce_sandbox_capability_check_refs()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.github_repository_id is null then
    return new;
  end if;

  perform internal.assert_workspace_match(
    new.workspace_id,
    'public.github_repositories',
    new.github_repository_id,
    'github_repository_id'
  );

  return new;
end;
$$;

revoke all on function internal.enforce_repository_onboarding_status_refs() from public, anon, authenticated;
revoke all on function internal.enforce_sandbox_capability_check_refs() from public, anon, authenticated;

drop trigger if exists repository_onboarding_workspace_refs
  on public.repository_onboarding_status;
create trigger repository_onboarding_workspace_refs
before insert or update of workspace_id, github_repository_id
on public.repository_onboarding_status
for each row
execute function internal.enforce_repository_onboarding_status_refs();

drop trigger if exists capability_checks_workspace_refs
  on public.sandbox_capability_checks;
create trigger capability_checks_workspace_refs
before insert or update of workspace_id, github_repository_id
on public.sandbox_capability_checks
for each row
execute function internal.enforce_sandbox_capability_check_refs();
