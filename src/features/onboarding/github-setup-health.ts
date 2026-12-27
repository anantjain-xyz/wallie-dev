import type { WorkspaceGitHubData } from "@/features/github/data";

// Onboarding-only GitHub helpers. Kept apart from repository-health.ts, which the
// workspace settings routes also bundle.

/**
 * Why the Repository step has nothing to prepare: no GitHub App installation yet, or an
 * installation that can't see any active repository. Null once a repository is listed.
 */
export type RepositoryZeroState = "no-github" | "no-repositories";

export function repositoryZeroState(
  github: Pick<WorkspaceGitHubData, "installation" | "repositories">,
): RepositoryZeroState | null {
  if (github.repositories.some((repository) => !repository.isArchived)) return null;
  return github.installation ? "no-repositories" : "no-github";
}
