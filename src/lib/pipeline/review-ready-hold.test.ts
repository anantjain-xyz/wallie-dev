import { beforeEach, describe, expect, it, vi } from "vitest";

import { deliveryRequirementsSchema } from "@/lib/delivery-policy/contracts";

vi.mock("@/lib/pipeline/pr-readiness", () => ({ evaluateSessionReviewReadiness: vi.fn() }));
vi.mock("@/lib/pipeline/auto-approve-plan", () => ({ maybeAutoApprovePlanStage: vi.fn() }));

import { maybeAutoApprovePlanStage } from "@/lib/pipeline/auto-approve-plan";
import { evaluateSessionReviewReadiness } from "@/lib/pipeline/pr-readiness";

import { reconcileReviewReadyHolds, storedReviewHoldBlockers } from "./review-ready-hold";

const code = deliveryRequirementsSchema.parse({
  version: 1,
  deliveryMode: "code",
  requiredChecks: ["CI"],
  minimumApprovals: 1,
  requireCodeOwnerReview: false,
  requireResolvedThreads: true,
  requiredEvidence: [],
  freshnessSeconds: 3600,
  requireArtifactApprovalForDelivery: true,
});
const analysis = deliveryRequirementsSchema.parse({ ...code, deliveryMode: "analysis" });

function adminWith(
  rows: Array<{ session_id: string; review_hold_artifact_id: string | null }>,
  settle: (args: Record<string, unknown>) => { data: unknown; error: unknown } = () => ({
    data: "held",
    error: null,
  }),
  listError: unknown = null,
) {
  const query = {
    select: vi.fn(() => query),
    not: vi.fn(() => query),
    is: vi.fn(() => query),
    order: vi.fn(() => query),
    limit: vi.fn(async () => ({ data: listError ? null : rows, error: listError })),
  };
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => settle(args));
  return { admin: { from: vi.fn(() => query), rpc }, query, rpc };
}

const row = { session_id: "session-1", review_hold_artifact_id: "artifact-1" };

beforeEach(() => {
  vi.mocked(evaluateSessionReviewReadiness).mockReset();
  vi.mocked(maybeAutoApprovePlanStage).mockReset();
  vi.mocked(maybeAutoApprovePlanStage).mockResolvedValue({ status: "skipped" });
});

describe("review-ready hold reconcile", () => {
  it("reads only active holds, least recently observed first", async () => {
    const { admin, query } = adminWith([]);
    await reconcileReviewReadyHolds(admin as never, { limit: 5 });
    expect(admin.from).toHaveBeenCalledWith("session_pr_sync");
    expect(query.not).toHaveBeenCalledWith("review_hold_started_at", "is", null);
    expect(query.is).toHaveBeenCalledWith("review_hold_released_at", null);
    expect(query.order).toHaveBeenNthCalledWith(1, "review_hold_observed_at", {
      ascending: true,
      nullsFirst: true,
    });
    expect(query.limit).toHaveBeenCalledWith(5);
  });

  it("releases a review-ready session bound to the consumed observation", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements: code,
      evaluation: { state: "review_ready", blockers: [] },
      sourceObservationId: "obs-1",
    });
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    const result = await reconcileReviewReadyHolds(admin as never);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("settle_session_review_hold", {
      p_session_id: "session-1",
      p_artifact_id: "artifact-1",
      p_decision: "review_ready",
      p_blockers: [],
      p_source_observation_id: "obs-1",
    });
    expect(result).toMatchObject({ evaluated: 1, released: 1 });
    expect(maybeAutoApprovePlanStage).toHaveBeenCalledExactlyOnceWith(admin, "session-1");
  });

  it("keeps holding while checks are pending and records the classified reason", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements: code,
      evaluation: {
        state: "checking",
        blockers: [{ code: "github_check_pending", requirement: "e2e" }],
      },
      sourceObservationId: "obs-1",
    });
    const { admin, rpc } = adminWith([row]);
    const result = await reconcileReviewReadyHolds(admin as never);
    expect(rpc.mock.calls[0][1]).toMatchObject({
      p_decision: "hold",
      p_blockers: [{ code: "github_check_pending", requirement: "e2e", class: "wait" }],
    });
    expect(result).toMatchObject({ held: 1, released: 0 });
    expect(maybeAutoApprovePlanStage).not.toHaveBeenCalled();
  });

  it("releases as not waiting when only failed checks remain", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements: code,
      evaluation: {
        state: "blocked",
        blockers: [{ code: "github_check_failed", requirement: "lint" }],
      },
      sourceObservationId: "obs-1",
    });
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    await reconcileReviewReadyHolds(admin as never);
    expect(rpc.mock.calls[0][1]).toMatchObject({
      p_decision: "not_waiting",
      p_blockers: [{ code: "github_check_failed", requirement: "lint", class: "repairable" }],
    });
  });

  it.each([
    [
      "an evaluation error",
      () => Promise.reject(new Error("db down")),
      "review_ready_evaluation_failed",
    ],
    ["a missing policy", () => Promise.resolve(null), "delivery_policy_missing"],
    [
      "a non-code policy",
      () =>
        Promise.resolve({
          requirements: analysis,
          evaluation: { state: "review_ready" as const, blockers: [] },
          sourceObservationId: null,
        }),
      "delivery_policy_not_code",
    ],
    [
      "an unknown state",
      () =>
        Promise.resolve({
          requirements: code,
          evaluation: {
            state: "unknown" as const,
            blockers: [{ code: "github_access_unavailable" }],
          },
          sourceObservationId: "obs-1",
        }),
      "github_access_unavailable",
    ],
    [
      "a merged PR",
      () =>
        Promise.resolve({
          requirements: code,
          evaluation: { state: "merged" as const, blockers: [] },
          sourceObservationId: "obs-1",
        }),
      "github_pr_merged",
    ],
  ])("fails open on %s", async (_label, evaluate, blocker) => {
    vi.mocked(evaluateSessionReviewReadiness).mockImplementation(evaluate as never);
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    await reconcileReviewReadyHolds(admin as never);
    expect(rpc.mock.calls[0][1]).toMatchObject({
      p_decision: "fail_open",
      p_blockers: [{ code: blocker, class: "human_only" }],
    });
  });

  it("stores a blocker list the settle RPC accepts, keeping the reason it is waiting", async () => {
    const failed = Array.from({ length: 63 }, (_, index) => ({
      code: "github_check_failed",
      requirement: `${"é".repeat(190)} ${index}`,
    }));
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements: code,
      evaluation: {
        state: "blocked",
        blockers: [...failed, { code: "github_check_pending", requirement: "slow e2e" }],
      },
      sourceObservationId: "observation-1",
    } as never);
    const { admin, rpc } = adminWith([row]);
    const result = await reconcileReviewReadyHolds(admin as never);
    expect(result.held).toBe(1);
    const args = rpc.mock.calls[0][1];
    expect(args.p_decision).toBe("hold");
    const stored = args.p_blockers as Array<{ code: string; requirement?: string; class: string }>;
    expect(stored[0]).toEqual({
      code: "github_check_pending",
      requirement: "slow e2e",
      class: "wait",
    });
    expect(stored.length).toBeLessThan(64);
    expect(new TextEncoder().encode(JSON.stringify(stored)).byteLength).toBeLessThanOrEqual(12_000);
  });

  it("stores short blocker lists unchanged", () => {
    const blockers = [
      { code: "github_check_pending", requirement: "CI", class: "wait" as const },
      { code: "github_check_failed", requirement: "lint", class: "repairable" as const },
    ];
    expect(storedReviewHoldBlockers(blockers)).toEqual(blockers);
  });

  it("counts stale and already-settled holds as skipped and continues past RPC errors", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements: code,
      evaluation: { state: "review_ready", blockers: [] },
      sourceObservationId: "obs-1",
    });
    const outcomes = [
      { data: "stale", error: null },
      { data: null, error: { code: "XX000" } },
      { data: "not_held", error: null },
    ];
    const { admin } = adminWith(
      [row, { ...row, session_id: "session-2" }, { ...row, session_id: "session-3" }],
      () => outcomes.shift()!,
    );
    expect(await reconcileReviewReadyHolds(admin as never)).toEqual({
      evaluated: 3,
      held: 0,
      released: 0,
      skipped: 2,
      failed: 1,
    });
  });

  it("does not let a failed plan auto-approval fail the drain", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements: code,
      evaluation: { state: "review_ready", blockers: [] },
      sourceObservationId: "obs-1",
    });
    vi.mocked(maybeAutoApprovePlanStage).mockRejectedValue(new Error("approval failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { admin } = adminWith([row], () => ({ data: "released", error: null }));
    try {
      await expect(reconcileReviewReadyHolds(admin as never)).resolves.toMatchObject({
        released: 1,
      });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "[review-ready-hold] plan auto-approval deferred",
        { sessionId: "session-1", error: "Error: approval failed" },
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("throws when holds cannot be listed, leaving release to the deadline sweep", async () => {
    const { admin } = adminWith([], undefined, { message: "down" });
    await expect(reconcileReviewReadyHolds(admin as never)).rejects.toThrow(
      "Review-ready holds are unavailable.",
    );
  });
});

describe("review-ready hold automatic CI repair", () => {
  const failing = {
    requirements: code,
    evaluation: {
      state: "blocked" as const,
      blockers: [{ code: "github_check_failed", requirement: "lint" }],
    },
    sourceObservationId: "obs-1",
  };
  const driver = (
    options: Record<string, boolean> = { ci_failure: true },
    start: () => Promise<{ outcome: string }> = async () => ({ outcome: "started" }),
  ) => ({ options: vi.fn(async () => options), start: vi.fn(start) });

  it("starts a repair instead of settling when the pipeline opted in", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(failing);
    const repair = driver();
    const { admin, rpc } = adminWith([row]);
    const result = await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
    expect(repair.start).toHaveBeenCalledExactlyOnceWith({
      sessionId: "session-1",
      artifactId: "artifact-1",
      observationId: "obs-1",
      decision: expect.objectContaining({ decision: "repair", reason: "ci_failure" }),
      reviewThreads: [],
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(result).toMatchObject({ evaluated: 1, repairing: 1, released: 0 });
  });

  it.each([
    ["the pipeline has not opted in", driver({})],
    [
      "the RPC reports the setting is off",
      driver(undefined, async () => ({ outcome: "disabled" })),
    ],
    [
      "the observation has no failed check a repair could use",
      driver(undefined, async () => ({ outcome: "not_applicable" })),
    ],
    [
      "the driver fails",
      driver(undefined, async () => {
        throw new Error("github down");
      }),
    ],
  ])("settles as not waiting when %s", async (_label, repair) => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(failing);
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "settle_session_review_hold",
      expect.objectContaining({ p_decision: "not_waiting" }),
    );
  });

  it("counts a skipped repair as released, since the RPC released the hold", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(failing);
    const repair = driver(undefined, async () => ({ outcome: "skipped" }));
    const { admin, rpc } = adminWith([row]);
    const result = await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
    expect(rpc).not.toHaveBeenCalled();
    expect(result).toMatchObject({ released: 1 });
    expect(maybeAutoApprovePlanStage).toHaveBeenCalledWith(admin, "session-1");
  });

  it("reports a failed plan auto-approval after a repair driver releases the hold", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(failing);
    vi.mocked(maybeAutoApprovePlanStage).mockRejectedValue(new Error("approval failed"));
    // A skipped repair means the RPC released the hold.
    const repair = driver(undefined, async () => ({ outcome: "skipped" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { admin } = adminWith([row]);
    try {
      await expect(
        reconcileReviewReadyHolds(admin as never, { repair: repair as never }),
      ).resolves.toMatchObject({ released: 1 });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "[review-ready-hold] plan auto-approval deferred",
        { sessionId: "session-1", error: "Error: approval failed" },
      );
    } finally {
      warn.mockRestore();
    }
  });

  it.each(["not_held", "stale", "busy"])(
    "leaves the hold alone when the RPC says %s",
    async (outcome) => {
      vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(failing);
      const repair = driver(undefined, async () => ({ outcome }));
      const { admin, rpc } = adminWith([row]);
      const result = await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
      expect(rpc).not.toHaveBeenCalled();
      expect(result).toMatchObject({ skipped: 1 });
    },
  );

  it("never consults the driver while checks run or on fail-open, and never starts without CI failures", async () => {
    const repair = driver();
    for (const evaluation of [
      {
        state: "checking" as const,
        blockers: [{ code: "github_check_failed" }, { code: "github_check_pending" }],
      },
      {
        state: "unknown" as const,
        blockers: [{ code: "github_check_failed" }, { code: "github_refresh_failed" }],
      },
    ]) {
      vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
        requirements: code,
        evaluation,
        sourceObservationId: "obs-1",
      });
      const { admin } = adminWith([row]);
      await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
    }
    expect(repair.options).not.toHaveBeenCalled();
    // A releasing decision reads the opt-ins (the automated-review gate needs
    // them) but starts nothing without a failure the pipeline opted into.
    for (const evaluation of [
      { state: "blocked" as const, blockers: [{ code: "github_merge_conflict" }] },
      { state: "review_ready" as const, blockers: [] },
    ]) {
      vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
        requirements: code,
        evaluation,
        sourceObservationId: "obs-1",
      });
      const { admin } = adminWith([row]);
      await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
    }
    expect(repair.start).not.toHaveBeenCalled();
  });

  it("does not repair without the consumed observation", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      ...failing,
      sourceObservationId: null,
    });
    const repair = driver();
    const { admin } = adminWith([row]);
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never });
    expect(repair.start).not.toHaveBeenCalled();
  });
});

describe("review-ready hold automated-review gate", () => {
  const now = new Date("2026-12-08T01:00:00Z");
  const botThread = {
    id: "PRRT_1",
    isResolved: false,
    isOutdated: false,
    path: "src/a.ts",
    line: 4,
    root: {
      databaseId: 10,
      authorType: "Bot" as const,
      authorLogin: "reviewbot",
      self: false,
      createdAt: "2026-12-08T00:00:00Z",
    },
    comments: [],
    commentCount: 1,
  };
  const readiness = (
    overrides: { startedAt?: string; threads?: (typeof botThread)[] } = {},
    evaluation: { state: "review_ready" | "blocked"; blockers: { code: string }[] } = {
      state: "review_ready",
      blockers: [],
    },
  ) => ({
    requirements: code,
    evaluation,
    sourceObservationId: "obs-1",
    reviewThreads: { detail: true, threads: overrides.threads ?? [botThread], undescribed: 0 },
    holdWindow: {
      startedAt: overrides.startedAt ?? "2026-12-08T00:00:00Z",
      deadlineAt: "2026-12-08T02:00:00Z",
    },
  });
  const driver = (options: Record<string, boolean>, addressed = new Map<string, number>()) => ({
    options: vi.fn(async () => options),
    addressedReviewThreads: vi.fn(async () => addressed),
    start: vi.fn(async () => ({ outcome: "started" })),
  });

  it("is off unless the pipeline opted in: a bot thread alone never holds", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(readiness());
    const repair = driver({ ci_failure: true });
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never, now: () => now });
    expect(repair.addressedReviewThreads).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith(
      "settle_session_review_hold",
      expect.objectContaining({ p_decision: "review_ready" }),
    );
  });

  it("holds through the quiet period after the head was published", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(
      readiness({ startedAt: "2026-12-08T00:59:00Z", threads: [] }),
    );
    const repair = driver({ review_comments: true });
    const { admin, rpc } = adminWith([row]);
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never, now: () => now });
    expect(rpc).toHaveBeenCalledWith(
      "settle_session_review_hold",
      expect.objectContaining({
        p_decision: "hold",
        p_blockers: [{ code: "github_automated_review_settling", class: "wait" }],
      }),
    );
    expect(repair.start).not.toHaveBeenCalled();
  });

  it("starts one repair with the unaddressed bot threads", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(readiness());
    const repair = driver({ review_comments: true });
    const { admin, rpc } = adminWith([row]);
    const result = await reconcileReviewReadyHolds(admin as never, {
      repair: repair as never,
      now: () => now,
    });
    expect(repair.start).toHaveBeenCalledExactlyOnceWith({
      sessionId: "session-1",
      artifactId: "artifact-1",
      observationId: "obs-1",
      decision: expect.objectContaining({
        reason: "review_comments",
        reasons: ["review_comments"],
      }),
      reviewThreads: [botThread],
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(result).toMatchObject({ repairing: 1 });
  });

  it("combines failed CI and bot threads into one repair", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(
      readiness({}, { state: "blocked", blockers: [{ code: "github_check_failed" }] }),
    );
    const repair = driver({ ci_failure: true, review_comments: true });
    const { admin } = adminWith([row]);
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never, now: () => now });
    expect(repair.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        decision: expect.objectContaining({
          reason: "ci_failure",
          reasons: ["ci_failure", "review_comments"],
        }),
        reviewThreads: [botThread],
      }),
    );
  });

  it("releases once every bot thread is addressed", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(readiness());
    const repair = driver({ review_comments: true }, new Map([["PRRT_1", 10]]));
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never, now: () => now });
    expect(repair.start).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith(
      "settle_session_review_hold",
      expect.objectContaining({ p_decision: "review_ready", p_source_observation_id: "obs-1" }),
    );
  });

  it("fails open when the recorded dispositions cannot be read", async () => {
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue(readiness());
    const repair = driver({ review_comments: true });
    repair.addressedReviewThreads.mockRejectedValue(new Error("db down"));
    const { admin, rpc } = adminWith([row], () => ({ data: "released", error: null }));
    await reconcileReviewReadyHolds(admin as never, { repair: repair as never, now: () => now });
    expect(repair.start).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith(
      "settle_session_review_hold",
      expect.objectContaining({
        p_decision: "fail_open",
        p_blockers: [{ code: "review_ready_evaluation_failed", class: "human_only" }],
      }),
    );
  });
});
