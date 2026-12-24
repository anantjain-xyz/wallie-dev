import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { FailureCohortSummary } from "@/lib/factory-failures/cohort-contracts";

import {
  failureGroupReasons,
  failureGroupRule,
  failureGroupState,
  FailureGroupStatus,
  failureGroupTitle,
} from "./failure-group-summary";

const group = {
  id: "63400000-0000-4000-8000-000000000001",
  agent_id: "63400000-0000-4000-8000-000000000002",
  task_class_slug: "build",
  symptom_kind: "validation",
  symptom_label: "Build checks",
  qualification: "inconclusive",
  qualification_reasons: ["insufficient_support", "missing_evidence"],
  failure_count: 3,
  support_count: 1,
  minimum_support: 3,
  version_count: 2,
  review: { revision: 1, disposition: "dismissed", label: "Flaky build step", can_review: false },
  parent_cohort_id: null,
  partition: null,
  split_cohort_ids: [],
} satisfies FailureCohortSummary;

const open = { ...group, review: { ...group.review, disposition: "open" as const } };

it("formats a recorded task-class slug for display", () => {
  expect(failureGroupRule({ ...group, task_class_slug: "verify-build" }, "Builder")).toContain(
    "on Verify Build tasks",
  );
});

it("shows one status per group, with closed states ahead of the evidence verdict", () => {
  expect(failureGroupState(group)).toEqual({ label: "Dismissed", value: "archived" });
  expect(failureGroupState({ ...open, partition: "remaining" }).label).toBe("Split from original");
  expect(
    failureGroupState({ ...open, review: { ...open.review, disposition: "split" } }).label,
  ).toBe("Split");
  expect(failureGroupState(open)).toEqual({ label: "Inconclusive", value: "queued" });
  // The state that needs the admin takes the attention colour.
  expect(failureGroupState({ ...open, qualification: "qualified" })).toEqual({
    label: "Ready to investigate",
    value: "awaiting_review",
  });
  expect(failureGroupState(open, { proposalToReview: true }).label).toBe("Proposal to review");
  expect(renderToStaticMarkup(<FailureGroupStatus cohort={group} />)).toContain("Dismissed");
});

it("states why a group is inconclusive as sentences with the numbers in them", () => {
  expect(failureGroupReasons(group)).toEqual([
    "2 more sessions with evidence needed",
    "Evidence missing for some runs",
  ]);
  expect(
    failureGroupReasons({
      ...group,
      support_count: 2,
      qualification_reasons: ["insufficient_support", "mixed_versions", "missing_identity"],
      task_class_slug: null,
    }),
  ).toEqual([
    "1 more session with evidence needed",
    "Runs used 2 configurations",
    "Task class not recorded",
  ]);
});

it("states the grouping rule for the group", () => {
  expect(failureGroupRule(open, "Builder")).toBe(
    "Every run where the Builder agent failed the validation check Build checks on Build tasks.",
  );
  expect(
    failureGroupRule(
      { ...open, symptom_kind: "scorer", symptom_label: null, task_class_slug: null },
      undefined,
    ),
  ).toBe(
    "Every run where an agent whose name is unavailable failed a scorer whose name is unavailable on tasks with no recorded task class.",
  );
});

it("titles groups by reviewed name, then symptom, and marks split parts", () => {
  expect(failureGroupTitle(group)).toBe("Flaky build step");
  const unnamed = { ...open, review: { ...open.review, label: null } };
  expect(failureGroupTitle({ ...unnamed, partition: "selected" })).toBe(
    "Build checks · Selected runs",
  );
  expect(failureGroupTitle({ ...unnamed, symptom_label: null })).toBe("Validation failure");
});
