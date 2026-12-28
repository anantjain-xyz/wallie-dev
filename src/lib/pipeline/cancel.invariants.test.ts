import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stop: vi.fn<(sandboxId: string) => Promise<boolean>>(),
  connection: vi.fn<(admin: unknown, workspaceId: string, provider: string) => Promise<unknown>>(),
  observations: vi.fn(),
  routing: vi.fn(),
}));
vi.mock("@/lib/sandbox", () => ({ stopSandboxById: mocks.stop }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: mocks.connection,
}));
vi.mock("@/lib/linear-routing/observations", async (original) => ({
  ...(await original<typeof import("@/lib/linear-routing/observations")>()),
  fetchLinearStateObservations: mocks.observations,
}));
vi.mock("@/lib/linear-routing/server", async (original) => ({
  ...(await original<typeof import("@/lib/linear-routing/server")>()),
  loadLinearRoutingSnapshot: mocks.routing,
}));
vi.mock("@/lib/wallie/service", () => ({
  resolveQueuedRunConfig: async () => ({
    modelName: "model",
    modelProvider: "codex",
    runType: "code",
  }),
}));
vi.mock("@/lib/secrets/crypto", () => ({ decryptSecretValue: (value: string) => value }));

import { DEFAULT_LINEAR_STATUS_MAPPINGS } from "@/lib/linear-routing/contracts";
import { cancelSessionCommand } from "@/lib/sessions/commands";
import { reconcileLinearState } from "@/worker/reconciler";

import { archiveSession } from "./archive";
import { cancelSessionWork } from "./cancel";

type Row = Record<string, unknown>;
type RunRow = Row & {
  id: string;
  status: string;
  sandbox_id: string | null;
  sandbox_provider: string | null;
};
const ACTIVE = ["queued", "started", "running"];
const at = "2026-10-02T00:00:00Z";
const workspaceId = "workspace-1";
const sessionId = "session-1";

/** The rows and the atomic cancel transactions; every direct write is applied as sent. */
class Store {
  readonly session: Row = {
    id: sessionId,
    workspace_id: workspaceId,
    factory_id: "factory-1",
    linear_issue_id: "ISSUE-1",
    phase_status: "in_progress",
    execution_exhausted_at: null,
    archived_at: null,
    updated_at: at,
  };
  readonly jobs: Row[] = [];
  readonly runs: RunRow[] = [];
  readonly messages: Row[] = [];
  /** Runs before each database request, so another request can commit in between. */
  beforeRequest: () => void = () => undefined;

  constructor(runs: Array<Pick<RunRow, "status" | "sandbox_id" | "sandbox_provider">>) {
    for (const [index, run] of runs.entries()) this.add(`${index}`, run);
  }

  add(key: string, run: Pick<RunRow, "status" | "sandbox_id" | "sandbox_provider">) {
    this.jobs.push({ id: `job-${key}`, session_id: sessionId, status: run.status });
    this.runs.push({
      ...run,
      id: `run-${key}`,
      session_id: sessionId,
      workspace_id: workspaceId,
      sandbox_connection_revision: "revision",
      sandbox_vercel_project_id: null,
      sandbox_vercel_team_id: null,
    });
  }

  private rows(table: string): Row[] {
    if (table === "sessions") return [this.session];
    if (table === "agent_jobs") return this.jobs;
    if (table === "agent_runs") return this.runs;
    if (table === "agent_run_messages") return this.messages;
    if (table === "workspace_secrets")
      return [{ workspace_id: workspaceId, key: "LINEAR_API_KEY", encrypted_value: "key" }];
    throw new Error(`Unexpected table ${table}`);
  }

  private cancel(park: boolean) {
    const active = (rows: Row[]) =>
      rows
        .filter((row) => ACTIVE.includes(row.status as string))
        .map((row) => {
          row.status = "canceled";
          return row.id as string;
        });
    const receipt = { job_ids: active(this.jobs), run_ids: active(this.runs) };
    if (park && this.session.phase_status === "in_progress") this.session.phase_status = "rejected";
    return receipt;
  }

  rpc = (name: string, args: Row) => {
    this.beforeRequest();
    const reply = (data: unknown) =>
      Object.assign(Promise.resolve({ data: data === null ? null : [data], error: null }), {
        single: async () => ({ data, error: null }),
      });
    switch (name) {
      case "cancel_session_job_attempts":
        return reply(this.cancel(args.p_park_phase_status === true));
      case "cancel_session_command_once":
        return reply({ ...this.cancel(true), replayed: false });
      case "archive_session_job_attempts":
        this.session.archived_at = at;
        return reply(this.cancel(true));
      case "apply_observed_linear_session_transition":
        return reply({ ...this.cancel(true), outcome: "archived" });
      case "read_linear_automation_span_cursor":
        return reply({ after_session_id: null, generation: 0 });
      case "commit_linear_automation_span_page":
        return reply({ after_session_id: null, generation: 1 });
      default:
        throw new Error(`Unexpected RPC ${name}`);
    }
  };

  from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let patch: Row | undefined;
    let limit = Infinity;
    const run = async () => {
      this.beforeRequest();
      const rows = this.rows(table).filter((row) => filters.every((filter) => filter(row)));
      if (patch) for (const row of rows) Object.assign(row, patch);
      return { data: rows.slice(0, limit).map((row) => ({ ...row })), error: null };
    };
    const query = {
      select: () => query,
      order: () => query,
      limit: (count: number) => ((limit = count), query),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      neq: (column: string, value: unknown) => (
        filters.push((row) => row[column] !== value),
        query
      ),
      is: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      gt: (column: string, value: string) => (
        filters.push((row) => String(row[column]) > value),
        query
      ),
      in: (column: string, values: readonly unknown[]) => (
        filters.push((row) => values.includes(row[column])),
        query
      ),
      update: (values: Row) => ((patch = values), query),
      insert: async (row: Row) => {
        this.beforeRequest();
        this.rows(table).push(row);
        return { error: null };
      },
      single: async () => {
        const { data } = await run();
        return { data: data[0] ?? null, error: null };
      },
      then: <T>(resolve: (value: Awaited<ReturnType<typeof run>>) => T) => run().then(resolve),
    };
    return query;
  };
}

const paths: Record<string, (admin: never) => Promise<unknown>> = {
  cancel: (admin) => cancelSessionWork(admin, { reason: "stop", sessionId, workspaceId }),
  "cancel command": (admin) =>
    cancelSessionCommand({
      admin,
      sessionId,
      workspaceId,
      command: {
        actorMemberId: "member",
        factoryId: "factory-1",
        requestId: "request",
        expectedRunId: "run-0",
      },
    }),
  archive: (admin) => archiveSession(admin, { reason: "stop", sessionId, workspaceId }),
  "Linear status": (admin) => reconcileLinearState(admin),
};

const providers = ["vercel", "e2b", "daytona", "fake"] as const;
const run = fc
  .record({
    status: fc.constantFrom("queued", "started", "running", "success", "error", "canceled"),
    provider: fc.constantFrom(...providers),
    sandboxed: fc.oneof(
      { weight: 3, arbitrary: fc.constant(true) },
      { weight: 1, arbitrary: fc.constant(false) },
    ),
  })
  .map(({ status, provider, sandboxed }) => ({
    status,
    sandbox_provider: sandboxed ? provider : null,
    sandbox_id: sandboxed ? "assigned below" : null,
  }));
const runs = fc.array(run, { maxLength: 6 }).map((list) =>
  list.map((entry, index) => ({
    ...entry,
    sandbox_id: entry.sandbox_id === null ? null : `sandbox-${index}`,
  })),
);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.routing.mockResolvedValue({
    factories: new Map(),
    observedStatuses: new Map([
      [
        "state",
        { mappedNames: ["Canceled"], name: "Canceled", observedAt: new Date().toISOString() },
      ],
    ]),
    statusMappings: DEFAULT_LINEAR_STATUS_MAPPINGS,
    updatedAt: at,
  });
  mocks.observations.mockImplementation(
    async (_key: string, ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          {
            issueId: id,
            issueUpdatedAt: at,
            spanId: "span",
            startedAt: at,
            stateId: "state",
            statusName: "Canceled",
            teamId: "team",
            projectId: null,
          },
        ]),
      ),
  );
});

describe("session cancellation cleanup", () => {
  // Fix: 9675f38a (#198)
  it.each(Object.keys(paths))(
    "requests a stop for the sandbox of every run it canceled whose provider is still connected, and no other (%s)",
    async (path) => {
      await fc.assert(
        fc.asyncProperty(
          runs,
          fc.subarray([...providers]),
          fc.subarray([0, 1, 2, 3, 4, 5]),
          async (rows, connected, failing) => {
            const store = new Store(rows);
            const stopped: string[] = [];
            mocks.connection.mockImplementation(async (_admin, _workspace, provider) =>
              connected.some((entry) => entry === provider)
                ? { connection: { provider, revision: "revision" } }
                : null,
            );
            mocks.stop.mockImplementation(async (id) => {
              stopped.push(id);
              // One provider failure must not cost the other runs their stop.
              if (failing.includes(Number(id.split("-")[1]))) throw new Error("provider down");
              return true;
            });
            await paths[path]!(store as never);
            const expected = rows
              .filter(
                ({ status, sandbox_id, sandbox_provider }) =>
                  ACTIVE.includes(status) &&
                  sandbox_id !== null &&
                  (sandbox_provider === "fake" ||
                    connected.some((entry) => entry === sandbox_provider)),
              )
              .map(({ sandbox_id }) => sandbox_id);
            expect(stopped.sort()).toEqual(expected.sort());
          },
        ),
        { numRuns: 60 },
      );
    },
  );

  // Fix: c4f1053b (#541)
  it.each(Object.keys(paths))(
    "never changes or stops work the user restarts at any request after the cancel took effect (%s)",
    async (path) => {
      await fc.assert(
        fc.asyncProperty(
          runs.filter((rows) =>
            rows.some(({ status, sandbox_id }) => ACTIVE.includes(status) && sandbox_id !== null),
          ),
          fc.nat(12),
          fc.constantFrom("queued", "started", "running"),
          async (rows, restartAt, status) => {
            const store = new Store(rows);
            const stopped: string[] = [];
            const expectedStops = rows.filter(
              (row) => ACTIVE.includes(row.status) && row.sandbox_id !== null,
            ).length;
            mocks.connection.mockImplementation(async (_admin, _workspace, provider) => ({
              connection: { provider, revision: "revision" },
            }));
            // The user can restart as soon as the old job is canceled: before any later request.
            let requests = 0;
            let restarted = false;
            const restart = () => {
              if (restarted || store.jobs.some((row) => ACTIVE.includes(row.status as string)))
                return;
              if (requests++ < restartAt) return;
              restarted = true;
              store.session.phase_status = "in_progress";
              store.session.archived_at = null;
              store.add("restarted", {
                status,
                sandbox_id: "sandbox-restarted",
                sandbox_provider: "fake",
              });
            };
            store.beforeRequest = restart;
            let activeAtFirstStop: boolean | undefined;
            mocks.stop.mockImplementation(async (id) => {
              activeAtFirstStop ??= store.runs.some(
                (row) => ACTIVE.includes(row.status) && row.id !== "run-restarted",
              );
              stopped.push(id);
              restart();
              return true;
            });
            await paths[path]!(store as never);
            fc.pre(restarted);
            expect(store.session).toMatchObject({ phase_status: "in_progress", archived_at: null });
            expect(store.jobs.at(-1)).toMatchObject({ id: "job-restarted", status });
            expect(store.runs.at(-1)).toMatchObject({ id: "run-restarted", status });
            expect(stopped).toHaveLength(expectedStops);
            expect(stopped).not.toContain("sandbox-restarted");
            // The database had settled every canceled run before the first provider call.
            expect(activeAtFirstStop).toBe(false);
          },
        ),
        { numRuns: 60 },
      );
    },
  );
});
