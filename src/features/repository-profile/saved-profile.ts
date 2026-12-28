import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

// Settings and onboarding keep these fields in the same shape, so these helpers serve both.
type RepositoryData = Pick<WorkspaceOnboardingData, "github" | "onboarding" | "setupHealth">;
type Repository = RepositoryData["github"]["repositories"][number];

export function selectedRepositoryFromData(data: Omit<RepositoryData, "setupHealth">) {
  const selectedRepositoryId =
    data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
  if (!selectedRepositoryId) return null;
  return (
    data.github.repositories.find((repository) => repository.id === selectedRepositoryId) ?? null
  );
}

export function initialProfileDraft(
  repository: Repository | null,
  primaryProfile: RepositoryProfileState | null,
) {
  if (!repository) return null;
  if (repository.profile) return repository.profile;
  return primaryProfile?.githubRepositoryId === repository.id ? primaryProfile : null;
}

/** The request that saves `draft`; `edited` marks its commands as entered by hand. */
export function saveRepositoryProfileRequest(
  workspaceId: string,
  draft: RepositoryProfileState,
  edited: boolean,
) {
  return fetch(`/api/workspaces/${workspaceId}/repository-profile`, {
    body: JSON.stringify({
      buildCommand: draft.buildCommand,
      envKeySuggestions: draft.envKeySuggestions,
      frameworkHints: draft.frameworkHints,
      githubRepositoryId: draft.githubRepositoryId,
      inferenceConfidence: edited ? "manual" : draft.inferenceConfidence,
      inferenceSources: draft.inferenceSources,
      installCommand: draft.installCommand,
      languageHints: draft.languageHints,
      packageManager: draft.packageManager,
      setupNotes: draft.setupNotes,
      testCommand: draft.testCommand,
    }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

export function applySavedRepositoryProfile<Data extends RepositoryData>(
  current: Data,
  profile: RepositoryProfileState,
  latestSandboxCapabilityCheck: SandboxCapabilityCheckState | null,
): Data {
  const github = {
    ...current.github,
    primaryProfile: profile,
    repositories: current.github.repositories.map((repository) => ({
      ...repository,
      profile:
        repository.id === profile.githubRepositoryId
          ? profile
          : repository.profile
            ? { ...repository.profile, isPrimary: false }
            : null,
    })),
  };

  return {
    ...current,
    github,
    setupHealth: {
      ...current.setupHealth,
      ...buildRepositorySetupHealth(github, current.onboarding.selectedGithubRepositoryId),
      latestSandboxCapabilityCheck,
    },
  };
}
