import type { FailureCohortSummary } from "@/lib/factory-failures/cohort-contracts";

export const uuid = (n: number) => `63400000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function group(
  n: number,
  overrides: Partial<FailureCohortSummary> = {},
): FailureCohortSummary {
  return {
    id: uuid(n),
    agent_id: uuid(900),
    task_class_slug: "build",
    symptom_kind: "validation",
    symptom_label: `check-${n}`,
    failure_count: 10 * (5 - n),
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

/** One ready group, one inconclusive, one with a proposal waiting. */
export const cohorts = [
  group(1),
  group(2, {
    qualification: "inconclusive",
    qualification_reasons: ["insufficient_support"],
    support_count: 2,
  }),
  group(3),
];
