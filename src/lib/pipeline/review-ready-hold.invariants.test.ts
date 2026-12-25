import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deliveryRequirementsSchema } from "@/lib/delivery-policy/contracts";
import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/pipeline/pr-readiness", () => ({ evaluateSessionReviewReadiness: vi.fn() }));

import { evaluateSessionReviewReadiness } from "@/lib/pipeline/pr-readiness";
import type { ReviewRepairDriver } from "@/lib/pipeline/review-repair";
import { reconcileReviewReadyHolds } from "./review-ready-hold";

const secret = "ghp_0123456789abcdefghijABCDEFGHIJ012345";
const requirements = deliveryRequirementsSchema.parse({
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

/** Holds in the database, and the sessions whose plan auto-approval cannot be read. */
function fakeAdmin(
  sessions: { id: string; released: boolean }[],
  failures: Map<string, { kind: "rejection" | "error result"; error: unknown }>,
) {
  const query = (table: string) => {
    let id = "";
    const chain = {
      select: () => chain,
      not: () => chain,
      is: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => chain,
      eq: (_column: string, value: string) => {
        id = value;
        return chain;
      },
      then: <T>(resolve: (value: unknown) => T, reject: (reason: unknown) => T) =>
        Promise.resolve()
          .then(() => {
            if (table === "session_pr_sync")
              return {
                data: sessions.map((session) => ({
                  session_id: session.id,
                  review_hold_artifact_id: "artifact",
                })),
                error: null,
              };
            const failure = failures.get(id);
            if (failure?.kind === "rejection") throw failure.error;
            return { data: null, error: failure?.error ?? null };
          })
          .then(resolve, reject),
    };
    return chain;
  };
  return {
    from: query,
    rpc: async (_name: string, args: { p_session_id: string }) => ({
      data: sessions.find(({ id }) => id === args.p_session_id)?.released ? "released" : "held",
      error: null,
    }),
  } as unknown as SupabaseClient<Database>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("review-ready hold reconciliation", () => {
  // Fix: 2f9e0d55 (#1172)
  it("logs every failed plan auto-approval after a released hold, without its credentials, and still counts the release", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // A failed check that repair skips makes the repair RPC release the hold; else settlement does.
    vi.mocked(evaluateSessionReviewReadiness).mockResolvedValue({
      requirements,
      evaluation: {
        state: "blocked",
        blockers: [{ code: "github_check_failed", requirement: "CI" }],
      },
      sourceObservationId: "observation",
    });
    const session = fc.record({
      release: fc.constantFrom("settlement", "repair", "none"),
      approval: fc.constantFrom("rejection", "error result", "ok"),
      shape: fc.constantFrom("Error", "plain object"),
      text: fc.string({ maxLength: 20 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(session, { minLength: 1, maxLength: 5 }), async (inputs) => {
        warn.mockClear();
        const sessions = inputs.map((input, index) => ({ ...input, id: `session-${index}` }));
        const failures = new Map<string, { kind: "rejection" | "error result"; error: unknown }>();
        for (const { id, approval, shape, text } of sessions) {
          const message = `read failed ${text} Authorization: Bearer ${secret}`;
          if (approval !== "ok")
            failures.set(id, {
              kind: approval,
              error: shape === "Error" ? new Error(message) : { message, code: "XX000" },
            });
        }
        const repair: ReviewRepairDriver = {
          options: async () => ({ ci_failure: true }),
          addressedReviewThreads: async () => new Map(),
          start: async ({ sessionId }) => ({
            outcome:
              sessions.find(({ id }) => id === sessionId)?.release === "repair"
                ? "skipped"
                : "disabled",
          }),
        };
        const result = await reconcileReviewReadyHolds(
          fakeAdmin(
            sessions.map(({ id, release }) => ({ id, released: release === "settlement" })),
            failures,
          ),
          { repair },
        );
        const released = sessions.filter(({ release }) => release !== "none");
        expect(result).toMatchObject({ released: released.length, failed: 0 });
        expect(warn.mock.calls).toEqual(
          released
            .filter(({ approval }) => approval !== "ok")
            .map(({ id }) => [
              "[review-ready-hold] plan auto-approval deferred",
              { sessionId: id, error: expect.stringContaining("read failed") },
            ]),
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
      }),
      { numRuns: 100 },
    );
  });
});
