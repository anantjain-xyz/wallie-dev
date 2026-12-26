import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxAcquisitionIdentity } from "@/lib/sandbox/types";

/** The provider SDK drivers and stored credentials are the I/O edge; the rest is real. */
const edge = vi.hoisted(() => ({
  driver: { stopById: vi.fn(), findAcquisition: vi.fn() },
  connection: vi.fn(),
}));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: edge.driver }));
vi.mock("@/lib/sandbox/daytona", () => ({ daytonaSandboxDriver: edge.driver }));
vi.mock("@/lib/sandbox/vercel", () => ({ vercelSandboxDriver: edge.driver }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: edge.connection,
  providerLabel: (provider: string) => provider,
  SandboxConnectionActiveWorkError: class extends Error {},
}));

import { resumePendingWorkspaceDeletions, resumeWorkspaceDeletion } from "./deletion";

type Admin = Parameters<typeof resumeWorkspaceDeletion>[0];
type Row = Record<string, unknown>;

const WORKSPACE = "workspace-1";
const PROVIDERS = ["e2b", "daytona", "vercel"] as const;
const ACTIVE = ["queued", "started", "running"];

/** The rows, stored objects and running sandboxes that deleting a workspace has to clear. */
class World {
  tables: Record<string, Row[]> = {
    workspaces: [{ id: WORKSPACE, deletion_requested_at: "2026-10-10T00:00:00Z" }],
    sessions: [{ id: "session", workspace_id: WORKSPACE }],
    workspace_resource_operations: [],
  };
  running = new Set<string>();
  objects = new Map<string, Set<string>>();
  /** The table that cannot be read, or "cancellation" or "connection" for that call. */
  unreadable: string | null = null;
  /** Which Storage call fails, counting from 0. */
  failStorageCall = -1;
  storageCalls = 0;
  /** What was still there each time the workspace row was deleted. */
  deletions: { running: string[]; objects: string[] }[] = [];

  storedObjects() {
    return [...this.objects].flatMap(([bucket, paths]) =>
      [...paths].map((path) => `${bucket}/${path}`),
    );
  }

  private query(table: string) {
    const matches: ((row: Row) => boolean)[] = [];
    let size = Infinity;
    let change: ((rows: Row[]) => void) | undefined;
    const settle = async (one: boolean) => {
      if (table === this.unreadable) return { data: null, error: new Error("Unreadable.") };
      const rows = (this.tables[table] ?? [])
        .filter((row) => matches.every((match) => match(row)))
        .slice(0, size);
      change?.(rows);
      return { data: one ? (rows[0] ?? null) : rows.map((row) => ({ ...row })), error: null };
    };
    const where = (match: (row: Row) => boolean) => (matches.push(match), query);
    const query: Record<string, unknown> = {
      select: () => query,
      order: () => query,
      limit: (count: number) => ((size = count), query),
      eq: (key: string, value: unknown) => where((row) => row[key] === value),
      is: (key: string, value: unknown) => where((row) => (row[key] ?? null) === value),
      in: (key: string, values: unknown[]) => where((row) => values.includes(row[key])),
      not: (key: string) => where((row) => (row[key] ?? null) !== null),
      gt: (key: string, value: string) => where((row) => String(row[key]) > value),
      or: () =>
        where(
          (row) => row.settled_at !== null || Date.parse(String(row.recovery_after)) <= Date.now(),
        ),
      delete: () => {
        change = (rows) => {
          this.tables[table] = this.tables[table]!.filter((row) => !rows.includes(row));
          if (table === "workspace_resource_operations")
            for (const { id } of rows) this.releasedReservations.push([id, [...this.running]]);
        };
        return query;
      },
      insert: async () => ({ error: null }),
      maybeSingle: () => settle(true),
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        settle(false).then(resolve, reject),
    };
    return query;
  }
  /** Each released reservation, with the sandboxes that were running at that moment. */
  releasedReservations: [id: unknown, running: string[]][] = [];

  private rpc(name: string) {
    switch (name) {
      // One transaction: active jobs and runs end, and their runs are returned for cleanup.
      case "cancel_session_job_attempts": {
        const jobs = this.tables.agent_runs?.filter((run) =>
          ACTIVE.includes(String(run["job.status"])),
        );
        for (const run of jobs ?? []) {
          run["job.status"] = "canceled";
          if (ACTIVE.includes(String(run.status))) run.status = "canceled";
        }
        return [{ job_ids: [], run_ids: (jobs ?? []).map((run) => run.id) }];
      }
      case "finish_workspace_deletion":
        this.deletions.push({
          running: [...this.running],
          objects: this.storedObjects().filter((path) => path.split("/")[1] === WORKSPACE),
        });
        this.tables.workspaces = [];
        return true;
      default:
        return true;
    }
  }

  private bucket(name: string) {
    const stored = () => this.objects.get(name) ?? new Set<string>();
    const fails = () => this.storageCalls++ === this.failStorageCall;
    return {
      // One folder level per call, a page at a time, as Supabase Storage lists.
      list: async (prefix: string, options: { limit?: number } = {}) => {
        if (fails()) return { data: null, error: new Error("Storage unavailable.") };
        const entries = new Map<string, { id: string | null; name: string }>();
        for (const path of stored()) {
          if (!path.startsWith(`${prefix}/`)) continue;
          const [entry, ...deeper] = path.slice(prefix.length + 1).split("/");
          entries.set(entry!, { id: deeper.length ? null : path, name: entry! });
        }
        const page = [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
        return { data: page.slice(0, options.limit ?? 100), error: null };
      },
      remove: async (paths: string[]) => {
        if (fails()) return { data: null, error: new Error("Storage unavailable.") };
        for (const path of paths) stored().delete(path);
        return { data: [], error: null };
      },
    };
  }

  admin = {
    from: (table: string) => this.query(table),
    rpc: async (name: string) =>
      name === "cancel_session_job_attempts" && this.unreadable === "cancellation"
        ? { data: null, error: new Error("Unavailable.") }
        : { data: this.rpc(name), error: null },
    storage: { from: (name: string) => this.bucket(name) },
  } as unknown as Admin;
}

/** Connects the provider drivers to `world`; `refuses` names the sandboxes that cannot be stopped. */
function connectProviders(world: World, refuses: ReadonlySet<string>) {
  edge.connection.mockImplementation(async (_admin, _workspaceId, provider: string) => {
    if (world.unreadable === "connection") throw new Error("Unreadable.");
    return {
      connection: { provider, revision: "revision", credentials: { apiKey: "key", token: "key" } },
    };
  });
  edge.driver.stopById.mockImplementation(async (id: string) => {
    if (refuses.has(id)) throw new Error("Provider refused.");
    world.running.delete(id);
  });
}

const succeeds = (work: Promise<unknown>) =>
  work.then(
    (value) => value,
    () => "failed",
  );

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const recordedSandbox = fc.record({
  provider: fc.constantFrom(...PROVIDERS),
  refuses: fc.oneof({ weight: 3, arbitrary: fc.constant(false) }, fc.constant(true)),
  owner: fc.oneof(
    fc.record({
      table: fc.constant("agent_runs"),
      // The job and run states that can occur together; "none" is a run from before jobs.
      state: fc.constantFrom(
        ...["queued", "started", "running", "success"].map((run) => ["running", run] as const),
        ...["success", "error", "canceled"].map((run) => ["canceled", run] as const),
        ...["success", "error", "canceled"].map((run) => ["none", run] as const),
      ),
    }),
    fc.record({
      table: fc.constantFrom("sandbox_capability_checks", "codex_device_auth_flows"),
      state: fc.constantFrom(["", "running"] as const, ["", "error"] as const),
    }),
  ),
});

describe("workspace deletion", () => {
  /** A deletion that meets `refuses` and `unreadable`, then a retry once both have recovered. */
  async function deleteTwice(
    sandboxes: readonly (typeof recordedSandbox extends fc.Arbitrary<infer T> ? T : never)[],
    unreadable: string | null,
  ) {
    const world = new World();
    const refuses = new Set<string>();
    sandboxes.forEach(({ provider, owner, refuses: refused }, index) => {
      const id = `sandbox-${String(index).padStart(2, "0")}`;
      world.running.add(id);
      if (refused) refuses.add(id);
      const [job, status]: readonly [string, string] = owner.state;
      (world.tables[owner.table] ??= []).push({
        id: `owner-${id}`,
        workspace_id: WORKSPACE,
        session_id: "session",
        status,
        sandbox_id: id,
        sandbox_provider: provider,
        sandbox_connection_revision: "revision",
        agent_job_id: job === "none" ? null : `job-${id}`,
        "job.workspace_id": job === "none" ? undefined : WORKSPACE,
        "job.status": job,
      });
    });
    world.unreadable = unreadable;
    connectProviders(world, refuses);
    const first = await succeeds(resumeWorkspaceDeletion(world.admin, WORKSPACE));
    const afterFirst = { deletions: [...world.deletions], running: [...world.running] };

    world.unreadable = null;
    refuses.clear();
    const retry = await succeeds(resumeWorkspaceDeletion(world.admin, WORKSPACE));
    return { first, afterFirst, retry, world };
  }
  const sandboxes = fc.array(recordedSandbox, { maxLength: 6 });

  // Fix: 24febae2 (#229)
  it("stops every sandbox its runs, checks and sign-ins recorded with a connected provider before the workspace row and credentials are deleted", async () => {
    await fc.assert(
      fc.asyncProperty(sandboxes, async (recorded) => {
        const healthy = recorded.map((sandbox) => ({ ...sandbox, refuses: false }));
        const { first, afterFirst } = await deleteTwice(healthy, null);
        expect(afterFirst.deletions).toEqual([{ running: [], objects: [] }]);
        expect(first).toBe(true);
      }),
    );
  });

  // Fix: c4f1053b (#541)
  it("keeps the workspace while active work, a sandbox of a connected provider or its ownership could not be canceled, stopped or read, and a retry finishes the cleanup", async () => {
    await fc.assert(
      fc.asyncProperty(sandboxes, async (recorded) => {
        for (const unreadable of [
          null,
          "sessions",
          "agent_runs",
          "sandbox_capability_checks",
          "codex_device_auth_flows",
          "cancellation",
          "connection",
        ]) {
          const { first, afterFirst, retry, world } = await deleteTwice(recorded, unreadable);
          const blocked = unreadable !== null || recorded.some((sandbox) => sandbox.refuses);
          expect(first).toBe(blocked ? "failed" : true);
          expect(afterFirst.deletions).toEqual(blocked ? [] : [{ running: [], objects: [] }]);
          expect(retry).toBe(true);
          expect(world.deletions).toEqual([{ running: [], objects: [] }]);
        }
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 9e530929 (#560)
  it("leaves no stored object under the workspace prefix, however many and however nested, and stops at any Storage error", async () => {
    const buckets = [
      "workspace-avatars",
      "session-attachments",
      "bot-message-images",
      "session-source-checkpoints",
      "session-validation-evidence",
      "workspace-run-exports",
      "factory-workflow-usage-recovery",
      "factory-workflow-join-conflicts",
    ];
    const folder = fc.constantFrom("", "session/", "session/run/", "session/run/browser/");
    const count = fc.oneof(
      fc.integer({ min: 1, max: 3 }),
      fc.constantFrom(99, 100, 101, 200, 201, 250),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.constantFrom(...buckets), folder, count), { maxLength: 3 }),
        async (groups) => {
          const build = () => {
            const world = new World();
            for (const [bucket, prefix, size] of groups) {
              const paths = world.objects.get(bucket) ?? new Set();
              world.objects.set(bucket, paths);
              for (let index = 0; index < size; index++)
                paths.add(`${WORKSPACE}/${prefix}object-${index}`);
              paths.add(`${WORKSPACE}0/${prefix}of-another-workspace`);
            }
            connectProviders(world, new Set());
            return world;
          };
          const world = build();
          const foreign = world.storedObjects().filter((path) => path.includes(`${WORKSPACE}0`));
          const finishes = async (deletion: World) => {
            expect(await succeeds(resumeWorkspaceDeletion(deletion.admin, WORKSPACE))).toBe(true);
            expect(deletion.deletions).toEqual([{ running: [], objects: [] }]);
            expect(deletion.storedObjects()).toEqual(foreign);
          };
          await finishes(world);
          // Every Storage call of that deletion fails once, each in a deletion of its own.
          for (let call = 0; call < world.storageCalls; call++) {
            const faulty = build();
            faulty.failStorageCall = call;
            expect(await succeeds(resumeWorkspaceDeletion(faulty.admin, WORKSPACE))).toBe("failed");
            expect(faulty.deletions).toEqual([]);
            await finishes(faulty);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 93d67a05 (#775)
  it("releases a sandbox reservation only once every sandbox created under its acquisition identity is stopped", async () => {
    const reservation = fc.record({
      provider: fc.constantFrom(...PROVIDERS),
      // Whether the create response arrived; without it only the provider knows the sandbox.
      recorded: fc.boolean(),
      settled: fc.boolean(),
      due: fc.oneof({ weight: 2, arbitrary: fc.constant(true) }, fc.constant(false)),
      started: fc.nat({ max: 2 }),
      fault: fc.oneof(
        { weight: 3, arbitrary: fc.constant(null) },
        fc.constantFrom("lookup", "stop"),
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(reservation, { minLength: 1, maxLength: 5 }),
        fc.constantFrom("deletion", "maintenance"),
        async (reservations, caller) => {
          const world = new World();
          if (caller === "maintenance") world.tables.workspaces![0]!.deletion_requested_at = null;
          const started = new Map<string, string[]>();
          const refuses = new Set<string>();
          const unlistable = new Set<string>();
          const plan = reservations.map((entry, index) => {
            const id = `operation-${index}`;
            // A create that returned an ID started exactly that sandbox.
            const ids = Array.from(
              { length: entry.recorded ? 1 : entry.started },
              (_, sandbox) => `${id}/${sandbox}`,
            );
            started.set(id, ids);
            for (const sandbox of ids) {
              world.running.add(sandbox);
              if (entry.fault === "stop") refuses.add(sandbox);
            }
            if (entry.fault === "lookup") unlistable.add(id);
            world.tables.workspace_resource_operations!.push({
              id,
              workspace_id: WORKSPACE,
              kind: "sandbox",
              provider: entry.provider,
              connection_revision: "revision",
              resource_id: entry.recorded ? ids[0] : null,
              // Creators settle a reservation only after they recorded its sandbox.
              settled_at: entry.recorded && entry.settled ? "2026-10-10T00:00:00Z" : null,
              recovery_after: entry.due ? "2020-01-01T00:00:00Z" : "2999-01-01T00:00:00Z",
              storage_bucket: null,
            });
            const releasable = entry.recorded
              ? caller === "deletion" || entry.settled || entry.due
              : entry.due;
            const fails =
              (entry.fault === "stop" && ids.length > 0) ||
              (entry.fault === "lookup" && !entry.recorded);
            return { id, releasable, fails };
          });
          connectProviders(world, refuses);
          edge.driver.findAcquisition.mockImplementation(
            async (identity: SandboxAcquisitionIdentity) => {
              if (unlistable.has(identity.operationId)) throw new Error("Provider unavailable.");
              return identity.workspaceId === WORKSPACE
                ? started.get(identity.operationId)!.filter((id) => world.running.has(id))
                : [];
            },
          );

          await succeeds(
            caller === "deletion"
              ? resumeWorkspaceDeletion(world.admin, WORKSPACE)
              : resumePendingWorkspaceDeletions(world.admin),
          );

          for (const [id, running] of world.releasedReservations)
            expect(running.filter((sandbox) => sandbox.startsWith(`${String(id)}/`))).toEqual([]);
          // One reservation that cannot be cleaned up holds back no other, but the workspace stays.
          const actionable = plan.filter(({ releasable }) => releasable);
          expect(world.releasedReservations.map(([id]) => id)).toEqual(
            actionable.filter(({ fails }) => !fails).map(({ id }) => id),
          );
          if (actionable.some(({ fails }) => fails)) expect(world.deletions).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});
