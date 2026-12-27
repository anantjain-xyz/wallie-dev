-- Migration: resolve_repository_profile_access_once_per_statement
--
-- The second half of 20261227000300, for workspace_repository_profiles. Visible
-- rows do not change. It is a separate migration so that the exclusive locks on
-- the two tables are never held together; see that one for the reason.

set lock_timeout = '5s';

-- Keep the scalar subquery: it stays a primary-key probe per profile. As EXISTS
-- or IN, the planner may hash every tenant's repositories instead.
alter policy workspace_repository_profiles_select_membership on public.workspace_repository_profiles using (
  (
    select repository.factory_id
    from public.github_repositories repository
    where repository.id = workspace_repository_profiles.github_repository_id
      and repository.workspace_id = workspace_repository_profiles.workspace_id
  ) = any ((select internal.current_user_factory_ids())::uuid[])
);
