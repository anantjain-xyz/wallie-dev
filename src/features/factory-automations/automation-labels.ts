import type { StatusValue } from "@/components/ui/status";
import {
  automationPullRequestActionSchema,
  type FactoryAutomationDefinition,
} from "@/lib/factory-automations/contracts";
import type { AutomationDryRunEvent } from "@/lib/factory-automations/dry-run-contracts";
import type { AutomationTriggerKind } from "@/lib/factory-automations/operator-contracts";

export const automationTriggerLabels: Record<AutomationTriggerKind, string> = {
  schedule: "Schedule",
  "pull-request": "GitHub pull request",
  "issue-state": "Linear issue state",
};

const pullRequestActionLabels: Record<
  Extract<AutomationDryRunEvent, { kind: "pull-request" }>["action"],
  string
> = {
  opened: "Opened",
  reopened: "Reopened",
  synchronize: "New commits",
  ready_for_review: "Ready for review",
  closed: "Closed",
  merged: "Merged",
};

export const automationPullRequestActionOptions = automationPullRequestActionSchema.options.map(
  (value) => ({ value, label: pullRequestActionLabels[value] }),
);

export function automationPullRequestActionLabel(action: string) {
  return automationPullRequestActionOptions.find(({ value }) => value === action)?.label ?? action;
}

/**
 * The shared status pill for each state this tab shows. The label is what the
 * pill reads; the value picks the existing tone and icon.
 */
export const automationStatuses = {
  published: { label: "Published", value: "complete" },
  draft: { label: "Draft", value: "queued" },
  archived: { label: "Archived", value: "archived" },
  enabled: { label: "Enabled", value: "healthy" },
  paused: { label: "Paused", value: "needs_attention" },
  admitted: { label: "Session created", value: "complete" },
  pending: { label: "Waiting", value: "queued" },
  denied: { label: "Didn’t start", value: "failed" },
  match: { label: "Match", value: "complete" },
  noMatch: { label: "No match", value: "failed" },
  eventMatches: { label: "Event matches", value: "complete" },
  eventDoesNotMatch: { label: "Event does not match", value: "failed" },
  targetEligible: { label: "Target eligible", value: "complete" },
  targetUnavailable: { label: "Target unavailable", value: "failed" },
} as const satisfies Record<string, { label: string; value: StatusValue }>;

function clockTime(hour: number, minute: number) {
  const suffix = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${suffix}`;
}

/** `Weekdays at 9:00 AM`, `Every day at 6:30 PM`, `Every hour`, or the cron expression. */
export function automationScheduleLabel(cron: string) {
  if (cron === "0 * * * *") return "Every hour";
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/.exec(cron);
  if (!match) return `Cron ${cron}`;
  const [, minute, hour, days] = match;
  const time = clockTime(Number(hour), Number(minute));
  return days === "*" ? `Every day at ${time}` : `Weekdays at ${time}`;
}

/** `2 states`, or `any` when there are none. */
export function count(n: number, noun: string, any: string) {
  return n === 0 ? any : `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * One muted line that summarises what starts the automation and what it
 * starts, written from the saved definition alone (no lookups).
 */
export function automationTriggerSummary(
  definition: Pick<FactoryAutomationDefinition, "trigger" | "filters" | "target">,
) {
  const { trigger, filters, target } = definition;
  const parts: string[] = [automationTriggerLabels[trigger.kind]];
  if (trigger.kind === "schedule") {
    parts.push(automationScheduleLabel(trigger.cron), trigger.timeZone);
  } else if ("actions" in filters) {
    parts.push(
      filters.actions.map(automationPullRequestActionLabel).join(", ") || "Any action",
      filters.baseBranches.length ? `into ${filters.baseBranches.join(", ")}` : "any branch",
    );
  } else if ("stateIds" in filters) {
    parts.push(
      [
        count(filters.stateIds.length, "state", "any state"),
        count(filters.teamIds.length, "team", "any team"),
        count(filters.projectIds.length, "project", "any project"),
      ].join(", "),
    );
  }
  parts.push(target.kind === "workflow" ? "starts a workflow" : "starts the agent");
  return parts.join(" · ");
}
