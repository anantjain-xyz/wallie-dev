import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxConnection } from "@/lib/sandbox/types";

/** The provider SDK driver and stored connections are the I/O edge; the rest is real. */
const edge = vi.hoisted(() => ({
  driver: { listRunning: vi.fn(), stopById: vi.fn() },
  connections: vi.fn(),
  connection: vi.fn(),
}));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: edge.driver }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadAllConnectedSandboxConnections: edge.connections,
  loadWorkspaceSandboxConnection: edge.connection,
}));

import { drainCheckpointPublications } from "@/lib/pipeline/checkpoint-publication";
import { runMaintenanceTick } from "@/lib/maintenance/service";
import { runReconciliation } from "@/worker/reconciliation";
import { reapOrphanSandboxes } from "@/worker/sandbox-reaper";
import { sweepStalledRuns } from "@/worker/stall-detector";

import { RECOVERY_EVENT_KIND, reportStallSweep } from "./recovery-events";

type Admin = Parameters<typeof sweepStalledRuns>[0];
type Row = Record<string, unknown>;
type Filters = Record<string, unknown>;
interface Database {
  rows?: Record<string, Row[]>;
  /** Whether this read or write of `table` fails; `filters` holds its eq and in values. */
  fails?: (table: string, filters: Filters, written?: Row) => boolean;
  rpc?: (name: string, args: Row) => { data: unknown; error: { message: string } | null };
}

/** Tables that apply the eq and in filters, and the row window, a caller sends. */
function database({ rows = {}, fails, rpc }: Database) {
  const chain = (
    answer: (filters: Filters, window?: [number, number], one?: boolean) => unknown,
  ) => {
    const filters: Filters = {};
    let window: [number, number] | undefined;
    const settle = async (one: boolean) => answer(filters, window, one);
    const query: unknown = new Proxy(
      {},
      {
        get: (_target, method) => {
          if (method === "then")
            return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
              settle(false).then(resolve, reject);
          if (method === "single" || method === "maybeSingle") return () => settle(true);
          return (key: string, value: unknown) => {
            if (method === "eq" || method === "in") filters[key] = value;
            if (method === "range") window = [Number(key), Number(value)];
            return query;
          };
        },
      },
    );
    return query as Record<string, unknown>;
  };
  const from = (table: string) => {
    const read = chain((filters, window, one) => {
      if (fails?.(table, filters)) return { data: null, error: { message: "unavailable" } };
      const found = (rows[table] ?? []).filter((row) =>
        Object.entries(filters).every(([key, value]) =>
          Array.isArray(value) ? value.includes(row[key]) : row[key] === value,
        ),
      );
      const data = found.slice(window?.[0] ?? 0, window ? window[1] + 1 : undefined);
      return { data: one ? (data[0] ?? null) : data.map((row) => ({ ...row })), error: null };
    });
    return {
      select: read.select,
      insert: (row: Row) =>
        chain(() => ({
          data: null,
          error: fails?.(table, {}, row) ? { message: "unavailable" } : null,
        })),
    };
  };
  const call = (name: string, args: Row = {}) => {
    const result = rpc?.(name, args) ?? { data: null, error: { message: "unavailable" } };
    return chain(() => result);
  };
  return { from, rpc: call } as unknown as Admin;
}

let output: unknown[][];
beforeEach(() => {
  output = [];
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...line: unknown[]) => void output.push(line));
});
afterEach(() => vi.restoreAllMocks());

/** Every recovery event written to the logs, oldest first. */
function loggedEvents() {
  return output.flatMap(([line]): Row[] => {
    if (typeof line !== "string" || !line.startsWith("{")) return [];
    const parsed = JSON.parse(line) as Row;
    return parsed.kind === RECOVERY_EVENT_KIND ? [parsed] : [];
  });
}

const WORKSPACE = "7d000000-0000-4000-8000-000000000001";
const LONG_AGO = "2020-01-01T00:00:00Z";
const connection: SandboxConnection = {
  provider: "e2b",
  revision: "revision",
  credentials: { apiKey: "e2b-key" },
};

/** What goes wrong while the sweep recovers one attempt, and the reason it must report. */
const attemptFaults = {
  none: null,
  "publication already acknowledged elsewhere": null,
  "publication never acknowledged": null,
  "acknowledgement fails": "publication_ack_failed",
  "activity time unusable": "invalid_activity_timestamp",
  "publication unreadable": "publication_unreadable",
  "recovery fails": "stall_recovery_failed",
  "message not saved": "run_message_failed",
  "ownership unreadable": "cleanup_ownership_unreadable",
  "sandbox keeps running": "sandbox_not_stopped",
} as const;
type AttemptFault = keyof typeof attemptFaults;
const publishedFaults: readonly AttemptFault[] = [
  "publication already acknowledged elsewhere",
  "publication never acknowledged",
  "acknowledgement fails",
];

/** A read the whole sweep depends on, and the reason it must report. */
const sweepFaults = {
  agent_jobs: "claimed_jobs_unreadable",
  worker_heartbeats: "worker_heartbeats_unreadable",
  agent_runs: "attempt_runs_unreadable",
  pinned_job_recovery_settings: "recovery_settings_unreadable",
  workspace_agent_config: "recovery_settings_unreadable",
} as const;

describe("recovery sweeps report what they could not finish", () => {
  // Fix: 8a85bec3 (#1162)
  it("a stall sweep logs one event naming the attempt and the reason for every recovery step it could not finish", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            fault: fc.constantFrom(...(Object.keys(attemptFaults) as AttemptFault[])),
            retried: fc.boolean(),
            attempt: fc.integer({ min: 1, max: 4 }),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        fc.option(fc.constantFrom(...(Object.keys(sweepFaults) as (keyof typeof sweepFaults)[])), {
          freq: 3,
          nil: null,
        }),
        fc.boolean(),
        async (attempts, unreadable, oneWorkspace) => {
          output.length = 0;
          const faultOf = (id: unknown) => attempts[Number(String(id).split("-")[1])]?.fault;
          const jobs = attempts.map(({ attempt }, index) => ({
            id: `job-${index}`,
            attempt_count: attempt,
            session_id: `session-${index}`,
            workspace_id: WORKSPACE,
            status: "running",
            started_at: LONG_AGO,
            created_at: LONG_AGO,
          }));
          const runs: Row[] = attempts.map(({ attempt, fault }, index) => ({
            id: `run-${index}`,
            agent_job_id: `job-${index}`,
            attempt_count: attempt,
            workspace_id: WORKSPACE,
            status: publishedFaults.includes(fault) ? "success" : "running",
            last_activity_at: fault === "activity time unusable" ? "unknown" : LONG_AGO,
            created_at: LONG_AGO,
            source_recovery_required: false,
            sandbox_id: `sandbox-${index}`,
            sandbox_provider: "e2b",
            sandbox_connection_revision: connection.revision,
            sandbox_vercel_team_id: null,
            sandbox_vercel_project_id: null,
          }));
          edge.connection.mockResolvedValue({ connection });
          edge.driver.stopById.mockImplementation(async (id: string) => {
            if (faultOf(id) === "sandbox keeps running") throw new Error("Provider refused.");
          });
          const admin = database({
            rows: { agent_jobs: jobs, agent_runs: runs },
            fails: (table, filters, written) =>
              written
                ? table === "agent_run_messages" &&
                  faultOf(written.agent_run_id) === "message not saved"
                : (table === unreadable && !("id" in filters)) ||
                  (table === "session_checkpoint_publications" &&
                    faultOf(filters.run_id) === "publication unreadable") ||
                  (table === "agent_runs" && faultOf(filters.id) === "ownership unreadable"),
            rpc: (name, args) => {
              const index = Number(String(args.p_job_id).split("-")[1]);
              const failed = { data: null, error: { message: "unavailable" } };
              if (name === "complete_session_job_attempt")
                return faultOf(args.p_job_id) === "acknowledgement fails"
                  ? failed
                  : {
                      data: faultOf(args.p_job_id) === "publication never acknowledged",
                      error: null,
                    };
              if (name !== "fail_stalled_session_job_attempt") return failed;
              if (faultOf(args.p_job_id) === "recovery fails") return failed;
              runs[index]!.status = "error";
              return { data: attempts[index]!.retried ? "queued" : "error", error: null };
            },
          });

          if (oneWorkspace) await runMaintenanceTick({ admin, workspaceId: WORKSPACE });
          else reportStallSweep(await sweepStalledRuns(admin, 60_000), { origin: "node-worker" });

          const incomplete = loggedEvents()
            .filter(({ event }) => event === "sweep_incomplete")
            .map(({ sweep, reason, jobId, attemptCount }) => ({
              sweep,
              reason,
              jobId,
              attemptCount,
            }));
          expect(incomplete).toEqual(
            unreadable
              ? [
                  {
                    sweep: "stall",
                    reason: sweepFaults[unreadable],
                    jobId: undefined,
                    attemptCount: undefined,
                  },
                ]
              : jobs.flatMap((job, index) => {
                  const reason = attemptFaults[attempts[index]!.fault];
                  return reason
                    ? [{ sweep: "stall", reason, jobId: job.id, attemptCount: job.attempt_count }]
                    : [];
                }),
          );
          // Work it did finish is reported too, except what another worker finished first.
          const recovered = loggedEvents()
            .filter(({ event }) =>
              ["stall_retry", "stall_terminal", "publication_ack_recovered"].includes(
                String(event),
              ),
            )
            .map(({ event, jobId }) => `${jobId} ${event}`);
          expect(recovered).toEqual(
            unreadable
              ? []
              : attempts.flatMap(({ fault, retried }, index) =>
                  fault === "publication never acknowledged"
                    ? [`job-${index} publication_ack_recovered`]
                    : publishedFaults.includes(fault) ||
                        [
                          "activity time unusable",
                          "publication unreadable",
                          "recovery fails",
                        ].includes(fault)
                      ? []
                      : [`job-${index} ${retried ? "stall_retry" : "stall_terminal"}`],
                ),
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: 8a85bec3 (#1162)
  it("a reaper sweep has one event for every abandoned sandbox, or one naming why its connection was not checked", async () => {
    const ownershipTables = [
      "agent_runs",
      "sandbox_capability_checks",
      "codex_device_auth_flows",
      "agent_jobs",
    ] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            fault: fc.oneof(fc.constant(null), fc.constantFrom("listing", ...ownershipTables)),
            stops: fc.array(fc.boolean(), { maxLength: 4 }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (workspaces) => {
          const names = workspaces.map((_, index) => `workspace${index}`);
          const faultOf = (name: unknown) => workspaces[names.indexOf(String(name))]?.fault;
          const runs = workspaces.flatMap(({ stops }, index) =>
            stops.map((_, sandbox) => ({
              id: `run-${index}-${sandbox}`,
              session_id: "session",
              agent_job_id: `${names[index]}:job`,
              attempt_count: 1,
              workspace_id: names[index],
              status: "error",
              source_recovery_required: false,
              sandbox_id: `${names[index]}:${sandbox}`,
              sandbox_provider: "e2b",
              sandbox_connection_revision: connection.revision,
            })),
          );
          edge.connections.mockResolvedValue(
            names.map((workspaceId) => ({ workspaceId, connection })),
          );
          edge.driver.listRunning.mockImplementation(
            async (_connection: SandboxConnection, { workspaceId }: { workspaceId: string }) => {
              if (faultOf(workspaceId) === "listing") throw new Error("Provider refused.");
              return runs
                .filter((run) => run.workspace_id === workspaceId)
                .map((run) => ({ id: run.sandbox_id, createdAt: 0 }));
            },
          );
          edge.driver.stopById.mockImplementation(async (id: string) => {
            const [name, sandbox] = id.split(":");
            if (!workspaces[names.indexOf(name!)]!.stops[Number(sandbox)])
              throw new Error("Provider refused.");
          });
          const { events } = await reapOrphanSandboxes(
            database({
              rows: { agent_runs: runs },
              fails: (table, filters) =>
                table === "agent_jobs"
                  ? faultOf(String([filters.id].flat()[0]).split(":")[0]) === table
                  : faultOf(filters.workspace_id) === table,
            }),
          );
          expect(
            events.map((event) =>
              [
                event.event,
                "workspaceId" in event ? event.workspaceId : "",
                "sandboxId" in event ? event.sandboxId : "",
                "reason" in event ? event.reason : "",
              ].join(" "),
            ),
          ).toEqual(
            workspaces.flatMap(({ fault, stops }, index) => {
              const name = names[index];
              if (fault === "listing") return [`sandbox_list_failed ${name}  `];
              if (fault && stops.length)
                return [`sweep_incomplete ${name}  sandbox_ownership_unreadable`];
              return stops.map(
                (stopped, sandbox) =>
                  `${stopped ? "orphan_reaped" : "orphan_stop_failed"} ${name} ${name}:${sandbox} `,
              );
            }),
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("recovered publications", () => {
  /** A queue of saved publications whose output reused its input checkpoint. */
  function publicationQueue(adoptable: readonly boolean[]) {
    const publications = adoptable.map((_, index) => ({
      run_id: `run-${index}`,
      job_id: `job-${index}`,
      session_id: `session-${index}`,
      workspace_id: WORKSPACE,
      attempt_count: index + 1,
      publication_attempt_count: index + 2,
      claim_id: `claim-${index}`,
      retained_ref: null,
    }));
    const queue = [...publications];
    const adopted: string[] = [];
    const admin = database({
      rows: {
        session_checkpoint_publications: publications,
        session_source_deliveries: publications.map((publication) => ({
          ...publication,
          base_sha: "a",
          head_sha: "a",
        })),
      },
      rpc: (name, args) => {
        const index = Number(String(args.p_run_id).split("-")[1]);
        switch (name) {
          case "claim_session_checkpoint_publication": {
            const next = args.p_run_id
              ? queue.findIndex((publication) => publication.run_id === args.p_run_id)
              : 0;
            return { data: queue.splice(next, 1)[0]?.claim_id ?? null, error: null };
          }
          case "assert_session_checkpoint_publication_claim":
            return { data: true, error: null };
          case "adopt_session_checkpoint_publication":
            if (adoptable[index]) adopted.push(String(args.p_run_id));
            return { data: adoptable[index], error: null };
          default:
            return { data: null, error: { message: "unavailable" } };
        }
      },
    });
    return { admin, adopted };
  }
  const queue = fc.array(fc.boolean(), { minLength: 1, maxLength: 3 });

  // Fix: 41a704a8 (#1163)
  it("a checkpoint drain returns one recovery event per publication it adopts for others, and none for an attempt's own", async () => {
    await fc.assert(
      fc.asyncProperty(queue, fc.boolean(), fc.nat(), async (adoptable, own, pick) => {
        const { admin, adopted } = publicationQueue(adoptable);
        const runId = `run-${pick % adoptable.length}`;
        const result = await drainCheckpointPublications(admin, {
          prDrain: "skip",
          ...(own ? { runId, limit: 1 } : {}),
        });
        expect(result.adopted).toBe(adopted.length);
        expect(adopted).toEqual(
          adoptable.flatMap((ok, index) =>
            ok && (!own || runId === `run-${index}`) ? [`run-${index}`] : [],
          ),
        );
        expect(
          result.events.map((event) => [event.event, "runId" in event ? event.runId : null]),
        ).toEqual(own ? [] : adopted.map((id) => ["publication_adoption_recovered", id]));
      }),
    );
  });

  // Fix: 41a704a8 (#1163)
  it("the Node worker's reconciliation logs one recovery event per publication it adopts", async () => {
    await fc.assert(
      fc.asyncProperty(queue, async (adoptable) => {
        output.length = 0;
        const { admin, adopted } = publicationQueue(adoptable);
        // Every later step fails against this database; each one is isolated.
        await runReconciliation(admin);
        expect(loggedEvents().map(({ event, runId, origin }) => [event, runId, origin])).toEqual(
          adopted.map((id) => ["publication_adoption_recovered", id, "node-worker"]),
        );
      }),
      { numRuns: 20 },
    );
  });
});
