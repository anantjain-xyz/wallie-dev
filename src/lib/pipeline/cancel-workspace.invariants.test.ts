import fc from "fast-check";
import { beforeEach, expect, it, vi } from "vitest";

import { postgrestClient } from "../../../test/support/postgrest";

const stopSandboxById = vi.hoisted(() => vi.fn<(sandboxId: string) => Promise<boolean>>());
vi.mock("@/lib/sandbox", () => ({ stopSandboxById }));
vi.mock("@/lib/sandbox-connections/server", () => ({ loadWorkspaceSandboxConnection: vi.fn() }));

import { cancelWorkspaceWork } from "./cancel";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const runId = (index: number) => `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`;

beforeEach(() => {
  stopSandboxById.mockResolvedValue(true);
});

it("canceling a workspace's work stops the sandbox of every finished run, however many there are", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.integer({ min: 0, max: 300 }), fc.constantFrom(500, 501, 1_100)),
      async (count) => {
        stopSandboxById.mockClear();
        const sandboxes = Array.from({ length: count }, (_, index) => `sandbox-${index}`);
        const admin = postgrestClient({
          sessions: [],
          agent_runs: sandboxes.map((sandbox_id, index) => ({
            agent_job_id: `job-${index}`,
            id: runId(index),
            sandbox_connection_revision: null,
            sandbox_id,
            sandbox_provider: "fake",
            sandbox_vercel_project_id: null,
            sandbox_vercel_team_id: null,
            status: "success",
            workspace_id: workspaceId,
          })),
        });

        const result = await cancelWorkspaceWork(admin, {
          reason: "Workspace deleted.",
          workspaceId,
        });

        expect(result.stoppedSandboxIds.sort()).toEqual([...sandboxes].sort());
        expect(stopSandboxById).toHaveBeenCalledTimes(count);
      },
    ),
    { examples: [[201], [501]], numRuns: 12 },
  );
});
