import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  requireWorkspaceAccessById: vi.fn(),
  retryWallieRun: vi.fn(),
}));

vi.mock("@/features/wallie/server", () => ({ loadAttemptOrdinalForRun: async () => 1 }));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: async () => ({ response: null }) }));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));
// Only the retry preconditions are replaced; the enqueue and its receipt are real.
vi.mock("@/lib/wallie/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wallie/service")>()),
  retryWallieRun: mocked.retryWallieRun,
}));

import { Constants, type Tables } from "@/lib/supabase/database.types";
import { enqueueSessionJobWithRun } from "@/lib/wallie/service";

import { POST } from "./route";

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const RETRIED_RUN_ID = "33333333-3333-4333-8333-333333333333";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const RUN_ID = "55555555-5555-4555-8555-555555555555";
const ACTIVE = ["queued", "started", "running"];

type Admin = Parameters<typeof enqueueSessionJobWithRun>[0]["admin"];
type RunStatus = Tables<"agent_runs">["status"];

/** The run linked to the active job: none, linked but not visible, or in some status. */
const RUN_STATES = ["none", "not visible", ...Constants.public.Enums.agent_run_status] as const;
type RunState = (typeof RUN_STATES)[number];

function adminWith(input: { created: boolean; jobId: string; runState: RunState }): Admin {
  const run =
    input.runState === "none" || input.runState === "not visible"
      ? null
      : {
          created_at: "2026-10-02T00:00:00Z",
          id: RUN_ID,
          model_name: "gpt-5.5",
          model_provider: "codex",
          run_type: "code",
          session_id: SESSION_ID,
          stage_slug: "plan",
          status: input.runState satisfies RunStatus,
          workspace_id: WORKSPACE_ID,
        };
  return {
    from: (table: string) => {
      const query = {
        eq: () => query,
        in: () => query,
        maybeSingle: async () => ({ data: table === "agent_runs" ? run : null, error: null }),
        select: () => query,
        then: (resolve: (result: { data: never[]; error: null }) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return query;
    },
    rpc: async () => ({
      data: [
        {
          created: input.created,
          job_id: input.jobId,
          run_id: input.runState === "none" ? null : RUN_ID,
        },
      ],
      error: null,
    }),
  } as unknown as Admin;
}

describe("POST /api/agent-runs/[runId]/retry", () => {
  const cases = RUN_STATES.flatMap((runState) =>
    [true, false].map((created) => ({ created, runState })),
  );

  // Fix: 083b6a1d (#538)
  it.each(cases)(
    "accepts the retry with the active job's id whatever its run: $runState, created $created",
    async ({ created, runState }) => {
      mocked.requireWorkspaceAccessById.mockResolvedValue({
        context: {
          currentMember: { id: "member" },
          user: { id: "user" },
          workspace: { id: WORKSPACE_ID },
        },
        ok: true,
      });
      await fc.assert(
        fc.asyncProperty(fc.uuid(), async (jobId) => {
          mocked.retryWallieRun.mockImplementation(({ runId }: { runId: string }) =>
            enqueueSessionJobWithRun({
              admin: adminWith({ created, jobId, runState }),
              requestedByMemberId: "member",
              retryRunId: runId,
              runType: "code",
              session: {
                current_stage_id: "stage",
                id: SESSION_ID,
                workspace_id: WORKSPACE_ID,
              },
              triggerType: "manual_retry",
            }),
          );

          const response = await POST(
            new Request(`http://localhost/api/agent-runs/${RETRIED_RUN_ID}/retry`, {
              body: JSON.stringify({ workspaceId: WORKSPACE_ID }),
              method: "POST",
            }),
            { params: Promise.resolve({ runId: RETRIED_RUN_ID }) },
          );

          const body = (await response.json()) as { jobId?: string; run?: { id: string } | null };
          expect({ body, ok: response.ok }).toMatchObject({ body: { jobId }, ok: true });
          expect(body.run?.id ?? null).toBe(ACTIVE.includes(runState) ? RUN_ID : null);
        }),
        { numRuns: 5 },
      );
    },
  );
});
