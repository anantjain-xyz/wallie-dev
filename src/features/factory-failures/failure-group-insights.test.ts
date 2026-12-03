import { expect, it } from "vitest";

import type {
  FailureCohortMember,
  FailureCohortSummary,
} from "@/lib/factory-failures/cohort-contracts";

import {
  configurationBreakdown,
  failureGroupTimeline,
  isCompleteMemberSet,
  newestFirst,
  pendingProposalsByCohort,
  summarizeFailureGroupList,
} from "./failure-group-insights";

const uuid = (n: number) => `63400000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function group(n: number, overrides: Partial<FailureCohortSummary> = {}): FailureCohortSummary {
  return {
    id: uuid(n),
    agent_id: uuid(900),
    task_class_slug: "build",
    symptom_kind: "validation",
    symptom_label: `check-${n}`,
    failure_count: 10 - n,
    support_count: 4,
    minimum_support: 3,
    version_count: 1,
    qualification: "qualified",
    qualification_reasons: [],
    review: { revision: 0, disposition: "open", label: null, can_review: true },
    parent_cohort_id: null,
    partition: null,
    split_cohort_ids: [],
    ...overrides,
  };
}

function member(
  n: number,
  run: number,
  observedAt: string,
  configuration: Partial<FailureCohortMember["configuration"]> = {},
  stage: string | null = "build",
): FailureCohortMember {
  return {
    id: uuid(n),
    run_id: uuid(100 + run),
    session_id: uuid(200 + run),
    run_attempt_count: 1,
    session_title: `Session ${run}`,
    session_number: run,
    stage_name: stage,
    observed_at: observedAt,
    configuration: {
      definition_revision_id: uuid(300),
      execution_revision_id: uuid(301),
      agent_id: uuid(900),
      agent_prompt_revision_id: uuid(400),
      model_provider: "provider",
      model_name: "model-a",
      ...configuration,
    },
    source: {
      kind: "validation",
      validation_run_id: uuid(500 + n),
      validation_record_key: "check",
      target_commit_sha: null,
      target_tree_sha: null,
      evidence_state: "available",
    },
  };
}

it("totals the list only when every matching group is on the page", () => {
  const cohorts = [
    group(1),
    group(2, { qualification: "inconclusive", qualification_reasons: ["mixed_versions"] }),
    group(3, { review: { revision: 1, disposition: "dismissed", label: null, can_review: false } }),
    group(4),
  ];
  const complete = summarizeFailureGroupList({ cohorts, next_cohort_id: null }, {});
  expect(complete.complete).toBe(true);
  expect(complete.failures).toBe(9 + 8 + 7 + 6);
  expect(complete.ready.map(({ id }) => id)).toEqual([uuid(1), uuid(4)]);
  expect(complete.readyFailures).toBe(9 + 6);

  const paged = summarizeFailureGroupList({ cohorts, next_cohort_id: uuid(4) }, {});
  expect(paged.complete).toBe(false);
  expect(paged.failures).toBeNull();
  expect(paged.readyFailures).toBeNull();
  // The ranking is global, so the ready groups on the first page are still the largest ones.
  expect(paged.ready).toHaveLength(2);
  expect(
    summarizeFailureGroupList({ cohorts, next_cohort_id: null }, { after: uuid(9) }).failures,
  ).toBeNull();
});

it("counts proposals waiting for review per group only from a complete page", () => {
  const list = {
    proposals: [{ cohortId: uuid(1) }, { cohortId: uuid(1) }, { cohortId: null }],
    nextProposalId: null,
  };
  const pending = pendingProposalsByCohort(list);
  expect(pending?.total).toBe(3);
  expect(pending?.byCohort.get(uuid(1))).toBe(2);
  expect(pendingProposalsByCohort({ ...list, nextProposalId: uuid(7) })).toBeNull();
  expect(pendingProposalsByCohort(null)).toBeNull();
});

it("treats a member page as complete only without paging or run filters", () => {
  expect(isCompleteMemberSet({ nextMemberId: null })).toBe(true);
  expect(isCompleteMemberSet({ nextMemberId: uuid(1) })).toBe(false);
  expect(isCompleteMemberSet({ nextMemberId: null, after: uuid(1) })).toBe(false);
  expect(isCompleteMemberSet({ nextMemberId: null, runSearch: "deploy" })).toBe(false);
  expect(isCompleteMemberSet({ nextMemberId: null, observedOn: "2026-01-02" })).toBe(false);
});

it("finds first and last failures and counts distinct runs per UTC day", () => {
  const members = [
    member(1, 1, "2026-01-10T23:30:00Z"),
    member(2, 1, "2026-01-10T23:45:00Z"),
    member(3, 2, "2026-01-11T00:15:00Z"),
    member(4, 3, "2025-12-01T08:00:00Z"),
  ];
  const timeline = failureGroupTimeline(members, Date.parse("2026-01-12T09:00:00Z"), 3);
  expect(timeline).toEqual({
    firstSeen: "2025-12-01T08:00:00Z",
    lastSeen: "2026-01-11T00:15:00Z",
    days: [
      { day: "2026-01-10", failedRuns: 1 },
      { day: "2026-01-11", failedRuns: 1 },
      { day: "2026-01-12", failedRuns: 0 },
    ],
  });
  expect(failureGroupTimeline([], Date.now())).toBeNull();
  expect(newestFirst(members).map(({ id }) => id)).toEqual([uuid(3), uuid(2), uuid(1), uuid(4)]);
});

it("breaks failed runs down by each part of the configuration", () => {
  const breakdown = configurationBreakdown([
    member(1, 1, "2026-01-10T10:00:00Z"),
    member(2, 1, "2026-01-10T10:00:00Z"),
    member(3, 2, "2026-01-10T11:00:00Z", { model_name: "model-b" }),
    member(4, 3, "2026-01-10T12:00:00Z", { model_name: "model-b" }, null),
  ]);
  expect(breakdown.model).toEqual([
    { key: "provider / model-b", runs: 2 },
    { key: "provider / model-a", runs: 1 },
  ]);
  expect(breakdown.definitionRevision).toEqual([{ key: uuid(300), runs: 3 }]);
  expect(breakdown.stage).toEqual([
    { key: "build", runs: 2 },
    { key: null, runs: 1 },
  ]);
});
