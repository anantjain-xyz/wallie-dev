import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { sandboxCheckCredentialExpired } from "@/features/onboarding/check-presentation";
import { onboardingStepIndex } from "@/features/onboarding/flow";
import {
  buildVerifyChecklist,
  type VerifyChecklistItem,
} from "@/features/onboarding/runtime-readiness";
import type { RuntimeCompletionState } from "@/features/onboarding/steps/types";
import { workspaceActionError } from "@/features/settings/workspace-action-error";

const noActiveRepositories =
  "No active repositories are available. Grant access in GitHub, then refresh repositories here.";

export const onboardingProgressConflict =
  "Setup changed elsewhere, so the latest saved progress is shown.";

export function onboardingWorkspaceActionError(status: number, body: unknown) {
  const message = workspaceActionError(status, body);
  if (status === 401 && message) return "You’re not signed in. Sign in to continue setup.";
  if (status === 403 && message === "Only workspace owners and admins can do this.") {
    return "Only a workspace owner or admin can make this change.";
  }
  const serverError = body && typeof body === "object" && "error" in body ? body.error : null;
  if (status === 404 && serverError === "Repository not found.") {
    return "This repository isn’t available. Choose another repository.";
  }
  if (status === 400 && serverError === "Archived repositories cannot be selected.") {
    return "Choose an active repository. Archived repositories can’t be used for setup.";
  }
  return message;
}
export function hasActiveGithubRepositories(github: WorkspaceOnboardingData["github"]) {
  return github.repositories.some((repository) => !repository.isArchived);
}

function hasNewerAgentCredential(health: WorkspaceOnboardingData["setupHealth"]) {
  const check = health.latestSandboxCapabilityCheck;
  if (!check || !sandboxCheckCredentialExpired(check)) return false;
  const credential =
    check.agentProvider === "codex" ? health.codexConnection : health.cursorConnection;
  return Boolean(
    credential?.connected &&
    credential.updatedAt &&
    Date.parse(credential.updatedAt) > Date.parse(check.checkedAt),
  );
}

export function getSetupVerificationChecklist(
  data: WorkspaceOnboardingData,
  serverBlockerIds: string[] = [],
) {
  return buildVerifyChecklist({
    agentConfig: data.agentConfig,
    health: data.setupHealth,
    onboarding: data.onboarding,
  })
    .map((item): VerifyChecklistItem => {
      if (item.passed && serverBlockerIds.includes(item.id)) {
        return {
          ...item,
          detail:
            "This check didn’t pass when you tried to finish setup. Refresh checks for the latest details.",
          passed: false,
          statusLabel: "Blocked",
          statusTone: "warning",
        };
      }
      if (item.id === "github") {
        if (!item.passed) {
          return { ...item, detail: githubSetupBlocker(data.github) ?? item.detail };
        }
        if (!hasActiveGithubRepositories(data.github)) {
          return {
            ...item,
            detail: noActiveRepositories,
            label: "GitHub repository access",
            passed: false,
          };
        }
      }
      if (item.id === "pipeline" && !data.setupHealth.defaultPipeline.configured) {
        return {
          ...item,
          detail: data.pipeline
            ? "The current default pipeline has no stages."
            : "This workspace has no default pipeline.",
          label: "Current default pipeline",
          passed: false,
          statusLabel: "Missing",
          statusTone: "warning",
        };
      }
      if (
        item.id === "sandbox" &&
        item.statusLabel === "Failed" &&
        hasNewerAgentCredential(data.setupHealth)
      ) {
        return {
          ...item,
          detail: "The saved agent credential changed after this check. Run verification again.",
        };
      }
      return item;
    })
    .sort((a, b) => onboardingStepIndex(a.step) - onboardingStepIndex(b.step));
}

const verificationRecovery = {
  github: {
    action: "Go to GitHub setup",
    handoff: "restore GitHub access",
    title: "GitHub access needed",
  },
  "repository-profile": {
    action: "Open repository setup",
    handoff: "save the selected repository’s profile",
    title: "Repository profile needed",
  },
  "repository-setup": {
    action: "Open repository setup",
    handoff: "finish preparing the selected repository",
    title: "Repository setup isn’t ready",
  },
  pipeline: {
    action: "Review pipeline",
    handoff: "review the pipeline",
    title: "Pipeline review needed",
  },
  linear: {
    action: "Go to Linear setup",
    handoff: "connect or skip Linear",
    title: "Choose whether to connect Linear",
  },
  runtime: {
    action: "Review agent settings",
    handoff: "save or skip agent settings",
    title: "Agent settings need review",
  },
  "provider-credentials": {
    action: "Review agent access",
    handoff: "verify setup using their own connected agent",
    title: "Agent access isn’t ready",
  },
  "sandbox-connection": {
    action: "Review sandbox connection",
    handoff: "fix the sandbox connection",
    title: "Sandbox connection needed",
  },
} satisfies Record<
  Exclude<VerifyChecklistItem["id"], "sandbox">,
  { action: string; handoff: string; title: string }
>;

export function getVerificationRecovery(
  data: WorkspaceOnboardingData,
  blocker: VerifyChecklistItem | undefined,
) {
  if (!blocker) return null;
  if (blocker.id === "sandbox") {
    const check = data.setupHealth.latestSandboxCapabilityCheck;
    if (blocker.statusLabel !== "Failed" || !check || !sandboxCheckCredentialExpired(check)) {
      return null;
    }
    if (hasNewerAgentCredential(data.setupHealth)) return null;
    return { ...verificationRecovery["provider-credentials"], step: "runtime" as const };
  }
  if (blocker.id === "pipeline" && !data.setupHealth.defaultPipeline.configured) {
    return {
      action: "Open pipeline step",
      handoff: data.pipeline
        ? "add at least one stage to the default pipeline"
        : "contact Wallie support to restore the default pipeline",
      step: blocker.step,
      title: "Default pipeline unavailable",
    };
  }
  return { ...verificationRecovery[blocker.id], step: blocker.step };
}

/**
 * The label of the action that runs the sandbox capability check when no recovery step applies
 * (`getVerificationRecovery` returned null). The Verify step's main button and the setup-check
 * rows both read it, so they always name the same action.
 */
export function getVerificationRunLabel(
  data: WorkspaceOnboardingData,
  blocker: VerifyChecklistItem | undefined,
) {
  const check = data.setupHealth.latestSandboxCapabilityCheck;
  if (check?.status === "running") return "Checking…";
  if (blocker?.statusLabel === "Failed") return "Retry verification";
  return check ? "Verify again" : "Verify setup";
}

export function githubSetupBlocker(github: WorkspaceOnboardingData["github"]) {
  if (!github.installation) {
    return github.missingAppKeys.length
      ? githubDeploymentSetup
      : "Install the GitHub App and grant access to at least one repository.";
  }
  if (github.installation.suspended) {
    return "This GitHub App installation is suspended. Ask a GitHub account owner to restore it, then refresh repositories.";
  }
  if (!hasActiveGithubRepositories(github)) return noActiveRepositories;
  return null;
}

export function repositoryStepBlocker(data: WorkspaceOnboardingData) {
  const { primaryRepositoryProfile, selectedRepository, repositorySetup } = data.setupHealth;
  if (repositorySetup.status === "pr_open") {
    return "The setup pull request is open. Merge it before verifying this repository.";
  }
  if (!hasActiveGithubRepositories(data.github)) return null;
  if (!selectedRepository.configured) {
    return "Choose a repository, prepare Wallie skills, and save its profile.";
  }
  if (repositorySetup.status === "conflict") {
    return `Review the skill conflicts for ${selectedRepository.fullName} before preparing the repository.`;
  }
  if (repositorySetup.status === "error") {
    return `Wallie couldn’t prepare ${selectedRepository.fullName}. Review its setup pull request or check GitHub access before trying again.`;
  }
  if (repositorySetup.status !== "ready") {
    return `Prepare Wallie skills for ${selectedRepository.fullName} before verifying setup.`;
  }
  if (!primaryRepositoryProfile.configured) {
    return `Analyze and save a repository profile for ${selectedRepository.fullName}.`;
  }
  return null;
}

export function executionStepBlocker(
  step: "sandbox" | "runtime",
  runtime: RuntimeCompletionState,
  checklist: VerifyChecklistItem[],
  sandboxConnection: WorkspaceOnboardingData["setupHealth"]["sandboxConnection"],
) {
  const sandbox = checklist.find((item) => item.id === "sandbox-connection" && !item.passed);
  // The Sandbox step itself is where a missing connection gets fixed: only call out a saved
  // connection that needs attention, or one that is connected but not the workspace default.
  if (step === "sandbox") {
    return sandbox && (sandboxConnection.status === "error" || sandboxConnection.anyConnected)
      ? sandbox.detail
      : null;
  }
  if (sandbox) return sandbox.detail;
  if (runtime.hasInvalidDrafts) return "Fix the highlighted agent settings before saving.";
  if (runtime.hasUnsavedDrafts) return "Save your agent settings before continuing.";
  return runtime.readiness.requirements.find((requirement) => !requirement.passed)?.detail ?? null;
}
import { githubDeploymentSetup } from "@/features/github/deployment-setup-copy";
