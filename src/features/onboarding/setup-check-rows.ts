import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import {
  SETUP_CHECK_STATUS_LABELS,
  SETUP_CHECK_STATUS_VALUES,
  type SetupCheckStatus,
  type SetupCheckTableBaseRow,
} from "@/components/shared/setup-check-table";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import {
  linearConnected,
  resolveAgentConfigValue,
  type RuntimeReadiness,
  type VerifyChecklistItem,
  type VerifyChecklistStatusTone,
} from "@/features/onboarding/runtime-readiness";
import {
  SETUP_CHECK_LABELS,
  SETUP_CHECK_STATUS_TONES,
  setupCheckStatus,
  setupCheckWaitingOn,
  type SetupCheckId,
} from "@/features/onboarding/setup-check-status";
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
  statusValue: SetupCheckTableBaseRow["statusValue"];
  /** The onboarding step this check belongs to. */
  step: WorkspaceOnboardingStep;
  /** Unpassed checks this row waits on, in checklist order. Empty unless `status` is `waiting`. */
  waitingOn: SetupCheckId[];
};

/** What `SetupCheckTable` reads from a row. Agent-step rows use runtime requirement ids. */
export type SetupCheckTableRow = SetupCheckTableBaseRow &
  Pick<SetupCheckRow, "action" | "waitingOn">;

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
    return linearConnected(data.setupHealth)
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

  return checklist.map((item) => {
    const waitingOn = setupCheckWaitingOn(item, checklist);
    const status = setupCheckStatus(item, data, waitingOn, options.verificationStarting ?? false);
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
