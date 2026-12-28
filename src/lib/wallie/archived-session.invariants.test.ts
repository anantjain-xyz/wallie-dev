import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));

import { Constants } from "@/lib/supabase/database.types";
import { retryWallieRun } from "@/lib/wallie/service";

type RetryInput = Parameters<typeof retryWallieRun>[0];

const { agent_run_status: RUN_STATUSES, pipeline_phase_status: PHASES } = Constants.public.Enums;
const FINISHED = ["success", "error", "canceled"];

/** A client whose reads return one fixed row per table and record that they happened. */
function client(rows: Record<string, unknown>, reads: string[] = []) {
  return {
    from(table: string) {
      reads.push(table);
      const query = {
        eq: () => query,
        in: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        order: () => query,
        select: () => query,
      };
      return query;
    },
  };
}

describe("retryWallieRun", () => {
  // Fix: 19c463d6 (#200)
  it("refuses every finished run of an archived session, in every phase, before using the admin client", async () => {
    const cases = PHASES.flatMap((phase_status) =>
      RUN_STATUSES.filter((status) => FINISHED.includes(status)).map((status) => ({
        phase_status,
        status,
      })),
    );
    for (const { phase_status, status } of cases) {
      const outcome = async (archived_at: string | null) => {
        const adminReads: string[] = [];
        const run = { id: "run-1", run_type: "project", session_id: "session-1", status };
        const input = {
          // An active run answers the retry, so an accepted retry needs no further setup.
          admin: client({ agent_runs: { agent_job_id: "job-2", id: "run-2" } }, adminReads),
          requestedByMemberId: "member-1",
          runId: "run-1",
          supabase: client({
            agent_runs: { ...run, workspace_id: "ws-1" },
            sessions: { archived_at, id: "session-1", phase_status, workspace_id: "ws-1" },
          }),
          workspace: { id: "ws-1" },
        } as unknown as RetryInput;
        const answer = await retryWallieRun(input).then(
          ({ jobId }) => `accepted with ${jobId}`,
          (error: { code?: string; statusCode?: number }) => `${error.statusCode} ${error.code}`,
        );
        return { adminReads, answer };
      };
      expect({ phase_status, status, ...(await outcome("2026-12-01T00:00:00Z")) }).toEqual({
        adminReads: [],
        // Final approval also sets the archive time, so a finished session answers complete.
        answer: `409 ${phase_status === "approved" ? "session_not_runnable" : "session_archived"}`,
        phase_status,
        status,
      });
      expect({ phase_status, ...(await outcome(null)) }).toMatchObject({
        answer: phase_status === "approved" ? "409 session_not_runnable" : "accepted with job-2",
        phase_status,
      });
    }
  });
});
