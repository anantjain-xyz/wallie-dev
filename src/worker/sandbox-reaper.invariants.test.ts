import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RunningSandboxSummary, SandboxConnection } from "@/lib/sandbox/types";

const MINUTE = 60_000;
const NOW = Date.parse("2026-06-01T12:00:00Z");

type Row = Record<string, unknown>;

/** The three provider SDK drivers are the I/O edge; everything between them and the reaper is real. */
const provider = vi.hoisted(() => {
  const driver = {
    listRunning: vi.fn(),
    stopById: vi.fn(),
  };
  return { connections: vi.fn(), driver };
});
vi.mock("@/lib/sandbox/vercel", () => ({ vercelSandboxDriver: provider.driver }));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: provider.driver }));
vi.mock("@/lib/sandbox/daytona", () => ({ daytonaSandboxDriver: provider.driver }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadAllConnectedSandboxConnections: provider.connections,
}));

import { reapOrphanSandboxes } from "./sandbox-reaper";

function connect(name: SandboxConnection["provider"], index: number): SandboxConnection {
  const revision = `revision-${index}`;
  switch (name) {
    case "vercel":
      return {
        provider: name,
        revision,
        credentials: { projectId: `project-${index}`, teamId: "team", token: `secret-${index}` },
      };
    case "e2b":
      return { provider: name, revision, credentials: { apiKey: `secret-${index}` } };
    case "daytona":
      return { provider: name, revision, credentials: { apiKey: `secret-${index}` } };
  }
}

/** Tables that apply every filter the reaper sends; an unreadable one answers with an error. */
function database(tables: Record<string, Row[]>, unreadable: readonly string[] = []) {
  return {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      const where = (matches: (row: Row) => boolean) => (filters.push(matches), query);
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => where((row) => row[key] === value),
        in: (key: string, values: unknown[]) => where((row) => values.includes(row[key])),
        gte: (key: string, value: string) =>
          where((row) => Date.parse(String(row[key])) >= Date.parse(value)),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve(
            unreadable.includes(table)
              ? { data: null, error: { message: "database unavailable" } }
              : {
                  data: tables[table]!.filter((row) => filters.every((matches) => matches(row))),
                  error: null,
                },
          ).then(resolve),
      };
      return query;
    },
  };
}

const ago = (ms: number) => new Date(NOW - ms).toISOString();

const runOwner = fc.record({
  table: fc.constant("agent_runs" as const),
  status: fc.constantFrom("queued", "started", "running", "success", "error", "canceled"),
  sourceNeeded: fc.oneof({ weight: 6, arbitrary: fc.constant(false) }, fc.constant(true)),
  job: fc.option(
    fc.record({
      status: fc.constantFrom("queued", "started", "running", "success", "error", "canceled"),
      sameAttempt: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, fc.constant(false)),
      heartbeatAge: fc.constantFrom(null, 0, MINUTE, MINUTE + 1),
    }),
    { nil: null },
  ),
});
const checkOwner = fc.record({
  table: fc.constant("sandbox_capability_checks" as const),
  status: fc.constantFrom("running", "success", "error"),
  checkedAgo: fc.constantFrom(0, 59 * MINUTE, 60 * MINUTE, 60 * MINUTE + 1, 24 * 60 * MINUTE),
});
const signInOwner = fc.record({
  table: fc.constant("codex_device_auth_flows" as const),
  status: fc.constantFrom("starting", "prompted", "authenticated", "canceled", "error", "expired"),
  expiresIn: fc.constantFrom(-60 * MINUTE, -1, 1, 15 * MINUTE),
});
type Generated<A> = A extends fc.Arbitrary<infer T> ? T : never;
type Owner = Generated<typeof runOwner | typeof checkOwner | typeof signInOwner>;

/** Whether recorded work can still need its sandbox. */
function needsSandbox(owner: Owner): boolean {
  switch (owner.table) {
    case "agent_runs": {
      const { job } = owner;
      if (["queued", "started", "running"].includes(owner.status) || owner.sourceNeeded)
        return true;
      // A published run keeps its sandbox while its own attempt is still delivering.
      if (owner.status !== "success" || !job?.sameAttempt) return false;
      return (
        ["queued", "started", "running"].includes(job.status) ||
        (job.status === "success" && job.heartbeatAge !== null && job.heartbeatAge <= MINUTE)
      );
    }
    case "sandbox_capability_checks":
      return owner.status === "running" && owner.checkedAgo <= 60 * MINUTE;
    case "codex_device_auth_flows":
      return ["starting", "prompted"].includes(owner.status) && owner.expiresIn > 0;
  }
}

const providerName = fc.constantFrom("vercel" as const, "e2b" as const, "daytona" as const);
const age = fc.constantFrom(0, 5 * MINUTE - 1, 5 * MINUTE, 5 * MINUTE + 1, 120 * MINUTE);

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Runs a sweep to its end, moving the clock past any provider call that hangs. */
async function reap(admin: unknown) {
  let done = false;
  const sweep = reapOrphanSandboxes(admin as never).finally(() => {
    done = true;
  });
  await settle();
  await settle();
  while (!done) {
    await vi.advanceTimersByTimeAsync(65_000);
    await settle();
  }
  return sweep;
}

/** A failure a provider call can end in, including never answering at all. */
const outcome = fc.oneof(
  { weight: 3, arbitrary: fc.constant("answers" as const) },
  { weight: 2, arbitrary: fc.constant("rejects" as const) },
  { weight: 1, arbitrary: fc.constant("hangs" as const) },
);
function perform<T>(how: "answers" | "rejects" | "hangs", value: T, secret: string): Promise<T> {
  if (how === "answers") return Promise.resolve(value);
  if (how === "hangs") return new Promise(() => {});
  return Promise.reject(new Error(`provider refused key ${secret}`));
}
const secretOf = (connection: SandboxConnection) =>
  connection.provider === "vercel" ? connection.credentials.token : connection.credentials.apiKey;

/** A finished run for each sandbox, so that every one of them is an orphan. */
const finishedRuns = (
  sandboxes: { id: string }[],
  connection: SandboxConnection,
  workspaceId: string,
) =>
  sandboxes.map(({ id }) => ({
    id: `run-${id}`,
    session_id: `session-${id}`,
    sandbox_id: id,
    status: "error",
    agent_job_id: null,
    attempt_count: 1,
    source_recovery_required: false,
    workspace_id: workspaceId,
    sandbox_provider: connection.provider,
    sandbox_connection_revision: connection.revision,
  }));

describe("sandbox reaper invariants", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  // Fix: 04fd262f (#42), 0566fa3e (#1268)
  it("a sweep stops exactly the sandboxes past the grace window that Wallie recorded and no run, check or sign-in still needs", async () => {
    const sandbox = fc.record({
      age,
      owners: fc.oneof(
        { weight: 1, arbitrary: fc.constant<Owner[]>([]) },
        {
          weight: 6,
          arbitrary: fc.array(fc.oneof(runOwner, checkOwner, signInOwner), {
            minLength: 1,
            maxLength: 2,
          }),
        },
      ),
      // Rows written under another workspace or an earlier credential do not prove ownership.
      recordedFor: fc.oneof(
        { weight: 6, arbitrary: fc.constant("this connection" as const) },
        { weight: 1, arbitrary: fc.constantFrom("another workspace" as const, "old key" as const) },
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({ name: providerName, sandboxes: fc.array(sandbox, { maxLength: 5 }) }),
          { minLength: 1, maxLength: 3 },
        ),
        fc.oneof(
          { weight: 6, arbitrary: fc.constant<string[]>([]) },
          {
            weight: 1,
            arbitrary: fc.subarray(
              ["agent_runs", "sandbox_capability_checks", "codex_device_auth_flows"],
              { minLength: 1 },
            ),
          },
        ),
        async (connections, unreadable) => {
          const tables: Record<string, Row[]> = {
            agent_runs: [],
            sandbox_capability_checks: [],
            codex_device_auth_flows: [],
            agent_jobs: [],
            worker_heartbeats: [],
          };
          const listed = new Map<string, RunningSandboxSummary[]>();
          const orphans: string[] = [];
          let unchecked = false;
          let sequence = 0;
          const connected = connections.map(({ name, sandboxes }, index) => {
            const connection = connect(name, index);
            const workspaceId = `workspace-${index}`;
            listed.set(
              connection.revision,
              sandboxes.map((item) => {
                const id = `sandbox-${++sequence}`;
                for (const owner of item.owners) {
                  const row: Row = {
                    id: `owner-${++sequence}`,
                    sandbox_id: id,
                    status: owner.status,
                    workspace_id:
                      item.recordedFor === "another workspace" ? "workspace-x" : workspaceId,
                    sandbox_provider: name,
                    sandbox_connection_revision:
                      item.recordedFor === "old key" ? "revision-x" : connection.revision,
                  };
                  if (owner.table === "agent_runs") {
                    row.session_id = `session-${sequence}`;
                    row.source_recovery_required = owner.sourceNeeded;
                    row.attempt_count = 2;
                    row.agent_job_id = owner.job ? `job-${sequence}` : null;
                    if (owner.job) {
                      tables.agent_jobs!.push({
                        id: row.agent_job_id,
                        status: owner.job.status,
                        attempt_count: owner.job.sameAttempt ? 2 : 3,
                      });
                      if (owner.job.heartbeatAge !== null) {
                        tables.worker_heartbeats!.push({
                          active_job_ids: [row.agent_job_id],
                          last_heartbeat_at: ago(owner.job.heartbeatAge),
                        });
                      }
                    }
                  } else if (owner.table === "sandbox_capability_checks") {
                    row.checked_at = ago(owner.checkedAgo);
                  } else {
                    row.expires_at = ago(-owner.expiresIn);
                  }
                  tables[owner.table]!.push(row);
                }
                const pastGrace = item.age >= 5 * MINUTE;
                if (pastGrace && unreadable.length > 0) unchecked = true;
                if (
                  pastGrace &&
                  unreadable.length === 0 &&
                  item.recordedFor === "this connection" &&
                  item.owners.length > 0 &&
                  !item.owners.some(needsSandbox)
                ) {
                  orphans.push(id);
                }
                return { id, status: "running" as const, createdAt: NOW - item.age };
              }),
            );
            return { connection, workspaceId };
          });
          provider.connections.mockResolvedValue(connected);
          provider.driver.listRunning.mockImplementation(async (connection: SandboxConnection) =>
            listed.get(connection.revision),
          );
          const stopped: string[] = [];
          provider.driver.stopById.mockImplementation(async (id: string) => void stopped.push(id));

          const result = await reap(database(tables, unreadable));

          expect(stopped.sort()).toEqual(orphans.sort());
          expect([...result.reapedSandboxIds].sort()).toEqual(orphans);
          expect(result.incomplete ?? false).toBe(unchecked);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: f88aa0be (#1147)
  it("a sandbox is reported reaped exactly when its provider confirmed the stop, and every other attempt is reported failed", async () => {
    await fc.assert(
      fc.asyncProperty(
        providerName,
        fc.array(outcome, { minLength: 1, maxLength: 6 }),
        async (name, outcomes) => {
          const connection = connect(name, 1);
          const sandboxes = outcomes.map((how, index) => ({
            how,
            id: `sandbox-${index}`,
            status: "running" as const,
            createdAt: NOW - 60 * MINUTE,
          }));
          provider.connections.mockResolvedValue([{ connection, workspaceId: "workspace-1" }]);
          provider.driver.listRunning.mockResolvedValue(sandboxes);
          provider.driver.stopById.mockImplementation((id: string) =>
            perform(
              sandboxes.find((sandbox) => sandbox.id === id)!.how,
              undefined,
              secretOf(connection),
            ),
          );
          const runs = finishedRuns(sandboxes, connection, "workspace-1");

          vi.setSystemTime(NOW);
          const result = await reap(
            database({
              agent_runs: runs,
              sandbox_capability_checks: [],
              codex_device_auth_flows: [],
            }),
          );

          const stopped = sandboxes.filter((item) => item.how === "answers").map(({ id }) => id);
          const failed = sandboxes.filter((item) => item.how !== "answers").map(({ id }) => id);
          expect(result.reapedSandboxIds).toEqual(stopped);
          expect(result.stopFailed).toBe(failed.length);
          expect(result.connections).toEqual([
            expect.objectContaining({
              status: "listed",
              stopped: stopped.length,
              stopFailed: failed.length,
            }),
          ]);
          const reported = (event: string) =>
            result.events.flatMap((item) =>
              item.event === event && "sandboxId" in item ? [item.sandboxId] : [],
            );
          expect(reported("orphan_reaped")).toEqual(stopped);
          expect(reported("orphan_stop_failed")).toEqual(failed);
          expect(JSON.stringify(result)).not.toContain(secretOf(connection));
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: f88aa0be (#1147)
  it("a connection whose listing fails is reported as failed, never as listed with nothing running", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ name: providerName, how: outcome, running: fc.nat(2) }), {
          minLength: 1,
          maxLength: 5,
        }),
        async (plans) => {
          const connected = plans.map((plan, index) => ({
            ...plan,
            connection: connect(plan.name, index),
            workspaceId: `workspace-${index}`,
            sandboxes: Array.from({ length: plan.running }, (_, item) => ({
              id: `sandbox-${index}-${item}`,
              status: "running" as const,
              createdAt: NOW - 60 * MINUTE,
            })),
          }));
          provider.connections.mockResolvedValue(connected);
          provider.driver.listRunning.mockImplementation((connection: SandboxConnection) => {
            const plan = connected.find((item) => item.connection === connection)!;
            return perform(plan.how, plan.sandboxes, secretOf(connection));
          });
          provider.driver.stopById.mockResolvedValue(undefined);

          vi.setSystemTime(NOW);
          const result = await reap(
            database({
              agent_runs: connected.flatMap((item) =>
                finishedRuns(item.sandboxes, item.connection, item.workspaceId),
              ),
              sandbox_capability_checks: [],
              codex_device_auth_flows: [],
            }),
          );

          const failed = connected.filter((item) => item.how !== "answers");
          expect(
            result.connections.map((item) => [
              item.workspaceId,
              item.status === "listed" ? item.activeProviderCount : item.status,
            ]),
          ).toEqual(
            connected.map((item) => [
              item.workspaceId,
              item.how === "answers" ? item.running : "list_failed",
            ]),
          );
          expect(result.listFailed).toBe(failed.length);
          expect(
            result.events.flatMap((item) =>
              item.event === "sandbox_list_failed" ? [item.workspaceId] : [],
            ),
          ).toEqual(failed.map((item) => item.workspaceId));
          // A failed listing never hides the other connections' orphans.
          expect(result.reapedSandboxIds).toEqual(
            connected
              .filter((item) => item.how === "answers")
              .flatMap((item) => item.sandboxes.map(({ id }) => id)),
          );
          for (const item of connected) {
            expect(JSON.stringify(result)).not.toContain(secretOf(item.connection));
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
