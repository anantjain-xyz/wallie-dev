import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { CONTINUE_LABEL, type OnboardingStepActionState } from "@/features/onboarding/footer-state";
import { repositoryZeroState } from "@/features/onboarding/github-setup-health";
import type { VerifyChecklistItem } from "@/features/onboarding/runtime-readiness";
import {
  getVerificationRecovery,
  getVerificationRunLabel,
  hasActiveGithubRepositories,
} from "@/features/onboarding/verification-presentation";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

import { repositoryChecklistBlockedReason } from "./repository-checklist-model";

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
  const requestedRepositoryId =
    data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
  // An archived selection counts as none: the step lists the active repositories again.
  const selectedRepositoryId = data.github.repositories.some(
    (repository) => repository.id === requestedRepositoryId && !repository.isArchived,
  )
    ? requestedRepositoryId
    : null;
  const { primaryRepositoryProfile, repositorySetup } = data.setupHealth;
  return blockedOrReady(
    repositoryChecklistBlockedReason({
      commandsSaved:
        primaryRepositoryProfile.configured &&
        primaryRepositoryProfile.repositoryId === selectedRepositoryId,
      skillsStatus: selectedRepositoryId ? repositorySetup.status : null,
    }),
  );
}

function blockedOrReady(reason: string | null) {
  return reason ? blocked(reason) : ready();
}

/** The Pipeline step was reviewed before: setup finished once, or the step is done. */
export function pipelineStepReviewed(data: WorkspaceOnboardingData) {
  const { onboarding } = data;
  return (
    onboarding.status === "completed" ||
    Boolean(onboarding.completedAt) ||
    onboarding.completedSteps.includes("pipeline")
  );
}

/** Names the stages a first-run Continue keeps: "Continue with Plan → Build". */
export function pipelineContinueLabel(
  pipeline: { stages: ReadonlyArray<{ name: string }> } | null,
) {
  const names = pipeline?.stages.map(({ name }) => name.trim()) ?? [];
  if (names.length === 0 || names.some((name) => !name)) return CONTINUE_LABEL;
  return names.length <= 3
    ? `Continue with ${names.join(" → ")}`
    : `Continue with ${names.length} stages`;
}

/**
 * The Pipeline step outside its stage editor, which reports for itself while open. The first
 * run's Continue keeps the saved stages and says which.
 */
export function pipelineStepActionState(data: WorkspaceOnboardingData): OnboardingStepActionState {
  if (pipelineStepReviewed(data) || !data.pipeline) return ready();
  return { continueBlockedReason: null, continueLabel: pipelineContinueLabel(data.pipeline) };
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
    /** A key or token typed into the provider access form but not saved yet. */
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
        ? "Save or clear the credential to continue."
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

/** What the Verify step's primary action is waiting on, if anything. */
export type VerifyStepPending = "finishing" | "refreshing" | "starting" | null;

/**
 * Verify's primary action, in Continue's place: refresh stale results, open the step that
 * fixes the first unpassed check, run the sandbox capability check by submitting `formId`
 * (the step's one code path for starting a check), or finish setup. Labels come from
 * `getVerificationRecovery` and `getVerificationRunLabel`, which the setup-check rows share.
 */
export function verifyStepActionState(
  data: WorkspaceOnboardingData,
  {
    checklist,
    formId,
    needsRefresh,
    onFinish,
    onOpenStep,
    onRefresh,
    pending,
  }: {
    checklist: VerifyChecklistItem[];
    formId: string;
    needsRefresh: boolean;
    onFinish: () => void;
    onOpenStep: (step: WorkspaceOnboardingStep) => void;
    onRefresh: () => void;
    pending: VerifyStepPending;
  },
): OnboardingStepActionState {
  if (!data.canManage) return ready();
  if (needsRefresh) {
    return {
      continueAction: onRefresh,
      continueBlockedReason: null,
      continueLabel: "Refresh checks",
      ...(pending === "refreshing" ? { continuePendingLabel: "Refreshing…" } : {}),
    };
  }
  const firstBlocker = checklist.find((item) => !item.passed);
  const recovery = getVerificationRecovery(data, firstBlocker);
  if (recovery) {
    return {
      continueAction: () => onOpenStep(recovery.step),
      continueBlockedReason: null,
      continueLabel: recovery.action,
    };
  }
  if (firstBlocker) {
    const label = getVerificationRunLabel(data, firstBlocker);
    const running = data.setupHealth.latestSandboxCapabilityCheck?.status === "running";
    return {
      continueBlockedReason: null,
      continueForm: formId,
      continueLabel: label,
      ...(pending === "starting"
        ? { continuePendingLabel: "Starting…" }
        : running
          ? { continuePendingLabel: label }
          : {}),
    };
  }
  // Finished setup with every check passing: the sessions link is the way on.
  if (data.onboarding.status === "completed") return ready();
  return {
    continueAction: onFinish,
    continueBlockedReason: null,
    continueLabel: data.onboarding.completedAt ? "Finish setup" : "Finish and open a session",
    ...(pending === "finishing" ? { continuePendingLabel: "Saving…" } : {}),
  };
}
