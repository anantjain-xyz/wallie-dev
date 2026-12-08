import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  REVIEW_READY_BLOCKER_CLASSIFICATION,
  classifyReviewReadyBlocker,
  classifyReviewReadyBlockers,
  decideReviewReadyHold,
  prioritizeReviewReadyBlockers,
  reviewReadyBlockerFailsOpen,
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
