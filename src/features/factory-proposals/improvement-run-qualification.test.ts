import { expect, it } from "vitest";

import { factoryImprovementValidationCommandSchema } from "@/lib/factory-proposals/validation-contracts";

import { qualificationCommand, type QualificationChoices } from "./improvement-run-qualification";

const id = (slot: number) => `64000000-0000-4000-8000-${String(slot).padStart(12, "0")}`;

const choices: QualificationChoices = {
  inferenceConnectionRevisions: { [id(8)]: id(1), [id(7)]: id(6) },
  baseRevisionId: id(2),
  candidateRevisionId: id(3),
  suites: [],
  policies: [],
  scorers: [],
  profiles: [],
  availability: {},
  initial: { targeted: "", holdout: "" },
};

const fields = {
  targetedSuite: id(4),
  holdoutSuite: id(5),
  policy: id(6),
  scorer: id(7),
  profile: id(8),
  repetitions: "3",
  seed: "0",
  timeoutSeconds: "120",
  maxAdmittedTrials: "40",
  concurrency: "1",
  targetedBudget: "2",
  holdoutBudget: "3",
  evaluationBudget: "1",
  executionReserve: "0.1",
  evaluationReserve: "0.01",
  minimumTasks: "2",
  minimumCoverage: "90",
  minimumPassRate: "75",
  maxPassRateDrop: "0",
  maxCostIncrease: "10",
  maxLatencyIncrease: "15",
};

it("builds a command the validation route accepts", () => {
  const result = qualificationCommand(choices, fields, id(9));
  expect(result.error).toBeUndefined();
  const command = factoryImprovementValidationCommandSchema.parse(result.command);
  expect(command.candidates).toEqual([
    { definitionRevisionId: id(2), qualificationId: id(8), workerRuntime: "workerd" },
    { definitionRevisionId: id(3), qualificationId: id(8), workerRuntime: "workerd" },
  ]);
  expect(command.execution.timeoutMs).toBe(120_000);
  expect(command.execution.inferenceConnectionRevision).toBe(id(1));
  expect(command.thresholds.minimumCoverageBps).toBe(9000);
  expect(command.thresholds.maxMeanCostIncreaseBps).toBe(1000);
});

it.each([
  [{ profile: "" }, "Choose both suites"],
  [{ holdoutSuite: id(4) }, "different targeted and held-out suites"],
  [{ minimumCoverage: "" }, "Fill in every limit and threshold."],
  [{ executionReserve: "5" }, "must cover one trial’s reserve"],
  [{ minimumPassRate: "90.004" }, "at most two decimal places"],
])("refuses incomplete forms %#", (override, error) => {
  expect(qualificationCommand(choices, { ...fields, ...override }, id(9)).error).toContain(error);
});

it("pins the connection of the chosen runtime's provider", () => {
  const result = qualificationCommand(choices, { ...fields, profile: id(7) }, id(9));
  expect(result.command?.execution.inferenceConnectionRevision).toBe(id(6));
  expect(qualificationCommand(choices, { ...fields, profile: id(5) }, id(9)).error).toBe(
    "Choose a runtime whose provider has a benchmark inference connection.",
  );
});

it("keeps two decimal places of a percent as basis points", () => {
  const result = qualificationCommand(choices, { ...fields, minimumPassRate: "90.01" }, id(9));
  expect(result.command?.thresholds.minimumCandidatePassRateBps).toBe(9001);
});
