import type {
  OnboardingSetupHealth,
  WorkspaceOnboardingConflictResponse,
  WorkspaceOnboardingMutationDelta,
  WorkspaceOnboardingState,
} from "@/lib/onboarding/contracts";

type OnboardingMutationData = {
  onboarding: WorkspaceOnboardingState;
  setupHealth: OnboardingSetupHealth;
};

export function reduceOnboardingMutationData<T extends OnboardingMutationData>(
  currentData: T,
  response: WorkspaceOnboardingMutationDelta | WorkspaceOnboardingConflictResponse,
): T {
  const delta = response.kind === "onboarding-conflict" ? response.authoritative : response;
  return {
    ...currentData,
    onboarding: { ...currentData.onboarding, ...delta.onboarding, updatedAt: delta.updatedAt },
    setupHealth: { ...currentData.setupHealth, ...delta.setupHealth },
  };
}
