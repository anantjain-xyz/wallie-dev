import type { SetupCheckStatus } from "@/components/shared/setup-check-table";
import {
  linearConnected,
  type VerifyChecklistItem,
  type VerifyChecklistStatusTone,
} from "@/features/onboarding/runtime-readiness";
import type { OnboardingSetupHealth, WorkspaceOnboardingState } from "@/lib/onboarding/contracts";

/**
 * How a verify-checklist item reads as a setup-check row: its name, its status and the checks it
 * waits on. Onboarding's Verify step and Settings → Verify setup both build their rows from here,
 * so the two tables agree on what Done, Skipped, Waiting and Failed mean. It stays free of
 * onboarding page code so the workspace settings bundle can load it.
 */

export type SetupCheckId = VerifyChecklistItem["id"];

/** What the status rules read: setup health and onboarding's step progress. */
export type SetupCheckStatusContext = {
  onboarding: Pick<WorkspaceOnboardingState, "completedSteps" | "skippedSteps">;
  setupHealth: OnboardingSetupHealth;
};

export const SETUP_CHECK_STATUS_TONES = {
  checking: "accent",
  done: "success",
  failed: "danger",
  "needs-action": "warning",
  skipped: "neutral",
  waiting: "neutral",
} as const satisfies Record<SetupCheckStatus, VerifyChecklistStatusTone>;

/**
 * Row names. Provider-neutral on purpose: the connected provider is a fact for the description,
 * not part of the check's name.
 */
export const SETUP_CHECK_LABELS = {
  github: "GitHub",
  "repository-profile": "Repository profile",
  "repository-setup": "Repository setup",
  pipeline: "Pipeline",
  linear: "Linear (optional)",
  runtime: "Agent settings",
  "provider-credentials": "Agent access",
  "sandbox-connection": "Sandbox",
  sandbox: "Sandbox check",
} as const satisfies Record<SetupCheckId, string>;

const setupChecksBeforeSandboxCheck = [
  "github",
  "repository-profile",
  "repository-setup",
  "pipeline",
  "linear",
  "runtime",
  "provider-credentials",
  "sandbox-connection",
] as const satisfies readonly Exclude<SetupCheckId, "sandbox">[];

/**
 * Which checks must pass before a check can be acted on. Repository rows need GitHub; the sandbox
 * capability check runs against everything else, so it waits on every other check.
 */
export const SETUP_CHECK_DEPENDENCIES = {
  github: [],
  "repository-profile": ["github"],
  "repository-setup": ["github"],
  pipeline: [],
  linear: [],
  runtime: [],
  "provider-credentials": [],
  "sandbox-connection": [],
  sandbox: setupChecksBeforeSandboxCheck,
} as const satisfies Record<SetupCheckId, readonly SetupCheckId[]>;

/** "Waiting on GitHub", "Waiting on GitHub and Sandbox", "Waiting on GitHub, Pipeline, and Sandbox". */
export function describeSetupCheckWaiting(waitingOn: readonly SetupCheckId[]) {
  const labels = waitingOn.map((id) => SETUP_CHECK_LABELS[id]);
  if (labels.length === 0) return null;
  const list =
    labels.length <= 2
      ? labels.join(" and ")
      : `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
  return `Waiting on ${list}`;
}

/** The unpassed checks in `checklist` that `item` waits on, in checklist order. */
export function setupCheckWaitingOn(
  item: VerifyChecklistItem,
  checklist: readonly VerifyChecklistItem[],
): SetupCheckId[] {
  if (item.passed) return [];
  const dependencies: readonly SetupCheckId[] = SETUP_CHECK_DEPENDENCIES[item.id];
  return checklist
    .filter((other) => !other.passed && dependencies.includes(other.id))
    .map((other) => other.id);
}

/** A passed check that is optional and was left out: Linear without a key, skipped agent settings. */
function isSkipped(item: VerifyChecklistItem, context: SetupCheckStatusContext) {
  if (item.id === "linear") return !linearConnected(context.setupHealth);
  if (item.id === "runtime") {
    const { completedSteps, skippedSteps } = context.onboarding;
    return skippedSteps.includes("runtime") && !completedSteps.includes("runtime");
  }
  return false;
}

function isFailed(item: VerifyChecklistItem, health: OnboardingSetupHealth) {
  if (item.id === "sandbox") return item.statusLabel === "Failed";
  if (item.id === "sandbox-connection") return health.sandboxConnection.status === "error";
  if (item.id === "repository-setup") return health.repositorySetup.status === "error";
  return false;
}

export function setupCheckStatus(
  item: VerifyChecklistItem,
  context: SetupCheckStatusContext,
  waitingOn: readonly SetupCheckId[],
  verificationStarting = false,
): SetupCheckStatus {
  if (item.passed) return isSkipped(item, context) ? "skipped" : "done";
  if (waitingOn.length) return "waiting";
  if (
    item.id === "sandbox" &&
    (verificationStarting ||
      item.statusLabel === "Running" ||
      context.setupHealth.latestSandboxCapabilityCheck?.status === "running")
  ) {
    return "checking";
  }
  return isFailed(item, context.setupHealth) ? "failed" : "needs-action";
}
