-- Migration: resolve_repository_access_once_per_statement
--
-- The SELECT policies on github_repositories and workspace_repository_profiles
-- called internal.can_access_factory for every row they checked, so listing the
-- 3,000 repositories of a large GitHub organization made thousands of helper
-- calls. Like sessions and agent_runs since 20261226190100, both policies now
-- compare the row with the caller's factories, which Postgres resolves once per
-- statement.
--
-- Visible rows do not change.
--
-- Both policy changes need an exclusive lock, held until commit. While one waits
-- for running queries, new reads of that table wait too, for at most the lock
-- timeout.

set lock_timeout = '5s';

-- factory_id alone identifies the workspace: (workspace_id, factory_id) is a
-- foreign key to factories, and factories.id is its primary key.
alter policy github_repositories_select_membership on public.github_repositories using (
  factory_id = any ((select internal.current_user_factory_ids())::uuid[])
);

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
