-- Migration: explicit_membership_policy_checks
--
-- Clears three exception lists in supabase/tests/schema_invariants.sql without
-- changing which rows any caller can see or what any function returns.

set lock_timeout = '5s';

-- 1. Repository metadata policies name their membership helper -----------------
--
-- Each policy admitted a row through an EXISTS over public.github_repositories,
-- so membership came only from that table's SELECT policy,
-- github_repositories_select_membership:
--   using (internal.can_access_factory(workspace_id, factory_id)).
-- Repeating that call on the joined repository row makes the check explicit and
-- keeps it in place if the repository policy ever changes. The repository
-- policy still applies inside the EXISTS, and it is the same predicate on the
-- same row, so the visible set is unchanged for every caller.
alter policy repository_onboarding_status_select_membership on public.repository_onboarding_status
using (exists (
  select 1 from public.github_repositories repository
  where repository.id = repository_onboarding_status.github_repository_id
    and repository.workspace_id = repository_onboarding_status.workspace_id
    and internal.can_access_factory(repository.workspace_id, repository.factory_id)
));

alter policy workspace_repository_profiles_select_membership on public.workspace_repository_profiles
using (exists (
  select 1 from public.github_repositories repository
  where repository.id = workspace_repository_profiles.github_repository_id
    and repository.workspace_id = workspace_repository_profiles.workspace_id
    and internal.can_access_factory(repository.workspace_id, repository.factory_id)
));

alter policy sandbox_capability_checks_select_membership on public.sandbox_capability_checks
using (factory_definition_digest is null and exists (
  select 1 from public.github_repositories repository
  where repository.id = sandbox_capability_checks.github_repository_id
    and repository.workspace_id = sandbox_capability_checks.workspace_id
    and internal.can_access_factory(repository.workspace_id, repository.factory_id)
));

-- 2. OAuth grant reads use the membership helpers -----------------------------
--
-- The previous USING clause admitted a grant when the caller's own
-- workspace_members row in the grant's workspace is human and active, and
-- either is the consenting member or holds owner/admin. workspace_members has
-- at most one row per (workspace_id, user_id), so that row is the one
-- internal.current_workspace_member_id(workspace_id) returns (it applies the
-- same human and active filters and returns null otherwise), and the
-- owner/admin branch is internal.can_manage_workspace(workspace_id) gated by
-- the same active human membership through internal.current_user_workspace_ids().
-- can_manage_workspace() also admits auth.role() = 'service_role', but that
-- branch is unreachable here: the policy applies only to the authenticated
-- role, whose requests carry the authenticated role claim, and the membership
-- conjunct still requires an active human member. Neither helper checks
-- workspaces.deletion_requested_at, and neither did the inline clause.
alter policy factory_oauth_grants_read on public.factory_oauth_grants
using (
  workspace_id in (select internal.current_user_workspace_ids())
  and (
    consenting_member_id = internal.current_workspace_member_id(workspace_id)
    or internal.can_manage_workspace(workspace_id)
  )
);

-- 3. The session detail definer pins an empty search_path ----------------------
--
-- Every relation, type, and function in the body is already schema-qualified
-- (public.*, internal.*, auth.uid()) or lives in pg_catalog, which is always
-- searched, so only the attribute changes and the body stays byte-identical.
alter function internal.get_session_detail_page(text, integer) set search_path = '';
