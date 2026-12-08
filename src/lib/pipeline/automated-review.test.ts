import { describe, expect, it } from "vitest";

import {
  applyAutomatedReviewGate,
  AUTOMATED_REVIEW_QUIET_PERIOD_MS,
  isAutomatedReviewThread,
  newestReviewerCommentId,
  readObservedReviewThreads,
  unaddressedAutomatedThreads,
  type ObservedReviewThread,
} from "./automated-review";
import { decideReviewReadyHold } from "./review-ready";

const comment = (
  databaseId: number,
  overrides: Partial<ObservedReviewThread["root"]> = {},
): ObservedReviewThread["root"] => ({
  databaseId,
  authorType: "Bot",
  authorLogin: "reviewbot",
  self: false,
  createdAt: "2026-12-08T00:00:00Z",
  ...overrides,
});

const thread = (
  id: string,
  root: ObservedReviewThread["root"],
  comments: ObservedReviewThread["root"][] = [root],
): ObservedReviewThread => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: "src/app.ts",
  line: 7,
  root,
  comments,
  commentCount: comments.length,
});

const payload = (threads: unknown[], detail = true) => ({
  reviewEvidence: {
    unresolvedThreads: threads,
    ...(detail ? { threadDetail: 1 } : {}),
  },
});

const now = new Date("2026-12-08T01:00:00Z");
const longAgo = new Date(now.getTime() - 3_600_000).toISOString();
const ready = { state: "review_ready" as const, blockers: [] };
const gate = (
  observed: unknown,
  options: { addressed?: Map<string, number>; startedAt?: string | null; deadlineAt?: string } = {},
) =>
  applyAutomatedReviewGate(ready, {
    observed: readObservedReviewThreads(observed),
    addressed: options.addressed ?? new Map(),
    holdStartedAt: options.startedAt === undefined ? longAgo : options.startedAt,
    holdDeadlineAt: options.deadlineAt ?? null,
    now,
  });

describe("automated-review threads", () => {
  it("reads only unresolved threads and counts undescribed ones", () => {
    const observed = readObservedReviewThreads(
      payload([
        thread("T1", comment(10)),
        { id: "T2", isResolved: true, isOutdated: false },
        { id: "T3", isResolved: false, isOutdated: false },
      ]),
    );
    expect(observed).toMatchObject({ detail: true, undescribed: 1 });
    expect(observed?.threads.map((item) => item.id)).toEqual(["T1"]);
    expect(readObservedReviewThreads({})).toBeNull();
    expect(readObservedReviewThreads(payload([], false))?.detail).toBe(false);
  });

  it("treats only threads a Bot other than Wallie opened as automated", () => {
    expect(isAutomatedReviewThread(thread("T", comment(1)))).toBe(true);
    expect(isAutomatedReviewThread(thread("T", comment(1, { authorType: "User" })))).toBe(false);
    expect(isAutomatedReviewThread(thread("T", comment(1, { self: true })))).toBe(false);
  });

  it("ignores Wallie's own replies when finding the newest reviewer comment", () => {
    const root = comment(10);
    expect(newestReviewerCommentId(thread("T", root, [root, comment(20, { self: true })]))).toBe(
      10,
    );
    expect(newestReviewerCommentId(thread("T", root, [root, comment(30)]))).toBe(30);
    // Every described comment is Wallie's: the root stands in.
    expect(newestReviewerCommentId(thread("T", root, [comment(40, { self: true })]))).toBe(10);
  });

  it("counts a thread as addressed until a reviewer comments after the recorded watermark", () => {
    const root = comment(10);
    const observed = readObservedReviewThreads(payload([thread("T", root)]))!;
    expect(unaddressedAutomatedThreads(observed, new Map())).toHaveLength(1);
    // A declined (or fixed) disposition recorded at comment 10 addresses it,
    // and Wallie's own reply does not reopen it.
    const replied = readObservedReviewThreads(
      payload([thread("T", root, [root, comment(11, { self: true })])]),
    )!;
    expect(unaddressedAutomatedThreads(replied, new Map([["T", 10]]))).toHaveLength(0);
    // The bot answers Wallie's reply: unaddressed again.
    const answered = readObservedReviewThreads(
      payload([thread("T", root, [root, comment(11, { self: true }), comment(12)])]),
    )!;
    expect(unaddressedAutomatedThreads(answered, new Map([["T", 10]]))).toHaveLength(1);
  });
});

describe("automated-review gate", () => {
  it("leaves terminal and unknown states alone", () => {
    for (const state of ["unknown", "merged", "closed"] as const) {
      const evaluation = { state, blockers: [{ code: "x" }] };
      expect(
        applyAutomatedReviewGate(evaluation, {
          observed: readObservedReviewThreads(payload([thread("T", comment(1))])),
          addressed: new Map(),
          holdStartedAt: now.toISOString(),
          holdDeadlineAt: null,
          now,
        }),
      ).toBe(evaluation);
    }
  });

  it("holds through the quiet period after the head was published, never past the deadline", () => {
    const justStarted = new Date(now.getTime() - 60_000).toISOString();
    const quiet = gate(payload([]), { startedAt: justStarted });
    expect(quiet).toEqual({
      state: "checking",
      blockers: [{ code: "github_automated_review_settling" }],
    });
    expect(decideReviewReadyHold(quiet).decision).toBe("hold");
    // The quiet period ends.
    const after = new Date(now.getTime() - AUTOMATED_REVIEW_QUIET_PERIOD_MS).toISOString();
    expect(gate(payload([]), { startedAt: after })).toEqual(ready);
    // A deadline inside the quiet period ends it at the deadline.
    expect(gate(payload([]), { startedAt: justStarted, deadlineAt: now.toISOString() })).toEqual(
      ready,
    );
    expect(AUTOMATED_REVIEW_QUIET_PERIOD_MS).toBeLessThan(300_000);
  });

  it("releases when bots never comment", () => {
    expect(gate(payload([]))).toEqual(ready);
    expect(decideReviewReadyHold(gate(payload([]))).decision).toBe("review_ready");
  });

  it("keeps a long thread location within the hold's blocker limit", () => {
    const path = `src/${"deep/".repeat(57)}file.ts`;
    expect(path.length).toBeGreaterThan(290);
    const located = (line: number | null) => {
      const evaluation = gate(payload([{ ...thread("T", comment(1)), path, line }]));
      return (evaluation.blockers[0] as { requirement: string }).requirement;
    };
    const withLine = located(123456);
    expect(withLine).toHaveLength(200);
    expect(withLine.startsWith("…")).toBe(true);
    expect(withLine.endsWith("deep/file.ts:123456")).toBe(true);
    const withoutLine = located(null);
    expect(withoutLine).toHaveLength(200);
    expect(withoutLine.endsWith("deep/file.ts")).toBe(true);
    // A path that fits is shown whole.
    const exact = `${"a".repeat(196)}.ts`;
    const fits = gate(payload([{ ...thread("T", comment(1)), path: exact, line: null }]));
    expect(fits.blockers[0]).toMatchObject({ requirement: exact });
  });

  it("blocks review-ready on an unaddressed automated thread even without branch protection", () => {
    const evaluation = gate(payload([thread("T", comment(1))]));
    expect(evaluation).toEqual({
      state: "blocked",
      blockers: [
        { code: "github_automated_review_thread_unaddressed", requirement: "src/app.ts:7" },
      ],
    });
    expect(decideReviewReadyHold(evaluation).decision).toBe("not_waiting");
    expect(decideReviewReadyHold(evaluation, { review_comments: true })).toMatchObject({
      decision: "repair",
      reason: "review_comments",
      reasons: ["review_comments"],
    });
  });

  it("never blocks on threads people opened or on Wallie's own threads", () => {
    expect(
      gate(
        payload([
          thread("P", comment(1, { authorType: "User" })),
          thread("W", comment(2, { self: true })),
        ]),
      ),
    ).toEqual(ready);
  });

  it("releases a thread Wallie addressed (fixed or declined) until the bot comments again", () => {
    expect(gate(payload([thread("T", comment(5))]), { addressed: new Map([["T", 5]]) })).toEqual(
      ready,
    );
  });

  it("sends undescribed threads to the human and waits for detail on old observations", () => {
    const unverified = gate(payload([{ id: "T", isResolved: false, isOutdated: false }]));
    expect(unverified.blockers).toEqual([{ code: "github_automated_review_threads_unverified" }]);
    expect(decideReviewReadyHold(unverified, { review_comments: true }).decision).toBe(
      "not_waiting",
    );
    const old = gate(payload([{ id: "T", isResolved: false, isOutdated: false }], false));
    expect(old.blockers).toEqual([{ code: "github_review_threads_unobserved" }]);
    expect(decideReviewReadyHold(old).decision).toBe("hold");
  });

  it("combines CI and thread repair into one decision", () => {
    const evaluation = applyAutomatedReviewGate(
      { state: "blocked", blockers: [{ code: "github_check_failed", requirement: "lint" }] },
      {
        observed: readObservedReviewThreads(payload([thread("T", comment(1))])),
        addressed: new Map(),
        holdStartedAt: longAgo,
        holdDeadlineAt: null,
        now,
      },
    );
    expect(
      decideReviewReadyHold(evaluation, { ci_failure: true, review_comments: true }),
    ).toMatchObject({
      decision: "repair",
      reason: "ci_failure",
      reasons: ["ci_failure", "review_comments"],
    });
    // Only the opted-in kind is repaired.
    expect(decideReviewReadyHold(evaluation, { review_comments: true })).toMatchObject({
      reasons: ["review_comments"],
    });
  });
});
