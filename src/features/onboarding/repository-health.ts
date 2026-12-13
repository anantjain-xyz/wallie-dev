import type { WorkspaceGitHubData } from "@/features/github/data";
import type { OnboardingSetupHealth } from "@/lib/onboarding/contracts";

export function buildRepositorySetupHealth(
  github: Pick<WorkspaceGitHubData, "primaryProfile" | "repositories">,
  selectedGithubRepositoryId?: string | null,
): Pick<
  OnboardingSetupHealth,
  "primaryRepositoryProfile" | "repositorySetup" | "selectedRepository"
> {
  const primaryProfile = github.primaryProfile;
  const effectiveSelectedRepositoryId =
    selectedGithubRepositoryId ?? primaryProfile?.githubRepositoryId ?? null;
  const selectedRepository = effectiveSelectedRepositoryId
    ? github.repositories.find((repository) => repository.id === effectiveSelectedRepositoryId)
    : null;
  const usableSelectedRepository =
    selectedRepository && !selectedRepository.isArchived ? selectedRepository : null;
  const selectedRepositorySetup = usableSelectedRepository?.onboarding ?? null;
  const primaryProfileMatchesSelected =
    Boolean(usableSelectedRepository) &&
    primaryProfile?.githubRepositoryId === usableSelectedRepository?.id;

  return {
    selectedRepository: {
      configured: Boolean(usableSelectedRepository),
      fullName: usableSelectedRepository?.fullName ?? null,
      repositoryId: usableSelectedRepository?.id ?? null,
      status: usableSelectedRepository ? "ready" : "missing",
    },
    primaryRepositoryProfile: {
      configured: primaryProfileMatchesSelected,
      fullName: primaryProfileMatchesSelected ? (usableSelectedRepository?.fullName ?? null) : null,
      repositoryId: primaryProfileMatchesSelected
        ? (primaryProfile?.githubRepositoryId ?? null)
        : null,
      status: primaryProfileMatchesSelected ? "ready" : "missing",
    },
    repositorySetup: {
      configured: selectedRepositorySetup?.status === "ready",
      repositoryId:
        selectedRepositorySetup?.githubRepositoryId ?? usableSelectedRepository?.id ?? null,
      status: selectedRepositorySetup?.status ?? "placeholder",
    },
  };
}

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
