import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const providerCalls = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/sandbox", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox")>()),
  listRunningSandboxes: async (input: { workspaceId: string }) => {
    providerCalls.push(`list ${input.workspaceId}`);
    return [{ id: `${input.workspaceId}/sandbox`, createdAt: 0 }];
  },
  stopSandboxById: async (sandboxId: string) => {
    providerCalls.push(`stop ${sandboxId}`);
    return true;
  },
}));
vi.mock("@/lib/secrets/crypto", () => ({ decryptSecretValue: (value: string) => value }));
// The checks run for real unless a test overrides one.
vi.mock("@/worker/stall-detector", async (original) => {
  const actual = await original<typeof import("@/worker/stall-detector")>();
  return { ...actual, sweepStalledRuns: vi.fn(actual.sweepStalledRuns) };
});
vi.mock("@/worker/reconciler", async (original) => {
  const actual = await original<typeof import("@/worker/reconciler")>();
  return { ...actual, reconcileLinearState: vi.fn(actual.reconcileLinearState) };
});
vi.mock("@/features/github/pr-verification-service", async (original) => {
  const actual = await original<typeof import("@/features/github/pr-verification-service")>();
  return {
    ...actual,
    reconcileGitHubPrVerification: vi.fn(actual.reconcileGitHubPrVerification),
  };
});

import { reconcileGitHubPrVerification } from "@/features/github/pr-verification-service";
import { runMaintenanceTick } from "@/lib/maintenance/service";
import { reconcileLinearState } from "@/worker/reconciler";
import { sweepStalledRuns } from "@/worker/stall-detector";

type Row = Record<string, unknown>;

const longAgo = "2020-01-01T00:00:00Z";
/** One stalled attempt, one linked session and one connected sandbox provider per workspace. */
function tenantRows(workspaceId: string): Record<string, Row[]> {
  const id = (name: string) => `${workspaceId}/${name}`;
  const run = {
    id: id("run"),
    workspace_id: workspaceId,
    session_id: id("session"),
    agent_job_id: id("job"),
    attempt_count: 1,
    created_at: longAgo,
    last_activity_at: longAgo,
    source_recovery_required: false,
    status: "running",
    sandbox_id: id("sandbox"),
    sandbox_provider: "e2b",
    sandbox_connection_revision: "revision",
    sandbox_vercel_team_id: null,
    sandbox_vercel_project_id: null,
  };
  return {
    agent_jobs: [
      {
        id: id("job"),
        workspace_id: workspaceId,
        session_id: id("session"),
        attempt_count: 1,
        status: "running",
        created_at: longAgo,
        started_at: longAgo,
      },
    ],
    agent_runs: [run],
    sessions: [
      {
        id: id("session"),
        workspace_id: workspaceId,
        linear_issue_id: id("issue"),
        phase_status: "in_progress",
        archived_at: null,
      },
    ],
    workspace_e2b_sandbox_connections: [
      {
        workspace_id: workspaceId,
        status: "connected",
        connection_revision: "revision",
        encrypted_api_key: id("key"),
        api_key_preview: "…",
      },
    ],
  };
}

/** A shared database: a query sees every workspace's rows unless it filters them. */
function database(workspaceIds: string[]) {
  const tables: Record<string, Row[]> = {};
  for (const workspaceId of workspaceIds)
    for (const [table, rows] of Object.entries(tenantRows(workspaceId)))
      (tables[table] ??= []).push(...rows);
  const calls: Array<{ call: string; touched: string }> = [];
  const admin = {
    rpc: (name: string, args: Row) => {
      calls.push({ call: name, touched: JSON.stringify(args) });
      if (name === "fail_stalled_session_job_attempt")
        for (const run of tables.agent_runs!) if (run.id === args.p_run_id) run.status = "error";
      const data =
        name === "fail_stalled_session_job_attempt"
          ? "error"
          : name === "read_linear_automation_span_cursor" ||
              name === "commit_linear_automation_span_page"
            ? [{ after_session_id: null, generation: 0 }]
            : null;
      const result = Promise.resolve({ data, error: null });
      return Object.assign(result, { abortSignal: () => result });
    },
    from: (table: string) => {
      const tests: Array<(row: Row) => boolean> = [];
      const read = () => {
        const rows = (tables[table] ?? []).filter((row) => tests.every((test) => test(row)));
        calls.push(...rows.map((row) => ({ call: table, touched: String(row.workspace_id) })));
        return rows.map((row) => ({ ...row }));
      };
      const query: Record<string, unknown> = {
        eq: (column: string, value: unknown) => (tests.push((row) => row[column] === value), query),
        is: (column: string, value: unknown) => (tests.push((row) => row[column] === value), query),
        neq: (column: string, value: unknown) => (
          tests.push((row) => row[column] !== value),
          query
        ),
        in: (column: string, values: unknown[]) => (
          tests.push((row) => values.includes(row[column])),
          query
        ),
        insert: async (row: Row) => {
          calls.push({ call: `insert ${table}`, touched: JSON.stringify(row) });
          return { error: null };
        },
        maybeSingle: async () => ({ data: read()[0] ?? null, error: null }),
        then: (...args: Parameters<Promise<unknown>["then"]>) =>
          Promise.resolve({ data: read(), error: null }).then(...args),
      };
      for (const step of ["select", "order", "range", "limit", "gt", "gte"])
        query[step] = () => query;
      return query;
    },
  };
  return { admin: admin as never, calls };
}

beforeEach(() => {
  providerCalls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const workspaceIds = fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 4 });

describe("runMaintenanceTick invariants", () => {
  // Fix: 68c67523 (#814)
  it("touches only the requested workspace's rows, jobs and sandboxes, whatever other workspaces hold", async () => {
    await fc.assert(
      fc.asyncProperty(workspaceIds, async (ids) => {
        providerCalls.length = 0;
        const [workspaceId, ...others] = ids as [string, ...string[]];
        const { admin, calls } = database(ids);
        const response = await runMaintenanceTick({ admin, workspaceId });

        const foreign = (text: string) => others.some((other) => text.includes(other));
        expect(providerCalls.filter(foreign)).toEqual([]);
        expect(calls.filter(({ touched }) => !touched.includes(workspaceId))).toEqual([]);
        expect(calls.filter(({ touched }) => foreign(touched))).toEqual([]);
        expect(foreign(JSON.stringify(response))).toBe(false);
        // The tick did real work: it retired the stalled run and stopped its sandbox.
        expect(response.cleanup).toMatchObject({
          stalledRunIds: [`${workspaceId}/run`],
          stoppedSandboxIds: [`${workspaceId}/sandbox`],
        });
      }),
      { numRuns: 30 },
    );
  });

  // Fix: 68c67523 (#814)
  it("rejects every workspace id that is not a UUID before reading or writing anything", async () => {
    const invalidId = fc.oneof(
      fc.constantFrom("", " ", "*", "null"),
      fc.string(),
      fc.uuid().map((id) => id.slice(1)),
      fc.uuid().map((id) => `${id}0`),
    );
    await fc.assert(
      fc.asyncProperty(workspaceIds, invalidId, async (ids, workspaceId) => {
        providerCalls.length = 0;
        const { admin, calls } = database(ids);
        const outcome = await runMaintenanceTick({ admin, workspaceId }).then(
          () => "accepted",
          () => "rejected",
        );
        expect(calls).toEqual([]);
        expect(providerCalls).toEqual([]);
        expect(outcome).toBe("rejected");
      }),
    );
  });

  // Fix: 68c67523 (#814)
  it("reports the result of every finished check and null for every failed one, for all combinations of failures", async () => {
    const ids = fc.array(fc.uuid(), { maxLength: 3 });
    const counts = fc.record({ checked: fc.nat(99), refreshed: fc.nat(99), failed: fc.nat(99) });
    const linear = fc.record({
      checked: fc.nat(99),
      canceled: fc.nat(99),
      rateLimited: fc.boolean(),
    });
    for (let failures = 0; failures < 8; failures++) {
      const fails = [1, 2, 4].map((bit) => (failures & bit) !== 0);
      await fc.assert(
        fc.asyncProperty(
          fc.record({ run: ids, retried: ids, terminal: ids, sandbox: ids }),
          linear,
          counts,
          fc.uuid(),
          async (stalled, reconciliation, githubVerification, workspaceId) => {
            const settle = <T>(failed: boolean | undefined, value: T) =>
              failed ? Promise.reject(new Error("check failed")) : Promise.resolve(value);
            vi.mocked(sweepStalledRuns).mockImplementationOnce(() =>
              settle(fails[0], {
                stalledRunIds: stalled.run,
                retriedJobIds: stalled.retried,
                stalledJobIds: stalled.terminal,
                stoppedSandboxIds: stalled.sandbox,
                claimedAttemptKeys: [],
                events: [],
                counts: {
                  claimedAttempts: 0,
                  heartbeatProtected: 0,
                  retried: 0,
                  terminal: 0,
                  publicationAcksRecovered: 0,
                  sandboxesStopped: 0,
                  incompleteSteps: 0,
                },
              }),
            );
            vi.mocked(reconcileLinearState).mockImplementationOnce(() =>
              settle(fails[1], reconciliation),
            );
            vi.mocked(reconcileGitHubPrVerification).mockImplementationOnce(() =>
              settle(fails[2], githubVerification),
            );

            const response = await runMaintenanceTick({
              admin: {} as never,
              workspaceId,
            }).catch(() => "whole tick failed");
            expect(response).toEqual({
              cleanup: fails[0]
                ? null
                : {
                    stalledRunIds: stalled.run,
                    retriedJobIds: stalled.retried,
                    terminalErroredJobIds: stalled.terminal,
                    stoppedSandboxIds: stalled.sandbox,
                  },
              reconciliation: fails[1] ? null : reconciliation,
              githubVerification: fails[2] ? null : githubVerification,
            });
          },
        ),
        { numRuns: 10 },
      );
    }
  });
});
