import { expect, it } from "vitest";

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
