import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RUNTIME_INVARIANT_MONITOR_TICKS } from "@/worker/invariant-monitor";
import type { Env } from "../index";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
// Calls the web app over HTTP; everything else runs for real against the stub database.
vi.mock("@/lib/factory-event-subscriptions/relay", () => ({
  requestFactoryEventDispatch: vi.fn(),
}));

const MONITOR_RPC = "record_runtime_invariant_violations";

/** RPC results of a healthy, empty database. Any other RPC returns null. */
const HEALTHY: Record<string, unknown> = {
  list_factory_workflow_branch_repository_bases: [],
  list_factory_workflow_repository_deliveries: [],
  claim_factory_workflow_sandbox_stops: [],
  prune_factory_oauth_credentials: { authorizations_deleted: 0, token_pairs_deleted: 0 },
  prune_factory_command_admissions: { admissions_deleted: 0, leases_deleted: 0 },
  list_run_export_cleanup: [],
  process_factory_scorer_sampling: {
    candidate_count: 0,
    eligible_count: 0,
    sampled_count: 0,
    excluded_count: 0,
  },
  maintain_factory_evaluation_queue: {
    receipts_processed: 0,
    jobs_admitted: 0,
    attempts_recovered: 0,
    jobs_requeued: 0,
    jobs_failed: 0,
  },
  process_factory_flow_projection: { processed: 0, hasMore: false },
  process_factory_routing_canary_alerts: { evaluated: 0, created: 0 },
  reconcile_factory_benchmark_schedules: 0,
  reconcile_factory_benchmark_evaluations: 0,
  process_factory_failure_cohorts: 0,
  prune_factory_analytics_exports: 0,
  expire_factory_delivery_dispatches: 0,
  drain_github_connector_comment_retries: 0,
  list_due_factory_automation_schedules: [],
  list_factory_actions_dispatches: [],
  reserve_factory_actions_observations: [],
  claim_slack_connector_event: [],
  claim_slack_review_action: [],
  claim_connector_outbound_delivery: [],
  [MONITOR_RPC]: [],
};

/** The task each RPC belongs to. */
const TASK_OF_RPC = [
  ["reconcile_factory_benchmark_schedules", "benchmark schedules"],
  ["prune_factory_oauth_credentials", "OAuth credential cleanup"],
  ["prune_factory_command_admissions", "factory command cleanup"],
  ["process_factory_flow_projection", "factory flow projection"],
  ["process_factory_scorer_sampling", "factory scorer sampling"],
  ["maintain_factory_evaluation_queue", "factory evaluation queue"],
  ["process_factory_failure_cohorts", "factory failure cohorts"],
  ["process_factory_routing_canary_alerts", "routing canary alerts"],
  ["expire_factory_delivery_dispatches", "factory delivery dispatch expiry"],
  ["drain_github_connector_comment_retries", "GitHub deferred comments"],
  [MONITOR_RPC, "runtime invariant monitor"],
] as const;

const settled = { data: [], count: 0, error: null };

/** Every query builder method the maintenance tasks use on an empty table. */
function emptyTable(result: object = settled) {
  const query = {
    select: () => query,
    eq: () => query,
    neq: () => query,
    or: () => query,
    in: () => query,
    is: () => query,
    not: () => query,
    order: () => query,
    limit: () => query,
    range: () => query,
    then: (resolve: (value: object) => unknown) => Promise.resolve(result).then(resolve),
  };
  return query;
}

/** One maintenance pass with these RPCs or tables broken; returns its RPCs and retried tasks. */
async function maintenancePass(tick: number, broken: readonly string[], previousTick?: number) {
  const bindings = env as unknown as Env;
  const rpcs: string[] = [];
  const failed = { data: null, error: { message: "unavailable" } };
  const rpc = (name: string) => {
    rpcs.push(name);
    const result = broken.includes(name) ? failed : { data: HEALTHY[name] ?? null, error: null };
    const request: Promise<unknown> &
      Record<"abortSignal" | "single" | "maybeSingle", () => unknown> = Object.assign(
      Promise.resolve(result),
      {
        abortSignal: () => request,
        single: () => request,
        maybeSingle: () => request,
      },
    );
    return request;
  };
  const from = (table: string) => emptyTable(broken.includes(table) ? failed : settled);
  vi.mocked(createSupabaseAdminClient).mockReturnValue({ from, rpc } as never);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const id = `maintenance-${crypto.randomUUID()}`;
  const inspection = await introspectWorkflowInstance(bindings.MAINTENANCE, id);
  try {
    await bindings.MAINTENANCE.create({ id, params: { tick, previousTick } });
    await inspection.waitForStatus("complete");
    const retries = warn.mock.calls.flatMap(([message, detail]) =>
      message === "[cloudflare-maintenance] task will retry next cycle"
        ? [detail as { task: string; error: string }]
        : [],
    );
    return { rpcs, retried: retries.map(({ task }) => task), retries };
  } finally {
    await inspection.dispose();
    warn.mockRestore();
  }
}

// Fix: 18b6bb55 (#1174)
it("at every tick, a maintenance pass over a healthy empty database retries no task, and calls the invariant monitor exactly on its own ticks", async () => {
  const start = Math.floor(Date.UTC(2026, 11, 1) / 60_000);
  const everyPass = (await maintenancePass(1, [])).rpcs.sort();
  expect(everyPass.length).toBeGreaterThan(40);
  for (let tick = start; tick < start + 2 * RUNTIME_INVARIANT_MONITOR_TICKS; tick += 1) {
    const { rpcs, retried } = await maintenancePass(tick, []);
    const monitored = tick % RUNTIME_INVARIANT_MONITOR_TICKS === 0;
    expect({ tick, retried }).toEqual({ tick, retried: [] });
    expect(rpcs.sort()).toEqual([...everyPass, ...(monitored ? [MONITOR_RPC] : [])].sort());
  }
}, 30_000);

it("runs the invariant monitor when a long pass skipped the monitor's tick", async () => {
  const due = 10 * RUNTIME_INVARIANT_MONITOR_TICKS;
  expect((await maintenancePass(due + 1, [], due - 1)).rpcs).toContain(MONITOR_RPC);
  expect((await maintenancePass(due + 2, [], due)).rpcs).not.toContain(MONITOR_RPC);
}, 30_000);

// Fix: 18b6bb55 (#1174)
it("whichever of eleven maintenance RPCs fail, exactly the tasks that need them log a retry", async () => {
  await fc.assert(
    fc.asyncProperty(fc.nat(10_000), fc.subarray([...TASK_OF_RPC]), async (tick, broken) => {
      const { retried } = await maintenancePass(
        tick,
        broken.map(([name]) => name),
      );
      const monitored = tick % RUNTIME_INVARIANT_MONITOR_TICKS === 0;
      const expected = broken.filter(([name]) => name !== MONITOR_RPC || monitored);
      expect([...retried].sort()).toEqual(expected.map(([, task]) => task).sort());
    }),
    { numRuns: 12, examples: [[0, [...TASK_OF_RPC]]] },
  );
}, 30_000);

it("a queue that cannot be inspected is logged with the database's reason", async () => {
  const { retries } = await maintenancePass(1, ["agent_jobs"]);
  expect(retries).toContainEqual({
    task: "queue health",
    error: expect.stringContaining("unavailable"),
  });
}, 30_000);
