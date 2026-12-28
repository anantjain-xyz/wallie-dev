import { describe, expect, it } from "vitest";

import type { BenchmarkTrialEvidence } from "@/lib/factory-benchmarks/trial-evidence-contracts";

import { patchSize, trialVerdict, verdictScore } from "./benchmark-trial-evidence-view";

type Detail = Pick<BenchmarkTrialEvidence, "output" | "scores" | "trial">;
type Score = BenchmarkTrialEvidence["scores"][number];

const score = (scorerRevisionId: string, status: Score["status"], name = "Acceptance") =>
  ({
    scorerRevisionId,
    name,
    revisionNumber: 2,
    status,
    score: { kind: "numeric", value: 0.4 },
    explanation: "Missed one criterion.",
    reason: null,
  }) as unknown as Score;

const detail = (status: string, scores: Score[] = []) =>
  ({
    trial: { status, reason: null, eligibilityReason: null },
    output: { owner: { attemptCount: 2 } },
    scores,
  }) as unknown as Detail;

describe("patchSize", () => {
  it("counts files and changed lines without the file headers", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,2 +1,3 @@",
      " keep",
      "-old",
      "+new",
      "+more",
      "diff --git a/b.ts b/b.ts",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1 +0,0 @@",
      "-gone",
    ].join("\n");
    expect(patchSize(patch)).toEqual({ files: 2, added: 2, removed: 2 });
  });
});

describe("trial verdict", () => {
  const first = score("scorer-a", "fail");
  const second = score("scorer-b", "pass", "Review");

  it("speaks for the scorer the comparison was read with", () => {
    expect(verdictScore([first, second], "scorer-b")).toBe(second);
    expect(verdictScore([first, second])).toBeUndefined();
    expect(verdictScore([first])).toBe(first);
  });

  it("names the scorer and value that failed the output", () => {
    expect(trialVerdict(detail("succeeded", [first, second]), "scorer-a")).toEqual({
      tone: "bad",
      headline:
        "Not passed: the run completed, but Acceptance · Revision 2 scored the output 0.4 and failed it.",
      detail: "The scorer’s reasons are under How it was scored.",
    });
  });

  it("does not pick a scorer when several scored and none was chosen", () => {
    expect(trialVerdict(detail("succeeded", [first, second])).headline).toBe(
      "The run completed and 2 scorers scored it.",
    );
    const pending = score("scorer-c", "pending");
    expect(trialVerdict(detail("succeeded", [first, pending])).headline).toBe(
      "The run completed. 1 of the 2 scorers has a result.",
    );
  });

  it("counts a run that did not finish as not passed without a score", () => {
    expect(trialVerdict(detail("timed_out"))).toMatchObject({
      tone: "bad",
      headline: "Not passed: the run timed out, so it counts as not passed.",
      detail: "It was not scored.",
    });
  });
});

it("counts hunk lines that start with +++ or --- as changes", () => {
  const patch = [
    "diff --git a/notes.md b/notes.md",
    "--- a/notes.md",
    "+++ b/notes.md",
    "@@ -1,2 +1,2 @@",
    " title",
    "----",
    "++++",
  ].join("\n");
  expect(patchSize(patch)).toEqual({ files: 1, added: 1, removed: 1 });
});
