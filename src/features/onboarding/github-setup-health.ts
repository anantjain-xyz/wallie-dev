import type { WorkspaceGitHubData } from "@/features/github/data";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import type { OnboardingSetupHealth } from "@/lib/onboarding/contracts";

// Onboarding-only GitHub helpers. Kept apart from repository-health.ts, which the
// workspace settings routes also bundle.

/**
 * Applies a changed GitHub connection (install, refresh) to the setup health the
 * onboarding shell derives its step gates from.
 */
export function applyGitHubSetupHealth(
  health: OnboardingSetupHealth,
  github: WorkspaceGitHubData,
  selectedGithubRepositoryId: string | null,
): OnboardingSetupHealth {
  return {
    ...health,
    githubInstallation: {
      connected: Boolean(github.installation && !github.installation.suspended),
      installationId: github.installation?.installationId ?? null,
      status: github.installation ? "present" : "missing",
      suspended: github.installation?.suspended ?? null,
      targetName: github.installation?.targetName ?? null,
      updatedAt: github.installation?.updatedAt ?? null,
    },
    ...buildRepositorySetupHealth(github, selectedGithubRepositoryId),
  };
}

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
