import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { handleApproval } = vi.hoisted(() => ({ handleApproval: vi.fn() }));

vi.mock("./approval", () => ({ handleApproval }));
vi.mock("@/lib/wallie/service", () => ({ resolveQueuedRunConfig: async () => ({}) }));
vi.mock("./pr-readiness", () => ({ evaluateSessionPrReadiness: async () => undefined }));

import {
  drainAutoApprovedPlanStages,
  isRetryableApprovalFailure,
  maybeAutoApprovePlanStage,
} from "./auto-approve-plan";

const session = {
  artifact_review_revision: 4,
  archived_at: null,
  auto_approve_plan_attempted_artifact_id: null,
  auto_approve_plan_stage_id: "stage-plan",
  created_at: "2026-12-01T00:00:00.000Z",
  creator_member_id: "member-1",
  current_artifact_id: "artifact-1",
  current_artifact_version: 2,
  current_stage_id: "stage-plan",
  execution_purpose: "production",
  id: "session-1",
  phase_status: "awaiting_review",
  updated_at: "2026-12-01T00:00:00.000Z",
  workspace_id: "workspace-1",
};

function sessionAdmin(row: typeof session | null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  const select = vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle })) }));
  const markAttempted = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn(() => ({ eq: vi.fn(() => ({ eq: markAttempted })) }));
  return { admin: { from: vi.fn(() => ({ select, update })) }, markAttempted };
}

function drainAdmin(pages: unknown[][], row: typeof session | null = session) {
  let page = 0;
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  const query = {
    eq: vi.fn(() => query),
    is: vi.fn(() => query),
    maybeSingle,
    not: vi.fn(() => query),
    order: vi.fn(() => query),
    range: vi.fn(async () => ({ data: pages[page++] ?? [], error: null })),
    select: vi.fn(() => query),
  };
  const update = vi.fn(() => ({
    eq: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })),
  }));
  return { admin: { from: vi.fn(() => ({ select: query.select, update })) }, query };
}

describe("maybeAutoApprovePlanStage", () => {
  beforeEach(() => handleApproval.mockReset());

  it("approves the pinned plan artifact as the creator", async () => {
    handleApproval.mockResolvedValue({ jobId: "job-build", success: true });
    const { admin } = sessionAdmin(session);

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      jobId: "job-build",
      status: "approved",
    });
    expect(handleApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        approverMemberId: "member-1",
        expectedArtifactId: "artifact-1",
        expectedReviewRevision: 4,
        expectedStageId: "stage-plan",
        expectedWorkspaceId: "workspace-1",
        sessionId: "session-1",
        version: 2,
      }),
    );
  });

  it("records a permanent refusal so maintenance does not spin", async () => {
    handleApproval.mockResolvedValue({ error: "blocked", errorCode: "PT428", success: false });
    const { admin, markAttempted } = sessionAdmin(session);

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      code: "PT428",
      status: "refused",
    });
    expect(markAttempted).toHaveBeenCalledOnce();
  });

  it("leaves a transient preparation failure eligible for retry", async () => {
    handleApproval.mockResolvedValue({
      error: "prep",
      errorCode: "approval_preparation_failed",
      success: false,
    });
    const { admin, markAttempted } = sessionAdmin(session);

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      code: "approval_preparation_failed",
      status: "retry",
    });
    expect(markAttempted).not.toHaveBeenCalled();
  });

  it.each(["40001", "40P01", "55P03", "08006", "53300", "57P01", "PGRST003"])(
    "leaves transient database failure %s eligible for retry",
    async (errorCode) => {
      handleApproval.mockResolvedValue({ error: "db", errorCode, success: false });
      const { admin, markAttempted } = sessionAdmin(session);

      await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
        code: errorCode,
        status: "retry",
      });
      expect(markAttempted).not.toHaveBeenCalled();
    },
  );

  it("skips sessions that are not awaiting plan review", async () => {
    const { admin } = sessionAdmin({ ...session, phase_status: "in_progress" });

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      status: "skipped",
    });
    expect(handleApproval).not.toHaveBeenCalled();
  });
});

describe("an approval request against PostgREST", () => {
  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("./approval")>("./approval");
    handleApproval.mockReset().mockImplementation(actual.handleApproval);
  });

  function approvalAgainst(respond: () => Response) {
    const marked: unknown[] = [];
    const admin = createClient("https://supabase.invalid", "test-only", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (request, init) => {
          const entry = new URL(String(request)).pathname.split("/").at(-1);
          if (entry === "approve_session_stage") return respond();
          if (entry !== "sessions") throw new Error(`Unexpected request ${entry}.`);
          if (init?.method === "PATCH") {
            marked.push(JSON.parse(String(init.body)));
            return new Response(null, { status: 204 });
          }
          return Response.json([session]);
        },
      },
    });
    return { approve: () => maybeAutoApprovePlanStage(admin as never, session.id), marked };
  }

  it.each([
    [
      "a dropped connection",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
    ["a gateway error page", () => new Response("<html>Bad gateway</html>", { status: 502 })],
  ])("stays armed after %s", async (_, respond) => {
    const { approve, marked } = approvalAgainst(respond);
    await expect(approve()).resolves.toEqual({ code: "approval_request_failed", status: "retry" });
    expect(marked).toEqual([]);
  });

  it("is refused for good when it approves no row", async () => {
    const { approve, marked } = approvalAgainst(() => Response.json([]));
    await expect(approve()).resolves.toEqual({ code: undefined, status: "refused" });
    expect(marked).toEqual([{ auto_approve_plan_attempted_artifact_id: "artifact-1" }]);
  });
});

describe("isRetryableApprovalFailure", () => {
  it("does not retry permanent or missing codes", () => {
    expect(isRetryableApprovalFailure("44001")).toBe(false);
    expect(isRetryableApprovalFailure("PT423")).toBe(false);
    expect(isRetryableApprovalFailure("42501")).toBe(false);
    expect(isRetryableApprovalFailure(undefined)).toBe(false);
  });
});

describe("drainAutoApprovedPlanStages", () => {
  // Vitest calls a function that a hook returns, so do not return the mock.
  beforeEach(() => {
    handleApproval.mockReset();
  });

  it("sweeps eligible pending sessions", async () => {
    handleApproval.mockResolvedValue({ success: true });
    const { admin } = drainAdmin([
      [
        {
          id: "session-1",
          auto_approve_plan_stage_id: "stage-plan",
          current_artifact_id: "artifact-1",
          auto_approve_plan_attempted_artifact_id: null,
          current_stage_id: "stage-plan",
        },
      ],
    ]);

    await expect(drainAutoApprovedPlanStages(admin as never)).resolves.toEqual({
      approved: 1,
      refused: 0,
      retry: 0,
      skipped: 0,
    });
  });

  it("approves every newer plan in the same sweep, however many older ones cannot be prepared, and logs those", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("returns" as const, "throws" as const), { maxLength: 60 }),
        fc.integer({ min: 1, max: 9 }),
        async (stuck, waiting) => {
          warn.mockClear();
          const sessions = [
            ...stuck.map((_, index) => `stuck-${index}`),
            ...Array.from({ length: waiting }, (_, index) => `waiting-${index}`),
          ].map((id) => ({ ...session, id }));
          handleApproval.mockReset().mockImplementation(async ({ sessionId }) => {
            if (sessionId.startsWith("waiting")) return { success: true };
            if (stuck[Number(sessionId.split("-")[1])] === "throws")
              throw { code: "57014", message: "statement timeout" };
            return { error: "prep", errorCode: "approval_preparation_failed", success: false };
          });
          const admin = {
            from: () => {
              let one = "";
              const query = {
                eq: (column: string, value: string) => (
                  (one = column === "id" ? value : one),
                  query
                ),
                is: () => query,
                maybeSingle: async () => ({
                  data: sessions.find(({ id }) => id === one),
                  error: null,
                }),
                not: () => query,
                order: () => query,
                range: async (from: number, to: number) => ({
                  data: sessions.slice(from, to + 1),
                  error: null,
                }),
                select: () => query,
              };
              return query;
            },
          };
          expect(await drainAutoApprovedPlanStages(admin as never)).toEqual({
            approved: waiting,
            refused: 0,
            retry: stuck.length,
            skipped: 0,
          });
          expect(warn.mock.calls.map(([, detail]) => detail)).toEqual(
            stuck.map((how, index) => ({
              sessionId: `stuck-${index}`,
              ...(how === "throws"
                ? { error: "statement timeout" }
                : { code: "approval_preparation_failed" }),
            })),
          );
        },
      ),
      { numRuns: 30, examples: [[Array(10).fill("returns"), 1]] },
    );
  });

  it("pages past sessions that already advanced or were refused", async () => {
    handleApproval.mockResolvedValue({ success: true });
    const ineligible = Array.from({ length: 50 }, (_, index) => ({
      id: `done-${index}`,
      auto_approve_plan_stage_id: "stage-plan",
      current_artifact_id: "artifact-done",
      auto_approve_plan_attempted_artifact_id: index % 2 === 0 ? "artifact-done" : null,
      current_stage_id: "stage-build",
    }));
    const { admin, query } = drainAdmin([
      ineligible,
      [
        {
          id: "session-1",
          auto_approve_plan_stage_id: "stage-plan",
          current_artifact_id: "artifact-1",
          auto_approve_plan_attempted_artifact_id: null,
          current_stage_id: "stage-plan",
        },
      ],
    ]);

    await expect(drainAutoApprovedPlanStages(admin as never, { limit: 1 })).resolves.toEqual({
      approved: 1,
      refused: 0,
      retry: 0,
      skipped: 0,
    });
    expect(query.range).toHaveBeenCalledTimes(2);
    expect(handleApproval).toHaveBeenCalledOnce();
  });
});
