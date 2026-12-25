import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  startWork: vi.fn(),
}));

vi.mock("@/lib/wallie/service", () => ({
  retryWallieRun: async () => {
    mocked.startWork();
    return { created: false, jobId: null, run: null };
  },
  WallieActionError: class extends Error {},
}));
vi.mock("@/lib/pipeline/processor", () => ({
  handleApproval: async () => {
    mocked.startWork();
    return { success: false, errorCode: "PT412" };
  },
}));
vi.mock("@/lib/sessions/follow-up-command", () => ({
  followUpSessionCommand: async () => {
    mocked.startWork();
    return { success: false, error: "Version mismatch" };
  },
}));
vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadPinnedFactoryExecution: async () => ({
    stages: [{ id: "stage", anyoneCanApprove: true, approverMemberIds: [], name: "Plan" }],
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.getSupabaseUserOrNull }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { POST as retryRun } from "@/app/api/agent-runs/[runId]/retry/route";
import { POST as reviewStage } from "@/app/api/sessions/[sessionId]/phase-action/route";

import { clearRateLimitsForTesting } from "./rate-limit";

const id = "a1b2c3d4-0001-4000-8000-000000000001";
const windowMs = 60_000;

type Caller = { user: string; workspace: string };

/** Signs the caller in at the Supabase edge, for either route. */
function signIn({ user, workspace }: Caller) {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: { currentMember: { id: user }, user: { id: user }, workspace: { id: workspace } },
  });
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: user });
  const rowOf = (table: string) =>
    table === "sessions"
      ? { id, workspace_id: workspace, phase_status: "awaiting_review", current_stage_id: "stage" }
      : { id: user, role: "member" };
  mocked.createSupabaseServerClient.mockResolvedValue({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: rowOf(table), error: null }),
      };
      return query;
    },
  });
}

function post(body: unknown) {
  return new Request("http://localhost/api", { body: JSON.stringify(body), method: "POST" });
}
const review = (body: Record<string, unknown>) =>
  reviewStage(
    post({ artifactId: id, stageId: id, version: 1, expectedReviewRevision: 1, ...body }),
    { params: Promise.resolve({ sessionId: id }) },
  );

const routes: [string, number, () => Promise<Response>][] = [
  [
    "run retry",
    10,
    () => retryRun(post({ workspaceId: id }), { params: Promise.resolve({ runId: id }) }),
  ],
  ["stage approval", 30, () => review({ action: "approve" })],
  ["stage rejection", 30, () => review({ action: "reject", feedbackText: "Change it" })],
];

const callers: Caller[] = [
  { user: "ada", workspace: "one" },
  { user: "ada", workspace: "two" },
  { user: "bob", workspace: "one" },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("rate limited routes", () => {
  // Fix: 2242e68d (#48)
  it.each(routes)(
    "%s starts work for at most its cap (%i) of one member's requests in any minute, and none for a refused one",
    async (_name, cap, send) => {
      const request = fc.record({
        // The first caller sends most requests, so every schedule passes the cap.
        caller: fc.constantFrom(0, 0, 0, 0, 1, 2),
        gapMs: fc.oneof(
          { weight: 40, arbitrary: fc.constantFrom(0, 1, 40) },
          { weight: 1, arbitrary: fc.constantFrom(windowMs / 2, windowMs - 1, windowMs) },
        ),
      });
      let refused = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(request, { minLength: cap * 2, maxLength: cap * 4, size: "max" }),
          async (schedule) => {
            clearRateLimitsForTesting();
            let now = 1_800_000_000_000;
            const started: { at: number; caller: number }[] = [];
            for (const { caller, gapMs } of schedule) {
              now += gapMs;
              vi.setSystemTime(now);
              signIn(callers[caller]!);
              mocked.startWork.mockClear();
              const response = await send();
              const recent = started.filter(
                (work) => work.caller === caller && work.at > now - windowMs,
              );
              const allowed = recent.length < cap;
              expect(
                mocked.startWork,
                `request ${recent.length + 1} in a minute`,
              ).toHaveBeenCalledTimes(allowed ? 1 : 0);
              expect(response.status === 429).toBe(!allowed);
              if (allowed) started.push({ at: now, caller });
              else refused += 1;
            }
          },
        ),
        { numRuns: 25 },
      );
      expect(refused).toBeGreaterThan(0);
    },
  );
});
