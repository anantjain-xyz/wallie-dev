import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import type { StatusValue } from "@/components/ui/status";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import {
  resolveAgentConfigValue,
  type RuntimeReadiness,
  type VerifyChecklistItem,
  type VerifyChecklistStatusTone,
} from "@/features/onboarding/runtime-readiness";
import {
  getSetupVerificationChecklist,
  getVerificationRecovery,
  getVerificationRunLabel,
} from "@/features/onboarding/verification-presentation";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

/**
 * Row model for the Verify step's setup checks. It reads the existing verification checklist
 * (`getSetupVerificationChecklist`) and adds what a table row needs: one of six statuses, the
 * checks a row is waiting on, and the action that fixes it. It leaves the checklist's own
 * `statusLabel` strings alone: the page client and the step header still branch on them.
 */

export type SetupCheckId = VerifyChecklistItem["id"];

export type SetupCheckStatus =
  | "checking"
  | "done"
  | "failed"
  | "needs-action"
  | "skipped"
  | "waiting";

export const SETUP_CHECK_STATUS_LABELS = {
  checking: "Checking",
  done: "Done",
  failed: "Failed",
  "needs-action": "Needs action",
  skipped: "Skipped",
  waiting: "Waiting",
} as const satisfies Record<SetupCheckStatus, string>;

export const SETUP_CHECK_STATUS_TONES = {
  checking: "accent",
  done: "success",
  failed: "danger",
  "needs-action": "warning",
  skipped: "neutral",
  waiting: "neutral",
} as const satisfies Record<SetupCheckStatus, VerifyChecklistStatusTone>;

/** The shared `<Status>` value for each row status; pass `statusLabel` as its label. */
export const SETUP_CHECK_STATUS_VALUES = {
  checking: "running",
  done: "complete",
  failed: "failed",
  "needs-action": "needs_attention",
  skipped: "skipped",
  waiting: "upcoming",
} as const satisfies Record<SetupCheckStatus, StatusValue>;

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

export type SetupCheckAction =
  | {
      /** Go to the onboarding step that fixes this check. */
      kind: "open-step";
      label: string;
      step: WorkspaceOnboardingStep;
    }
  | {
      /** Run the sandbox capability check from the Verify step. */
      kind: "run-verification";
      label: string;
      step: "verify";
    };

export type SetupCheckRow = {
  /** What to do next. Null when the row is done, skipped, checking, or waiting on another row. */
  action: SetupCheckAction | null;
  description: string;
  id: SetupCheckId;
  /** The checklist item this row came from, with its original `statusLabel`. */
  item: VerifyChecklistItem;
  label: string;
  status: SetupCheckStatus;
  statusLabel: (typeof SETUP_CHECK_STATUS_LABELS)[SetupCheckStatus];
  statusTone: VerifyChecklistStatusTone;
  statusValue: StatusValue;
  /** The onboarding step this check belongs to. */
  step: WorkspaceOnboardingStep;
  /** Unpassed checks this row waits on, in checklist order. Empty unless `status` is `waiting`. */
  waitingOn: SetupCheckId[];
};

/** What `SetupCheckTable` reads from a row. Agent-step rows use runtime requirement ids. */
export type SetupCheckTableRow = Pick<
  SetupCheckRow,
  "action" | "description" | "label" | "status" | "statusLabel" | "statusValue" | "waitingOn"
> & { id: string };

export type SetupCheckRowsOptions = {
  /** The checklist to read; defaults to `getSetupVerificationChecklist(data)`. */
  checklist?: VerifyChecklistItem[];
  /** True while the request that starts a capability check is in flight. */
  verificationStarting?: boolean;
};

/**
 * Description copy for a checklist item. Done rows name the current repository, agent and sandbox,
 * the facts the Verify step used to show in a separate "Current setup" summary.
 */
export function describeSetupCheck(item: VerifyChecklistItem, data: WorkspaceOnboardingData) {
  const { setupHealth } = data;
  if (item.id === "repository-setup" && item.passed && setupHealth.selectedRepository.fullName) {
    return `Wallie skills are ready in ${setupHealth.selectedRepository.fullName}.`;
  }
  if (
    item.id === "repository-setup" &&
    !item.passed &&
    setupHealth.repositorySetup.status === "pr_open"
  ) {
    return "The repository’s setup pull request is still open. Merge it before verifying.";
  }
  if (item.id === "linear") {
    if (!item.passed) return "Connect and test Linear, or choose Skip Linear to use prompts.";
    return linearConnected(data)
      ? "Linear key and status routing are saved."
      : "Linear isn’t connected. You can start from a prompt.";
  }
  if (item.id === "runtime" && item.passed) {
    const provider = resolveAgentConfigValue("agent_provider", data.agentConfig);
    const model = resolveAgentConfigValue("agent_model", data.agentConfig);
    const providerLabel =
      typeof provider === "string" && Object.hasOwn(AGENT_PROVIDER_LABELS, provider)
        ? AGENT_PROVIDER_LABELS[provider as AgentProvider]
        : provider;
    return `${providerLabel} · ${model}${setupHealth.agentConfig.configured ? "" : " (defaults)"}`;
  }
  if (item.id === "runtime" && !item.passed)
    return "Save or skip agent settings. Agent access is checked separately.";
  if (item.id === "pipeline" && item.passed && setupHealth.defaultPipeline.configured) {
    const count = setupHealth.defaultPipeline.stageCount;
    return `${count} saved ${count === 1 ? "stage" : "stages"}.`;
  }
  return item.detail;
}

function linearConnected(data: WorkspaceOnboardingData) {
  // Routing always has the workspace's default row, so the key is what connects Linear.
  return data.setupHealth.linearKey.configured;
}

function isSkipped(item: VerifyChecklistItem, data: WorkspaceOnboardingData) {
  if (item.id === "linear") return !linearConnected(data);
  if (item.id === "runtime") {
    const { completedSteps, skippedSteps } = data.onboarding;
    return skippedSteps.includes("runtime") && !completedSteps.includes("runtime");
  }
  return false;
}

function isFailed(item: VerifyChecklistItem, data: WorkspaceOnboardingData) {
  if (item.id === "sandbox") return item.statusLabel === "Failed";
  if (item.id === "sandbox-connection")
    return data.setupHealth.sandboxConnection.status === "error";
  if (item.id === "repository-setup") return data.setupHealth.repositorySetup.status === "error";
  return false;
}

function rowStatus(
  item: VerifyChecklistItem,
  data: WorkspaceOnboardingData,
  waitingOn: SetupCheckId[],
  verificationStarting: boolean,
): SetupCheckStatus {
  if (item.passed) return isSkipped(item, data) ? "skipped" : "done";
  if (waitingOn.length) return "waiting";
  if (
    item.id === "sandbox" &&
    (verificationStarting ||
      item.statusLabel === "Running" ||
      data.setupHealth.latestSandboxCapabilityCheck?.status === "running")
  ) {
    return "checking";
  }
  return isFailed(item, data) ? "failed" : "needs-action";
}

function rowDescription(
  item: VerifyChecklistItem,
  data: WorkspaceOnboardingData,
  status: SetupCheckStatus,
) {
  if (status === "checking" && item.statusLabel !== "Running") {
    // A check that's starting, or one still running against an earlier setup.
    return data.setupHealth.latestSandboxCapabilityCheck?.status === "running"
      ? "The previous check is still running. Verify again when it finishes."
      : "Checking the repository, agent, and sandbox.";
  }
  return describeSetupCheck(item, data);
}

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

/**
 * The action that fixes one unpassed check. It comes from the same sources as the Verify step's
 * main button: `getVerificationRecovery` names the step to open, and `getVerificationRunLabel`
 * names the capability check run when no step needs to be opened.
 */
export function getSetupCheckAction(
  data: WorkspaceOnboardingData,
  item: VerifyChecklistItem,
): SetupCheckAction | null {
  if (item.passed) return null;
  const recovery = getVerificationRecovery(data, item);
  if (recovery) return { kind: "open-step", label: recovery.action, step: recovery.step };
  if (item.id !== "sandbox") return null;
  return { kind: "run-verification", label: getVerificationRunLabel(data, item), step: "verify" };
}

export function buildSetupCheckRows(
  data: WorkspaceOnboardingData,
  options: SetupCheckRowsOptions = {},
): SetupCheckRow[] {
  const checklist = options.checklist ?? getSetupVerificationChecklist(data);
  const unpassed = new Set(checklist.filter((item) => !item.passed).map((item) => item.id));

  return checklist.map((item) => {
    const dependencies: readonly SetupCheckId[] = SETUP_CHECK_DEPENDENCIES[item.id];
    const waitingOn = item.passed
      ? []
      : checklist
          .filter((other) => dependencies.includes(other.id) && unpassed.has(other.id))
          .map((other) => other.id);
    const status = rowStatus(item, data, waitingOn, options.verificationStarting ?? false);
    const actionable = status === "needs-action" || status === "failed";

    return {
      action: actionable ? getSetupCheckAction(data, item) : null,
      description: rowDescription(item, data, status),
      id: item.id,
      item,
      label: SETUP_CHECK_LABELS[item.id],
      status,
      statusLabel: SETUP_CHECK_STATUS_LABELS[status],
      statusTone: SETUP_CHECK_STATUS_TONES[status],
      statusValue: SETUP_CHECK_STATUS_VALUES[status],
      step: item.step,
      waitingOn,
    };
  });
}

/**
 * The Agent step's checks: one row per requirement of the agent being configured (read from its
 * unsaved settings, so the rows follow the provider cards), then the sandbox the agent runs in.
 * The Agent step is where its own rows get fixed, so only rows owned by another step carry an
 * action, and that action is the one the Verify table shows for that step.
 */
export function buildAgentCheckRows(
  data: WorkspaceOnboardingData,
  readiness: Pick<RuntimeReadiness, "requirements">,
): SetupCheckTableRow[] {
  const setupRows = buildSetupCheckRows(data);
  const requirementRows = readiness.requirements.map((requirement): SetupCheckTableRow => {
    const status: SetupCheckStatus = requirement.passed ? "done" : "needs-action";
    const action =
      requirement.passed || requirement.step === "runtime"
        ? null
        : (setupRows.find((row) => row.step === requirement.step && row.action)?.action ?? null);
    return {
      action,
      description: requirement.detail,
      id: requirement.id,
      label: requirement.label,
      status,
      statusLabel: SETUP_CHECK_STATUS_LABELS[status],
      statusValue: SETUP_CHECK_STATUS_VALUES[status],
      waitingOn: [],
    };
  });
  const sandboxRow = setupRows.find((row) => row.id === "sandbox-connection");
  return sandboxRow ? [...requirementRows, sandboxRow] : requirementRows;
}
