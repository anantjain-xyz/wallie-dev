import { describe, expect, it } from "vitest";

import {
  deliveryBlockerSource,
  formatDeliveryBlocker,
  reviewHoldReleaseNote,
} from "./review-evidence-presentation";

const context = {
  canRefresh: false,
  evidenceHref: "#evidence",
  prUrl: "https://example.test/pr/1",
  prChecksUrl: "https://example.test/pr/1/checks",
  repositoryUrl: "https://example.test/repo",
};

describe("automated-review blockers", () => {
  it.each([
    [
      "github_automated_review_thread_unaddressed",
      "src/a.ts:12",
      "An automated reviewer’s thread “src/a.ts:12” hasn’t been addressed.",
    ],
    [
      "github_automated_review_settling",
      undefined,
      "Waiting a few minutes for automated reviewers to comment on the current head.",
    ],
    [
      "github_review_threads_unobserved",
      undefined,
      "Wallie hasn’t observed the pull request’s review threads yet.",
    ],
    [
      "github_automated_review_threads_unverified",
      undefined,
      "Some review threads couldn’t be checked for automated reviewers.",
    ],
  ])("labels %s and links to the pull request reviews", (code, requirement, label) => {
    const blocker = { code, ...(requirement ? { requirement } : {}) } as Parameters<
      typeof formatDeliveryBlocker
    >[0];

    expect(formatDeliveryBlocker(blocker)).toBe(label);
    expect(deliveryBlockerSource(blocker, context)).toEqual({
      kind: "external",
      href: "https://example.test/pr/1#pullrequestreviews",
      label: "Open GitHub reviews",
    });
  });

  it("describes an earlier automatic repair without assuming it was for CI", () => {
    expect(formatDeliveryBlocker({ code: "automatic_repair_already_attempted" })).toBe(
      "Wallie already ran an automatic repair for this commit.",
    );
  });
});

describe("automatic repair notes", () => {
  it.each([
    [["ci_failure" as const], true, false],
    [["review_comments" as const], false, true],
    [["ci_failure" as const, "review_comments" as const], true, true],
    [undefined, false, false],
  ])("name only what the repair is for: %j", (repairReasons, ci, comments) => {
    const note = reviewHoldReleaseNote({ outcome: "repair_started", repairReasons })!;
    expect(note).toContain("Wallie started an automatic repair run");
    expect(note.includes("CI failed")).toBe(ci);
    expect(/automated reviewers left comments/i.test(note)).toBe(comments);
  });

  it("does not blame CI when no repair started: comments alone can ask for one", () => {
    expect(reviewHoldReleaseNote({ outcome: "repair_skipped" })).not.toMatch(/CI|check/);
  });
});
