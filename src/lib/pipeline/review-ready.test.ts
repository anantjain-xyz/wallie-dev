import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  REVIEW_READY_BLOCKER_CLASSIFICATION,
  classifyReviewReadyBlocker,
  classifyReviewReadyBlockers,
  REVIEW_READY_REPAIR_REASONS,
  decideReviewReadyHold,
  prioritizeReviewReadyBlockers,
  reviewReadyBlockerFailsOpen,
  reviewReadyBlockerIsEvaluated,
  reviewReadyBlockerRepair,
  reviewReadyRepairCandidates,
} from "./review-ready";

/** Every literal blocker code the evaluator and the collector can emit. */
function emittedBlockerCodes(): string[] {
  const root = join(__dirname, "..", "..");
  const sources = [
    readFileSync(join(root, "lib/pipeline/pr-readiness.ts"), "utf8"),
    readFileSync(join(root, "features/github/pr-verification-api.ts"), "utf8"),
  ].join("\n");
  const codes = new Set<string>();
  const patterns = [
    /\badd\(\s*"([a-z][a-z0-9_]*)"/g,
    /\bidentityLower\(\s*"[a-z]+",\s*"([a-z][a-z0-9_]*)"/g,
    /\bcode: "([a-z][a-z0-9_]*)"/g,
    /^\s+[a-z]+: "(evidence_[a-z_]+)",$/gm,
  ];
  for (const pattern of patterns)
    for (const match of sources.matchAll(pattern)) codes.add(match[1]);
  // Derived from the all-checks summary's item kinds.
  for (const kind of ["github_check", "github_status", "github_workflow"])
    for (const suffix of ["pending", "failed"]) codes.add(`${kind}_${suffix}`);
  return [...codes].sort();
}

describe("review-ready blocker classification", () => {
  it("classifies every emitted blocker code explicitly", () => {
    const codes = emittedBlockerCodes();
    expect(codes.length).toBeGreaterThan(50);
    const unclassified = codes.filter(
      (code) => !Object.hasOwn(REVIEW_READY_BLOCKER_CLASSIFICATION, code),
    );
    expect(unclassified).toEqual([]);
  });

  it("treats unrecognised codes as human-only and fails the hold open", () => {
    expect(classifyReviewReadyBlocker("some_future_blocker")).toBe("human_only");
    expect(reviewReadyBlockerFailsOpen("some_future_blocker")).toBe(true);
    // Prototype keys are not classifications.
    expect(classifyReviewReadyBlocker("constructor")).toBe("human_only");
    expect(reviewReadyBlockerFailsOpen("toString")).toBe(true);
  });

  it.each([
    ["github_check_pending", "wait"],
    ["github_status_pending", "wait"],
    ["github_workflow_pending", "wait"],
    ["github_required_check_pending", "wait"],
    ["github_head_checks_not_reported", "wait"],
    ["github_all_checks_unobserved", "wait"],
    ["github_refresh_pending", "wait"],
    ["github_check_failed", "repairable"],
    ["github_status_failed", "repairable"],
    ["github_workflow_failed", "repairable"],
    ["github_required_check_failed", "repairable"],
    ["github_review_threads_unresolved", "repairable"],
    ["github_merge_conflict", "repairable"],
    ["evidence_failed", "repairable"],
    ["github_changes_requested", "human_only"],
    ["github_approvals_required", "human_only"],
    ["github_pr_draft", "human_only"],
    ["github_access_unavailable", "human_only"],
  ] as const)("classifies %s as %s", (code, expected) => {
    expect(classifyReviewReadyBlocker(code)).toBe(expected);
  });

  it("fails open only on unknown or unavailable states", () => {
    expect(reviewReadyBlockerFailsOpen("github_access_unavailable")).toBe(true);
    expect(reviewReadyBlockerFailsOpen("github_refresh_failed")).toBe(true);
    expect(reviewReadyBlockerFailsOpen("github_checks_not_passed")).toBe(true);
    expect(reviewReadyBlockerFailsOpen("github_changes_requested")).toBe(false);
    expect(reviewReadyBlockerFailsOpen("github_check_failed")).toBe(false);
    expect(reviewReadyBlockerFailsOpen("github_check_pending")).toBe(false);
  });

  it("names the automatic repair for every repairable code and only for those", () => {
    const ciFailureCodes = Object.keys(REVIEW_READY_BLOCKER_CLASSIFICATION)
      .filter((code) => reviewReadyBlockerRepair(code) === "ci_failure")
      .sort();
    expect(ciFailureCodes).toEqual([
      "github_check_failed",
      "github_required_check_failed",
      "github_required_status_failed",
      "github_status_failed",
      "github_workflow_failed",
    ]);
    for (const [code, entry] of Object.entries(REVIEW_READY_BLOCKER_CLASSIFICATION)) {
      if (entry.class === "repairable") expect(entry).toHaveProperty("repair");
      else expect(reviewReadyBlockerRepair(code)).toBeNull();
    }
    expect(
      Object.keys(REVIEW_READY_BLOCKER_CLASSIFICATION).filter(
        (code) => reviewReadyBlockerRepair(code) === "review_comments",
      ),
    ).toEqual(["github_automated_review_thread_unaddressed"]);
    expect(REVIEW_READY_REPAIR_REASONS).toEqual(["ci_failure", "review_comments"]);
  });

  it.each([
    "github_review_threads_unresolved",
    "github_merge_conflict",
    "evidence_failed",
    "github_changes_requested",
    "github_check_pending",
    "some_future_blocker",
    "hasOwnProperty",
  ])("never starts automatic CI repair for %s", (code) => {
    expect(reviewReadyBlockerRepair(code)).toBeNull();
  });

  it.each([
    "automatic_repair_already_attempted",
    "automatic_repair_limit_reached",
    "automatic_repair_budget_exhausted",
    "automatic_repair_unavailable",
    "automatic_repair_unsupported",
  ])("classifies the repair release reason %s as human-only without failing open", (code) => {
    expect(Object.hasOwn(REVIEW_READY_BLOCKER_CLASSIFICATION, code)).toBe(true);
    expect(classifyReviewReadyBlocker(code)).toBe("human_only");
    expect(reviewReadyBlockerFailsOpen(code)).toBe(false);
  });

  it("treats only blockers an evaluation reports as able to clear", () => {
    const emitted = new Set(emittedBlockerCodes());
    // Stored observations may still carry codes the collector no longer emits.
    const retired = new Set(["github_administration_permission_missing"]);
    for (const code of Object.keys(REVIEW_READY_BLOCKER_CLASSIFICATION)) {
      if (retired.has(code)) expect(reviewReadyBlockerIsEvaluated(code)).toBe(true);
      else expect([code, reviewReadyBlockerIsEvaluated(code)]).toEqual([code, emitted.has(code)]);
    }
    expect(reviewReadyBlockerIsEvaluated("some_future_blocker")).toBe(false);
    expect(reviewReadyBlockerIsEvaluated("constructor")).toBe(false);
  });

  it("keeps requirement names and drops empty ones", () => {
    expect(
      classifyReviewReadyBlockers([
        { code: "github_check_failed", requirement: "lint" },
        { code: "github_check_pending" },
      ]),
    ).toEqual([
      { code: "github_check_failed", requirement: "lint", class: "repairable" },
      { code: "github_check_pending", class: "wait" },
    ]);
  });
});

describe("review-ready blocker priority", () => {
  it("orders unknown states, then waits, then human-only, then repairable, stably", () => {
    expect(
      prioritizeReviewReadyBlockers([
        { code: "github_check_failed", requirement: "a" },
        { code: "github_pr_draft" },
        { code: "github_check_pending", requirement: "b" },
        { code: "github_check_failed", requirement: "c" },
        { code: "github_access_unavailable" },
        { code: "github_workflow_pending", requirement: "d" },
        { code: "some_future_code" },
      ]),
    ).toEqual([
      { code: "github_access_unavailable" },
      { code: "some_future_code" },
      { code: "github_check_pending", requirement: "b" },
      { code: "github_workflow_pending", requirement: "d" },
      { code: "github_pr_draft" },
      { code: "github_check_failed", requirement: "a" },
      { code: "github_check_failed", requirement: "c" },
    ]);
  });
});

describe("review-ready hold decision", () => {
  it("releases review-ready with no blockers", () => {
    expect(decideReviewReadyHold({ state: "review_ready", blockers: [] })).toEqual({
      decision: "review_ready",
      blockers: [],
    });
  });

  it("fails open for an inconsistent review-ready evaluation", () => {
    const outcome = decideReviewReadyHold({
      state: "review_ready",
      blockers: [{ code: "github_check_pending" }],
    });
    expect(outcome.decision).toBe("fail_open");
    expect(outcome.blockers.map((blocker) => blocker.code)).toContain("review_ready_state_unknown");
  });

  it.each(["merged", "closed"] as const)("fails open for a %s PR", (state) => {
    expect(decideReviewReadyHold({ state, blockers: [] })).toEqual({
      decision: "fail_open",
      blockers: [{ code: `github_pr_${state}`, class: "human_only" }],
    });
  });

  it("holds while any wait blocker remains beside repairable ones", () => {
    const outcome = decideReviewReadyHold({
      state: "blocked",
      blockers: [
        { code: "github_check_failed", requirement: "lint" },
        { code: "github_check_pending", requirement: "e2e" },
      ],
    });
    expect(outcome.decision).toBe("hold");
    expect(outcome.blockers).toHaveLength(2);
  });

  it("releases as not waiting when only repairable or human-only blockers remain", () => {
    expect(
      decideReviewReadyHold({
        state: "blocked",
        blockers: [{ code: "github_check_failed", requirement: "lint" }],
      }).decision,
    ).toBe("not_waiting");
    expect(
      decideReviewReadyHold({
        state: "blocked",
        blockers: [{ code: "github_changes_requested" }],
      }).decision,
    ).toBe("not_waiting");
  });

  it("fails open on any unknown state, even beside wait blockers", () => {
    expect(
      decideReviewReadyHold({
        state: "unknown",
        blockers: [{ code: "github_check_pending" }, { code: "github_access_unavailable" }],
      }).decision,
    ).toBe("fail_open");
    expect(decideReviewReadyHold({ state: "unknown", blockers: [] })).toEqual({
      decision: "fail_open",
      blockers: [{ code: "review_ready_state_unknown", class: "human_only" }],
    });
  });
});

describe("automatic CI repair decision", () => {
  const failed = {
    state: "blocked" as const,
    blockers: [{ code: "github_check_failed", requirement: "lint" }],
  };

  it("leaves the step-2 decision unchanged when the pipeline has not opted in", () => {
    expect(decideReviewReadyHold(failed).decision).toBe("not_waiting");
    expect(decideReviewReadyHold(failed, {}).decision).toBe("not_waiting");
    expect(decideReviewReadyHold(failed, { ci_failure: false }).decision).toBe("not_waiting");
  });

  it("repairs when only repairable failures remain and the pipeline opted in", () => {
    expect(decideReviewReadyHold(failed, { ci_failure: true })).toEqual({
      decision: "repair",
      reason: "ci_failure",
      reasons: ["ci_failure"],
      blockers: [{ code: "github_check_failed", requirement: "lint", class: "repairable" }],
      repairBlockers: [{ code: "github_check_failed", requirement: "lint", class: "repairable" }],
    });
  });

  it("keeps holding while any check is still running beside a failure", () => {
    expect(
      decideReviewReadyHold(
        {
          state: "checking",
          blockers: [{ code: "github_check_failed" }, { code: "github_workflow_pending" }],
        },
        { ci_failure: true },
      ).decision,
    ).toBe("hold");
  });

  it("fails open instead of repairing on any unknown state", () => {
    expect(
      decideReviewReadyHold(
        {
          state: "unknown",
          blockers: [{ code: "github_check_failed" }, { code: "github_refresh_failed" }],
        },
        { ci_failure: true },
      ).decision,
    ).toBe("fail_open");
  });

  it("repairs a CI failure beside human-only and other repairable blockers", () => {
    const outcome = decideReviewReadyHold(
      {
        state: "blocked",
        blockers: [
          { code: "github_changes_requested" },
          { code: "github_review_threads_unresolved" },
          { code: "github_required_check_failed", requirement: "CI" },
        ],
      },
      { ci_failure: true },
    );
    expect(outcome.decision).toBe("repair");
    if (outcome.decision !== "repair") throw new Error("expected repair");
    expect(outcome.blockers).toHaveLength(3);
    expect(outcome.repairBlockers.map((blocker) => blocker.code)).toEqual([
      "github_required_check_failed",
    ]);
  });

  it("does not repair without a CI failure", () => {
    expect(
      decideReviewReadyHold(
        {
          state: "blocked",
          blockers: [{ code: "github_merge_conflict" }, { code: "github_changes_requested" }],
        },
        { ci_failure: true },
      ).decision,
    ).toBe("not_waiting");
  });

  it("never repairs a review-ready, merged, or closed PR", () => {
    for (const state of ["review_ready", "merged", "closed"] as const)
      expect(
        decideReviewReadyHold({ state, blockers: [] }, { ci_failure: true }).decision,
      ).not.toBe("repair");
  });

  it("reports repair candidates only for a not-waiting outcome", () => {
    expect(reviewReadyRepairCandidates(decideReviewReadyHold(failed))).toEqual(["ci_failure"]);
    expect(
      reviewReadyRepairCandidates(
        decideReviewReadyHold({ state: "blocked", blockers: [{ code: "github_pr_draft" }] }),
      ),
    ).toEqual([]);
    expect(
      reviewReadyRepairCandidates(
        decideReviewReadyHold({
          state: "checking",
          blockers: [{ code: "github_check_failed" }, { code: "github_check_pending" }],
        }),
      ),
    ).toEqual([]);
  });
});
