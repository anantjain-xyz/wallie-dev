import type { FactoryAutomationDefinition } from "@/lib/factory-automations/contracts";
import type { AutomationSetupOptions } from "@/lib/factory-automations/operator-contracts";

import {
  automationPullRequestActionLabel,
  automationScheduleLabel,
  automationTriggerLabels,
} from "./automation-labels";

/** One setting that differs; `before`/`after` are null when the page cannot name the value. */
export type AutomationSettingChange = {
  label: string;
  before: string | null;
  after: string | null;
};

type Names = Pick<AutomationSetupOptions, "repositories" | "workflows"> | null;

function count(values: readonly string[], noun: string) {
  return values.length
    ? `${values.length} ${noun}${values.length === 1 ? "" : "s"}`
    : `Any ${noun}`;
}

function target(definition: FactoryAutomationDefinition, names: Names) {
  const { target } = definition;
  if (target.kind === "agent") return "Agent";
  const workflow = names?.workflows.find(
    ({ id, activationId }) =>
      id === target.workflowId && activationId === target.workflowActivationId,
  );
  return workflow ? `Workflow: ${workflow.name}` : "Workflow";
}

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The settings that differ between the published revision and the saved
 * draft. Compares saved revisions only, never unsaved edits, so it describes
 * exactly what publishing changes.
 */
export function automationSettingChanges(
  published: FactoryAutomationDefinition,
  draft: FactoryAutomationDefinition,
  names: Names = null,
): AutomationSettingChange[] {
  const changes: AutomationSettingChange[] = [];
  const add = (label: string, before: string | null, after: string | null) =>
    changes.push({ label, before, after });

  if (published.name !== draft.name) add("Automation name", published.name, draft.name);
  if (published.trigger.kind !== draft.trigger.kind) {
    add(
      "Trigger",
      automationTriggerLabels[published.trigger.kind],
      automationTriggerLabels[draft.trigger.kind],
    );
  } else if (published.trigger.kind === "schedule" && draft.trigger.kind === "schedule") {
    if (published.trigger.cron !== draft.trigger.cron) {
      add(
        "Schedule",
        automationScheduleLabel(published.trigger.cron),
        automationScheduleLabel(draft.trigger.cron),
      );
    }
    if (published.trigger.timeZone !== draft.trigger.timeZone) {
      add("Time zone", published.trigger.timeZone, draft.trigger.timeZone);
    }
  } else if (published.trigger.kind === "pull-request" && draft.trigger.kind === "pull-request") {
    const before = published.trigger.repositoryId;
    const after = draft.trigger.repositoryId;
    if (before !== after) {
      const name = (id: string) => names?.repositories.find((entry) => entry.id === id)?.name;
      add("Trigger repository", name(before) ?? null, name(after) ?? null);
    }
  }

  if (published.trigger.kind === draft.trigger.kind) {
    const before = published.filters;
    const after = draft.filters;
    if ("actions" in before && "actions" in after) {
      if (!same(before.actions, after.actions)) {
        const label = (actions: readonly string[]) =>
          actions.map(automationPullRequestActionLabel).join(", ") || "Any action";
        add("Pull request actions", label(before.actions), label(after.actions));
      }
      if (!same(before.baseBranches, after.baseBranches)) {
        const label = (branches: readonly string[]) => branches.join(", ") || "Any branch";
        add("Base branches", label(before.baseBranches), label(after.baseBranches));
      }
    }
    if ("stateIds" in before && "stateIds" in after) {
      for (const [key, noun, label] of [
        ["stateIds", "state", "Linear states"],
        ["teamIds", "team", "Linear teams"],
        ["projectIds", "project", "Linear projects"],
      ] as const) {
        if (!same(before[key], after[key])) {
          add(label, count(before[key], noun), count(after[key], noun));
        }
      }
    }
  }

  const beforeTarget = target(published, names);
  const afterTarget = target(draft, names);
  if (!same(published.target, draft.target)) {
    add("Agent or workflow", beforeTarget, afterTarget === beforeTarget ? null : afterTarget);
  }
  if (published.executionGrant.version !== draft.executionGrant.version) {
    add(
      "Execution grant",
      `Version ${published.executionGrant.version}`,
      `Version ${draft.executionGrant.version}`,
    );
  } else if (
    published.executionGrant.id !== draft.executionGrant.id ||
    published.servicePrincipalId !== draft.servicePrincipalId ||
    published.budgetPayerMemberId !== draft.budgetPayerMemberId ||
    published.credentialBindingId !== draft.credentialBindingId
  ) {
    add("Execution access", null, null);
  }
  return changes;
}
