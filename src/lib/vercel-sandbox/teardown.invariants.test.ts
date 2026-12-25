import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  cancelWorkspaceWork: vi.fn(),
  loadWorkspaceSandboxConnection: vi.fn(),
  stopSandboxById: vi.fn(),
}));

vi.mock("@/lib/pipeline/cancel", () => ({ cancelWorkspaceWork: mocked.cancelWorkspaceWork }));
vi.mock("@/lib/sandbox", () => ({ stopSandboxById: mocked.stopSandboxById }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: mocked.loadWorkspaceSandboxConnection,
  providerLabel: (provider: string) => provider,
  SandboxConnectionActiveWorkError: class extends Error {},
}));

import { stopWorkspaceProviderSandboxes } from "./teardown";

const providers: SandboxProvider[] = ["vercel", "e2b", "daytona"];
const workspaceId = "workspace-1";
const now = Date.parse("2026-10-11T00:00:00.000Z");
const day = 24 * 60 * 60_000;

type Row = Record<string, string | null>;

type Query = {
  eq: (column: string, value: string) => Query;
  gt: (column: string, value: string) => Query;
  gte: (column: string, value: string) => Query;
  in: (column: string, values: string[]) => Query;
  limit: (count: number) => Query;
  maybeSingle: () => Promise<{ data: Row | null; error: null }>;
  not: (column: string) => Query;
  order: (column: string) => Query;
  select: () => Query;
  then: (resolve: (value: { data: Row[]; error: null }) => unknown) => unknown;
};

/** Answers PostgREST-style filters from in-memory rows, so a skipped row is a filter's doing. */
function fakeAdmin(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let limit = 1_000;
    const compare = (column: string, keep: (cell: string) => boolean): Query => {
      rows = rows.filter((row) => {
        const cell = row[column];
        return cell != null && keep(cell);
      });
      return query;
    };
    const query: Query = {
      eq: (column, value) => compare(column, (cell) => cell === value),
      gt: (column, value) => compare(column, (cell) => cell > value),
      gte: (column, value) => compare(column, (cell) => cell >= value),
      in: (column, values) => compare(column, (cell) => values.includes(cell)),
      limit: (count) => {
        limit = count;
        return query;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      not: (column) => compare(column, () => true),
      order: (column) => {
        rows.sort((left, right) => (left[column]! < right[column]! ? -1 : 1));
        return query;
      },
      select: () => query,
      then: (resolve) => resolve({ data: rows.slice(0, limit), error: null }),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient<Database>;
}

const owner = fc.record({
  ageDays: fc.constantFrom(0, 1, 30, 400),
  provider: fc.constantFrom(...providers),
  receipt: fc.boolean(),
  revision: fc.oneof(
    { weight: 12, arbitrary: fc.constant("current") },
    { weight: 1, arbitrary: fc.constant("older") },
  ),
  sandboxId: fc.oneof(
    { weight: 8, arbitrary: fc.integer({ min: 1, max: 5 }).map((id) => `sandbox-${id}`) },
    { weight: 1, arbitrary: fc.constantFrom("provisioning:1", null) },
  ),
  status: fc.constantFrom("running", "starting", "prompted", "success", "error", "expired"),
  table: fc.constantFrom("sandbox_capability_checks", "codex_device_auth_flows"),
  workspace: fc.constantFrom(workspaceId, workspaceId, workspaceId, "workspace-2"),
});

describe("workspace sandbox teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Fix: 9e530929 (#560)
  it("stops every recorded sandbox that has no cleanup receipt, for every status, age, provider and page, or fails when its credentials are gone", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(owner, { minLength: 1, maxLength: 8 }),
        fc.subarray(providers, { minLength: 2 }),
        fc.constantFrom(0, 0, 0, 99, 100, 230),
        fc.array(fc.constantFrom("sandbox-1", "sandbox-2", "sandbox-3"), { maxLength: 2 }),
        async (owners, connected, earlierRows, stoppedRuns) => {
          mocked.stopSandboxById.mockReset().mockResolvedValue(undefined);
          mocked.cancelWorkspaceWork.mockResolvedValue({
            canceledJobIds: [],
            canceledRunIds: [],
            stoppedSandboxIds: stoppedRuns,
          });
          mocked.loadWorkspaceSandboxConnection.mockImplementation(
            async (_admin: unknown, _workspaceId: string, provider: SandboxProvider) =>
              connected.includes(provider)
                ? { connection: { credentials: {}, provider, revision: "current" } }
                : null,
          );
          const earlier = connected.length ? earlierRows : 0;
          const all = [
            // Older rows fill whole pages in front of the generated ones.
            ...Array.from({ length: earlier }, (_, index) => ({
              ageDays: 90,
              provider: connected[0]!,
              receipt: false,
              revision: "current",
              sandboxId: `old-${index}`,
              status: "success",
              table: "sandbox_capability_checks",
              workspace: workspaceId,
            })),
            ...owners,
          ];
          const tables: Record<string, Row[]> = { workspace_sandbox_cleanup_receipts: [] };
          all.forEach((row, index) => {
            const at = new Date(now - row.ageDays * day).toISOString();
            (tables[row.table] ??= []).push({
              checked_at: at,
              created_at: at,
              id: String(index).padStart(6, "0"),
              sandbox_connection_revision: row.revision,
              sandbox_id: row.sandboxId,
              sandbox_provider: row.provider,
              status: row.status,
              workspace_id: row.workspace,
            });
            if (row.receipt) {
              tables.workspace_sandbox_cleanup_receipts!.push({
                connection_revision: row.revision,
                provider: row.provider,
                sandbox_id: row.sandboxId,
                workspace_id: row.workspace,
              });
            }
          });

          const key = (row: { provider: string; revision: string; sandboxId: string | null }) =>
            `${row.provider}:${row.revision}:${row.sandboxId}`;
          const receipts = new Set(
            all.filter((row) => row.receipt && row.workspace === workspaceId).map(key),
          );
          const owed = all.filter(
            (row) =>
              row.workspace === workspaceId &&
              row.sandboxId?.startsWith("provisioning:") === false &&
              !receipts.has(key(row)),
          );
          const unreachable = owed.some(
            (row) => row.revision !== "current" || !connected.includes(row.provider),
          );

          const outcome = await stopWorkspaceProviderSandboxes(fakeAdmin(tables), workspaceId).then(
            () => "finished",
            () => "failed",
          );

          expect(outcome).toBe(unreachable ? "failed" : "finished");
          if (unreachable) return;
          const stopped = mocked.stopSandboxById.mock.calls.map(
            ([sandboxId, { connection }]) =>
              `${connection.provider}:${connection.revision}:${sandboxId}`,
          );
          expect(stopped.sort()).toEqual([...new Set(owed.map(key))].sort());
        },
      ),
      { numRuns: 300 },
    );
  });
});
