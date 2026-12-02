import { expect, it } from "vitest";

import {
  factoryAutomationDefinitionSchema,
  type FactoryAutomationDefinition,
} from "@/lib/factory-automations/contracts";

import { automationSettingChanges } from "./automation-revision-diff";

const id = (tail: string) => `66410000-0000-4000-8000-000000000${tail}`;

function definition(overrides: Partial<Record<string, unknown>> = {}): FactoryAutomationDefinition {
  return factoryAutomationDefinitionSchema.parse({
    name: "Review release pull requests",
    target: { kind: "agent", definitionRevisionId: id("001"), agentId: id("002") },
    executionGrant: { id: id("003"), version: 1 },
    servicePrincipalId: id("004"),
    budgetPayerMemberId: id("005"),
    credentialBindingId: id("006"),
    trigger: { kind: "pull-request", repositoryId: id("020") },
    filters: { actions: ["opened"], baseBranches: ["main"] },
    ...overrides,
  });
}

it("lists nothing when the saved draft matches the published revision", () => {
  expect(automationSettingChanges(definition(), definition())).toEqual([]);
});

it("names each changed setting with its old and new value", () => {
  const changes = automationSettingChanges(
    definition(),
    definition({
      name: "Review releases",
      filters: { actions: ["opened", "ready_for_review"], baseBranches: ["main", "release"] },
      trigger: { kind: "pull-request", repositoryId: id("021") },
      executionGrant: { id: id("003"), version: 2 },
    }),
    {
      repositories: [
        { id: id("020"), name: "acme/core-app" },
        { id: id("021"), name: "acme/docs" },
      ],
      workflows: [],
    },
  );
  expect(changes).toEqual([
    { label: "Automation name", before: "Review release pull requests", after: "Review releases" },
    { label: "Trigger repository", before: "acme/core-app", after: "acme/docs" },
    { label: "Pull request actions", before: "Opened", after: "Opened, Ready for review" },
    { label: "Base branches", before: "main", after: "main, release" },
    { label: "Execution grant", before: "Version 1", after: "Version 2" },
  ]);
});

it("does not name values it cannot look up", () => {
  const changes = automationSettingChanges(
    definition(),
    definition({
      trigger: { kind: "pull-request", repositoryId: id("021") },
      credentialBindingId: id("007"),
    }),
  );
  expect(changes).toEqual([
    { label: "Trigger repository", before: null, after: null },
    { label: "Execution access", before: null, after: null },
  ]);
});

it("compares schedules in words and reports a trigger change once", () => {
  const schedule = (cron: string, timeZone = "Etc/UTC") =>
    definition({ trigger: { kind: "schedule", cron, timeZone }, filters: {} });
  expect(
    automationSettingChanges(schedule("0 9 * * *"), schedule("0 9 * * 1-5", "Asia/Tokyo")),
  ).toEqual([
    { label: "Schedule", before: "Every day at 9:00 AM", after: "Weekdays at 9:00 AM" },
    { label: "Time zone", before: "Etc/UTC", after: "Asia/Tokyo" },
  ]);
  expect(automationSettingChanges(definition(), schedule("0 9 * * *"))).toEqual([
    { label: "Trigger", before: "GitHub pull request", after: "Schedule" },
  ]);
});

it("reports changed execution access alongside a new grant version", () => {
  expect(
    automationSettingChanges(
      definition(),
      definition({ executionGrant: { id: id("003"), version: 2 }, credentialBindingId: id("007") }),
    ),
  ).toEqual([
    { label: "Execution grant", before: "Version 1", after: "Version 2" },
    { label: "Execution access", before: null, after: null },
  ]);
  expect(
    automationSettingChanges(
      definition(),
      definition({ executionGrant: { id: id("003"), version: 2 } }),
    ),
  ).toEqual([{ label: "Execution grant", before: "Version 1", after: "Version 2" }]);
});
