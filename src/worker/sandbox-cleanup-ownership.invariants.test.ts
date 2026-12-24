import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxConnection } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

const NOW = Date.parse("2026-06-01T12:00:00Z");
const HOUR = 3_600_000;

type Row = Record<string, unknown>;

/** The provider SDK drivers are the I/O edge; the dispatch and every ownership check are real. */
const provider = vi.hoisted(() => ({
  connection: undefined as unknown,
  driver: { listRunning: vi.fn(), stopById: vi.fn() },
}));
vi.mock("@/lib/sandbox/vercel", () => ({ vercelSandboxDriver: provider.driver }));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: provider.driver }));
vi.mock("@/lib/sandbox/daytona", () => ({ daytonaSandboxDriver: provider.driver }));
vi.mock("@/lib/sandbox-connections/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandbox-connections/server")>()),
  loadAllConnectedSandboxConnections: async () => [
    { connection: provider.connection, workspaceId: "workspace-1" },
  ],
}));

import { stopVercelWorkspaceOwnedSandboxes } from "@/lib/sandbox-connections/cleanup";
import {
  SandboxConnectionActiveWorkError,
  stopWorkspaceOwnedSandboxes,
} from "@/lib/sandbox-connections/server";

import { reapOrphanSandboxes } from "./sandbox-reaper";

const E2B = { credentials: { apiKey: "key" }, provider: "e2b", revision: "revision-1" } as const;
const VERCEL = {
  credentials: { projectId: "project-1", teamId: "team-1", token: "token" },
  provider: "vercel",
  revision: "revision-1",
} as const;

const OPEN = ["queued", "started", "running"];
const status = fc.constantFrom("queued", "started", "running", "success", "error", "canceled");

/** One job, how long ago a worker last claimed it, and the run each attempt left behind. */
const history = fc.record({
  heartbeatAge: fc.constantFrom(null, 0, 60_000, 60_001),
  jobStatus: fc.oneof({ weight: 2, arbitrary: fc.constant("success") }, status),
  runs: fc.array(fc.oneof({ weight: 3, arbitrary: fc.constant("success") }, status), {
    maxLength: 3,
    minLength: 1,
  }),
});
type History = typeof history extends fc.Arbitrary<infer T> ? T : never;

function world(histories: History[], connection: SandboxConnection) {
  const vercel = connection.provider === "vercel" ? connection.credentials : null;
  const runs = histories.flatMap(({ heartbeatAge, jobStatus, runs: statuses }, job) =>
    statuses.map((runStatus, index) => {
      const lastAttempt = index === statuses.length - 1;
      return {
        /** The attempt a live worker is still delivering, though its run already succeeded. */
        delivering:
          runStatus === "success" &&
          lastAttempt &&
          (OPEN.includes(jobStatus) ||
            (jobStatus === "success" && heartbeatAge !== null && heartbeatAge <= 60_000)),
        open: OPEN.includes(runStatus),
        row: {
          agent_job_id: `job-${job}`,
          attempt_count: index + 1,
          id: `run-${job}-${index}`,
          sandbox_connection_revision: connection.revision,
          sandbox_id: `sandbox-${job}-${index}`,
          sandbox_provider: connection.provider,
          sandbox_vercel_project_id: vercel?.projectId ?? null,
          sandbox_vercel_team_id: vercel?.teamId ?? null,
          session_id: `session-${job}`,
          source_recovery_required: false,
          status: runStatus,
          workspace_id: "workspace-1",
        },
      };
    }),
  );
  const tables: Record<string, Row[]> = {
    agent_jobs: histories.map(({ jobStatus, runs: statuses }, job) => ({
      attempt_count: statuses.length,
      id: `job-${job}`,
      status: jobStatus,
    })),
    agent_runs: runs.map(({ row }) => row),
    codex_device_auth_flows: [],
    sandbox_capability_checks: [],
    worker_heartbeats: histories.flatMap(({ heartbeatAge }, job) =>
      heartbeatAge === null
        ? []
        : [
            {
              active_job_ids: [`job-${job}`],
              last_heartbeat_at: new Date(NOW - heartbeatAge).toISOString(),
            },
          ],
    ),
  };
  const admin = {
    from: (table: string) => {
      const filters: ((row: Row) => boolean)[] = [];
      const where = (matches: (row: Row) => boolean) => (filters.push(matches), query);
      const query = {
        eq: (key: string, value: unknown) => where((row) => row[key] === value),
        gte: (key: string, value: string) => where((row) => String(row[key]) >= value),
        in: (key: string, values: unknown[]) => where((row) => values.includes(row[key])),
        select: () => query,
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({
            data: tables[table]!.filter((row) => filters.every((matches) => matches(row))),
            error: null,
          }).then(resolve),
      };
      return query;
    },
  } as unknown as SupabaseClient<Database>;
  return { admin, runs };
}

/** What a cleanup did: the sandboxes it stopped, and whether it refused to go on. */
async function observe(
  histories: History[],
  connection: SandboxConnection,
  cleanup: (admin: SupabaseClient<Database>) => Promise<unknown>,
) {
  const { admin, runs } = world(histories, connection);
  const stopped: string[] = [];
  provider.connection = connection;
  provider.driver.listRunning.mockResolvedValue(
    runs.map(({ row }) => ({ createdAt: NOW - HOUR, id: row.sandbox_id, status: "running" })),
  );
  provider.driver.stopById.mockImplementation(async (id: string) => void stopped.push(id));
  let refused = false;
  try {
    await cleanup(admin);
  } catch (error) {
    if (!(error instanceof SandboxConnectionActiveWorkError)) throw error;
    refused = true;
  }
  return { refused, runs, stopped: stopped.sort() };
}

const idle = (runs: ReturnType<typeof world>["runs"]) =>
  runs
    .filter(({ delivering, open }) => !delivering && !open)
    .map(({ row }) => row.sandbox_id)
    .sort();
const histories = fc.array(history, { maxLength: 3, minLength: 1 });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("sandbox cleanup of finished runs", () => {
  // Fix: c4f1053b (#541)
  it("past its grace period and with no source to recover, the reaper stops the sandbox of every ended run except a successful one whose exact attempt an open job, or a succeeded job with a fresh worker heartbeat, still claims", async () => {
    await fc.assert(
      fc.asyncProperty(histories, async (input) => {
        const { refused, runs, stopped } = await observe(input, E2B, reapOrphanSandboxes);
        expect({ refused, stopped }).toEqual({ refused: false, stopped: idle(runs) });
      }),
      { numRuns: 200 },
    );
  });

  // Fix: c4f1053b (#541)
  it("with no source to recover, retiring a Vercel connection refuses, stopping nothing, exactly while a successful run of the workspace is still claimed that way, and otherwise stops every sandbox of an ended run", async () => {
    await fc.assert(
      fc.asyncProperty(histories, async (input) => {
        const { refused, runs, stopped } = await observe(input, VERCEL, (admin) =>
          stopVercelWorkspaceOwnedSandboxes({
            admin,
            connection: VERCEL,
            workspaceId: "workspace-1",
          }),
        );
        const claimed = runs.some(({ delivering }) => delivering);
        expect({ refused, stopped }).toEqual({
          refused: claimed,
          stopped: claimed ? [] : idle(runs),
        });
      }),
      { numRuns: 200 },
    );
  });

  // Fix: c4f1053b (#541)
  it("with no source to recover, retiring an E2B connection refuses, stopping nothing, exactly while a run is open or a successful one is still claimed that way, and otherwise stops every recorded sandbox", async () => {
    await fc.assert(
      fc.asyncProperty(histories, async (input) => {
        const { refused, runs, stopped } = await observe(input, E2B, (admin) =>
          stopWorkspaceOwnedSandboxes({ admin, connection: E2B, workspaceId: "workspace-1" }),
        );
        const busy = runs.some(({ delivering, open }) => delivering || open);
        expect({ refused, stopped }).toEqual({ refused: busy, stopped: busy ? [] : idle(runs) });
      }),
      { numRuns: 200 },
    );
  });
});
