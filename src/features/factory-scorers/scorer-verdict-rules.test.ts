import { expect, it } from "vitest";

import { factoryScorerNumericValueSchema } from "@/lib/factory-scorers/contracts";

import { scorerMeasureSentences, scorerVerdictRules } from "./scorer-verdict-rules";

it("states numeric verdicts in the direction of the better score", () => {
  expect(
    scorerVerdictRules({
      requiredEvidence: ["validation_report", "code_diff"],
      scoring: {
        kind: "numeric",
        direction: "lower_is_better",
        passThreshold: 2,
        failThreshold: 5,
      },
    }),
  ).toEqual([
    { term: "Pass", value: "Score of 2 or below" },
    { term: "Fail", value: "Score of 5 or above" },
    { term: "Inconclusive", value: "Score between 2 and 5" },
    { term: "Skipped", value: "Validation report or code diff missing or withheld" },
  ]);
});

it("asks for what a draft still lacks instead of inventing a rule", () => {
  expect(
    scorerVerdictRules({
      requiredEvidence: [],
      scoring: {
        kind: "numeric",
        direction: "higher_is_better",
        passThreshold: 80,
        failThreshold: null,
      },
    }).map(({ value }) => value),
  ).toEqual([
    "Score of 80 or above",
    "Set the fail threshold",
    "Set both thresholds",
    "Choose the evidence the judge reads",
  ]);
});

it("states boolean verdicts and what a revision reads", () => {
  const definition = {
    schemaVersion: 1 as const,
    rubric: "Check it.",
    requiredEvidence: ["artifact" as const],
    scoring: { kind: "boolean" as const, passValue: false },
  };
  expect(scorerVerdictRules(definition)[0]).toEqual({
    term: "Pass",
    value: "The judge returns false",
  });
  expect(scorerMeasureSentences(definition)).toBe(
    "Passes when the judge returns false. Reads artifact.",
  );
});

it("asks for a fix instead of stating rules the save would reject", () => {
  const numeric = (passThreshold: number, failThreshold: number, min = 0, max = 10) =>
    scorerVerdictRules({
      requiredEvidence: ["code_diff"],
      scoring: {
        kind: "numeric",
        direction: "higher_is_better",
        min,
        max,
        passThreshold,
        failThreshold,
      },
    })
      .slice(0, 3)
      .map(({ value }) => value);
  expect(numeric(4, 6)).toEqual([
    "Score of 4 or above",
    "Set a fail threshold below 4",
    "Set a fail threshold below 4",
  ]);
  expect(numeric(12, 2)).toEqual([
    "Set a pass threshold from 0 to 10",
    "Score of 2 or below",
    "Set both thresholds within the score range",
  ]);
  expect(numeric(8, 2, 10, 0)).toEqual([
    "Set a maximum above the minimum",
    "Set a maximum above the minimum",
    "Set a maximum above the minimum",
  ]);
  expect(numeric(8, 2)).toEqual([
    "Score of 8 or above",
    "Score of 2 or below",
    "Score between 2 and 8",
  ]);
});

it("asks for numbers the save accepts when one is beyond its limit", () => {
  const numeric = (
    passThreshold: number | null,
    failThreshold: number | null,
    min: number | null,
    max: number | null,
  ) =>
    scorerVerdictRules({
      requiredEvidence: ["code_diff"],
      scoring: {
        kind: "numeric",
        direction: "higher_is_better",
        min,
        max,
        passThreshold,
        failThreshold,
      },
    })
      .slice(0, 3)
      .map(({ value }) => value);
  const limit = 1_000_000_000;
  // The preview's limit is the save's.
  expect(factoryScorerNumericValueSchema.safeParse(limit).success).toBe(true);
  expect(factoryScorerNumericValueSchema.safeParse(limit + 1).success).toBe(false);
  expect(factoryScorerNumericValueSchema.safeParse(-limit - 1).success).toBe(false);

  const range = "Set a minimum and maximum from -1,000,000,000 to 1,000,000,000";
  expect(numeric(1_500_000_000, 0, 0, 2_000_000_000)).toEqual([range, range, range]);
  expect(numeric(0, -5, -limit - 1, 10)).toEqual([range, range, range]);
  // Before a range is set, a threshold can still be beyond what any range may hold.
  expect(numeric(limit + 1, 2, null, null)).toEqual([
    "Set a pass threshold from -1,000,000,000 to 1,000,000,000",
    "Score of 2 or below",
    "Set both thresholds from -1,000,000,000 to 1,000,000,000",
  ]);
  // A threshold that is still empty is asked for, not stated as "null".
  expect(numeric(limit + 1, null, null, null)).toEqual([
    "Set a pass threshold from -1,000,000,000 to 1,000,000,000",
    "Set the fail threshold",
    "Set both thresholds from -1,000,000,000 to 1,000,000,000",
  ]);
  expect(numeric(null, 12, 0, 10)).toEqual([
    "Set the pass threshold",
    "Set a fail threshold from 0 to 10",
    "Set both thresholds within the score range",
  ]);
  expect(numeric(limit, -limit, -limit, limit)).toEqual([
    "Score of 1000000000 or above",
    "Score of -1000000000 or below",
    "Score between -1000000000 and 1000000000",
  ]);
});
