import { expect, it } from "vitest";

import { automationScheduleLabel, automationTriggerSummary } from "./automation-labels";

const id = "66410000-0000-4000-8000-000000000001";

it.each([
  ["0 * * * *", "Every hour"],
  ["0 9 * * 1-5", "Weekdays at 9:00 AM"],
  ["30 18 * * *", "Every day at 6:30 PM"],
  ["0 0 * * *", "Every day at 12:00 AM"],
  ["15 16 * * 2,4", "Cron 15 16 * * 2,4"],
])("names the schedule %s", (cron, label) => {
  expect(automationScheduleLabel(cron)).toBe(label);
});

it("summarises each trigger from the saved definition alone", () => {
  const agent = { kind: "agent", definitionRevisionId: id, agentId: id } as const;
  expect(
    automationTriggerSummary({
      trigger: { kind: "schedule", cron: "0 9 * * 1-5", timeZone: "America/Los_Angeles" },
      filters: {},
      target: agent,
    }),
  ).toBe("Schedule · Weekdays at 9:00 AM · America/Los_Angeles · starts the agent");
  expect(
    automationTriggerSummary({
      trigger: { kind: "pull-request", repositoryId: id },
      filters: { actions: ["opened", "ready_for_review"], baseBranches: ["main"] },
      target: { ...agent, kind: "workflow", workflowId: id, workflowActivationId: id },
    }),
  ).toBe("GitHub pull request · Opened, Ready for review · into main · starts a workflow");
  expect(
    automationTriggerSummary({
      trigger: { kind: "issue-state" },
      filters: { stateIds: [id], teamIds: [id, `${id}x`], projectIds: [] },
      target: agent,
    }),
  ).toBe("Linear issue state · 1 state, 2 teams, any project · starts the agent");
});
