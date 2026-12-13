import type { GitHubRepositorySummary } from "@/features/github/contracts";
import type { WorkspaceGitHubData, WorkspaceGitHubRepository } from "@/features/github/data";
import { githubDeploymentSetup } from "@/features/github/deployment-setup-copy";
import type { RepositoryOnboardingState } from "@/lib/repo-onboarding/contracts";

/** Re-syncs the workspace's repositories from its GitHub App installation. */
export function requestGitHubRepositoryRefresh(workspaceId: string) {
  return fetch("/api/github/refresh-repositories", {
    body: JSON.stringify({ workspaceId }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

export const githubRepositoryRefreshErrorText =
  "Couldn’t refresh repositories. Check the GitHub installation and try again.";

export const githubRepositoryRefreshSafeError = {
  messages: {
    missing_config: githubDeploymentSetup,
    "Install the GitHub App for this workspace before refreshing repositories.":
      "Install the GitHub App before refreshing repositories.",
  },
};

function defaultOnboarding(repositoryId: string): RepositoryOnboardingState {
  return {
    conflictReport: [],
    githubRepositoryId: repositoryId,
    installedSkillHash: null,
    installedSkillVersion: null,
    lastError: null,
    setupBranchName: null,
    setupPrNumber: null,
    setupPrUrl: null,
    status: "not_set_up",
    updatedAt: null,
  };
}

export function mergeRefreshedRepositories(
  refreshedRepositories: readonly GitHubRepositorySummary[],
  currentRepositories: readonly WorkspaceGitHubRepository[],
): WorkspaceGitHubRepository[] {
  return refreshedRepositories.map((repository) => {
    const current = currentRepositories.find((candidate) => candidate.id === repository.id);
    return {
      ...repository,
      onboarding: current?.onboarding ?? defaultOnboarding(repository.id),
      profile: current?.profile ?? null,
    };
  });
}

export function primaryProfileForRepositories(
  github: Pick<WorkspaceGitHubData, "primaryProfile">,
  repositories: readonly WorkspaceGitHubRepository[],
): WorkspaceGitHubData["primaryProfile"] {
  if (!github.primaryProfile) return null;
  return (
    repositories.find((repository) => repository.id === github.primaryProfile?.githubRepositoryId)
      ?.profile ?? null
  );
}
