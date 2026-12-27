-- Migration: resolve_repository_access_once_per_statement
--
-- The SELECT policies on github_repositories and workspace_repository_profiles
-- called internal.can_access_factory for every row they checked, so listing the
-- 3,000 repositories of a large GitHub organization made thousands of helper
-- calls. Like sessions and agent_runs since 20261226190100, both policies now
-- compare the row with the caller's factories, which Postgres resolves once per
-- statement. The next migration does the same for workspace_repository_profiles.
--
-- Visible rows do not change.
--
-- The change needs an exclusive lock. While it waits for running queries, new
-- reads of the table wait too, for at most the lock timeout. Each table has its
-- own migration, so neither lock is held while waiting for the other: a profile
-- save, which locks profiles and then repositories, cannot deadlock with them.

set lock_timeout = '5s';

-- factory_id alone identifies the workspace: (workspace_id, factory_id) is a
-- foreign key to factories, and factories.id is its primary key.
alter policy github_repositories_select_membership on public.github_repositories using (
  factory_id = any ((select internal.current_user_factory_ids())::uuid[])
);
