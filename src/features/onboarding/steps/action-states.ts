import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import { repositoryZeroState } from "@/features/onboarding/github-setup-health";
import { hasActiveGithubRepositories } from "@/features/onboarding/verification-presentation";
import { repositorySetupCanAdvance } from "@/features/repositories/repository-setup-controls";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

/**
 * What each setup step reports to the shared footer. Pure, so the rules are testable
 * without rendering a step; each step reports its own state with these.
 */

function stepResolved(data: WorkspaceOnboardingData, step: WorkspaceOnboardingStep) {
  return (
    data.onboarding.completedSteps.includes(step) || data.onboarding.skippedSteps.includes(step)
  );
}

function ready(): OnboardingStepActionState {
  return { continueBlockedReason: null };
}

function blocked(reason: string): OnboardingStepActionState {
  return { continueBlockedReason: reason };
}

export function githubStepActionState(data: WorkspaceOnboardingData): OnboardingStepActionState {
  const { installation } = data.github;
  if (!installation) return blocked("Install the GitHub App to continue.");
  if (installation.suspended) {
    return blocked("Restore the GitHub App installation to continue.");
  }
  if (!hasActiveGithubRepositories(data.github)) {
    return blocked("Give the GitHub App access to a repository to continue.");
  }
  return ready();
}

export function repositoryStepActionState(
  data: WorkspaceOnboardingData,
): OnboardingStepActionState {
  // With nothing to prepare, the step's own actions lead to GitHub.
  const zeroState = repositoryZeroState(data.github);
  if (zeroState === "no-github") return blocked("Connect GitHub to continue.");
  if (zeroState === "no-repositories") {
    return blocked("Give the GitHub App access to a repository to continue.");
  }
  const selectedRepositoryId =
    data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
  if (!selectedRepositoryId) return blocked("Choose a repository to continue.");
  if (!repositorySetupCanAdvance(data.setupHealth.repositorySetup.status)) {
    return blocked("Prepare Wallie skills to continue.");
  }
  const { primaryRepositoryProfile } = data.setupHealth;
  if (
    !primaryRepositoryProfile.configured ||
    primaryRepositoryProfile.repositoryId !== selectedRepositoryId
  ) {
    return blocked("Save the repository profile to continue.");
  }
  return ready();
}

export function pipelineStepActionState(data: WorkspaceOnboardingData): OnboardingStepActionState {
  const { onboarding, pipeline } = data;
  const reviewed =
    onboarding.status === "completed" ||
    Boolean(onboarding.completedAt) ||
    onboarding.completedSteps.includes("pipeline");
  // First run: the step's own Keep Plan → Build and Save pipeline actions complete it.
  return { continueBlockedReason: null, continueInStep: Boolean(pipeline) && !reviewed };
}

/**
 * The Linear key's check on this visit to the step: `untested` after a save until Linear
 * answers, then `passed` or `failed`. Null when no key was saved or tested on this visit.
 */
export type LinearKeyCheck = "failed" | "passed" | "untested";

/**
 * Linear is done when a key saved on this visit passed its test, or a key was already
 * saved (that survives a reload). Routing uses the workspace defaults, so it isn't needed.
 */
export function linearStepActionState(
  data: WorkspaceOnboardingData,
  keyCheck: LinearKeyCheck | null = null,
): OnboardingStepActionState {
  const keyPresent = data.setupHealth.linearKey.configured || Boolean(data.linearSecret);
  const reason =
    keyCheck === "failed"
      ? "Linear didn’t accept the key. Test it again or replace it to continue."
      : keyCheck === "untested"
        ? "Test the Linear API key to continue."
        : keyCheck === "passed" || keyPresent
          ? null
          : "Save a Linear API key to continue.";
  return { continueBlockedReason: reason, skipLabel: "Skip Linear" };
}

export function sandboxStepActionState(data: WorkspaceOnboardingData): OnboardingStepActionState {
  const sandbox = data.setupHealth.sandboxConnection;
  if (sandbox.connected || stepResolved(data, "sandbox")) return ready();
  if (sandbox.status === "error") return blocked("Fix the sandbox connection to continue.");
  if (sandbox.anyConnected) {
    return blocked("Make a connected provider the workspace default to continue.");
  }
  return blocked("Connect a sandbox provider to continue.");
}

export const SAVE_AND_CONTINUE_LABEL = "Save and continue";

export function runtimeStepActionState(
  data: WorkspaceOnboardingData,
  runtime: {
    canComplete: boolean;
    hasInvalidDrafts: boolean;
    /** An API key typed into the provider-key form but not saved yet. */
    hasUnsavedCredential: boolean;
    hasUnsavedDrafts: boolean;
  },
): OnboardingStepActionState {
  const sandbox = data.setupHealth.sandboxConnection;
  // Edits block Continue even on a finished step: Continue saves them, and only valid
  // settings can be saved. A typed key would otherwise be dropped without a prompt.
  const reason =
    runtime.hasUnsavedDrafts && runtime.hasInvalidDrafts
      ? "Fix the highlighted agent settings to continue."
      : runtime.hasUnsavedCredential
        ? "Save or clear the API key to continue."
        : stepResolved(data, "runtime")
          ? null
          : !sandbox.connected
            ? sandbox.anyConnected
              ? "Make a connected sandbox the workspace default to continue."
              : "Connect a sandbox to continue."
            : runtime.hasInvalidDrafts
              ? "Fix the highlighted agent settings to continue."
              : !runtime.canComplete
                ? "Connect your agent to continue."
                : null;
  return {
    continueBlockedReason: reason,
    ...(runtime.hasUnsavedDrafts ? { continueLabel: SAVE_AND_CONTINUE_LABEL } : {}),
    skipLabel: "Skip agent settings",
  };
}
