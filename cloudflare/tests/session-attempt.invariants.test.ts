import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { runClaimedJob } from "@/worker/loop";
import type { Env } from "../index";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
vi.mock("@/worker/loop", () => ({ runClaimedJob: vi.fn() }));
vi.mock("@/worker/heartbeat", () => ({
  registerWorker: vi.fn(async () => undefined),
  sendHeartbeat: vi.fn(async () => undefined),
  deregisterWorker: vi.fn(async () => undefined),
}));

afterEach(() => vi.restoreAllMocks());

const HOUR = 3_600_000;
/** When the attempt's deadline passes, relative to the Workflow's steps. */
const MOMENTS = ["before the claim", "during the claim", "while loading the job", "never"] as const;

// Fix: c0211e3f (#732)
it("whenever the deadline passes before execution, a Cloudflare attempt fails for good without running, and is retried only when interrupted in time", async () => {
  const bindings = env as unknown as Env;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...MOMENTS),
      // The claim is refused in time when another delivery already started the attempt.
      fc.boolean(),
      fc.record({ hasRun: fc.boolean(), maxRetries: fc.integer({ min: 0, max: 10 }) }),
      async (moment, alreadyStarted, { hasRun, maxRetries }) => {
        vi.mocked(runClaimedJob).mockReset().mockResolvedValue(undefined);
        const realNow = Date.now.bind(Date);
        const deadline = realNow() + HOUR;
        let elapsed = moment === "before the claim";
        const clock = vi
          .spyOn(Date, "now")
          .mockImplementation(() => realNow() + (elapsed ? 2 * HOUR : 0));

        const job = { id: "job", attempt_count: 2, status: "running", workspace_id: "workspace" };
        const settlements: string[] = [];
        const rpc = async (name: string, args: Record<string, unknown>) => {
          if (name === "begin_worker_dispatch") {
            if (moment === "during the claim") elapsed = true;
            // As in Postgres: an expired or already started attempt is refused.
            return { data: !elapsed && !alreadyStarted, error: null };
          }
          if (name.startsWith("fail_")) {
            // As in Postgres: only the retrying RPC can queue the job again.
            job.status = args.p_retry === true ? "queued" : "error";
            settlements.push(job.status);
            return { data: job.status, error: null };
          }
          throw new Error(`Unexpected RPC ${name}`);
        };
        const from = (table: string) => {
          const query = {
            select: () => query,
            eq: () => query,
            single: async () => {
              if (table === "agent_jobs" && moment === "while loading the job") elapsed = true;
              const dispatch = { deadline_at: new Date(deadline).toISOString() };
              return { data: table === "worker_dispatches" ? dispatch : { ...job }, error: null };
            },
            maybeSingle: async () => {
              const run = { id: "run", status: "running", source_recovery_required: false };
              if (table === "agent_runs") return { data: hasRun ? run : null, error: null };
              return { data: { value_json: maxRetries }, error: null };
            },
          };
          return query;
        };
        vi.mocked(createSupabaseAdminClient).mockReturnValue({ from, rpc } as never);

        const id = `job-${crypto.randomUUID()}-2`;
        const inspection = await introspectWorkflowInstance(bindings.SESSION_ATTEMPT, id);
        try {
          await bindings.SESSION_ATTEMPT.create({
            id,
            params: { jobId: "job", attemptCount: 2, workflowId: id },
          });
          await inspection.waitForStatus("complete");
        } finally {
          await inspection.dispose();
          clock.mockRestore();
        }

        const claimed = moment !== "before the claim" && !alreadyStarted;
        // Loading the job is reached only by a claimed attempt.
        const expired =
          moment === "before the claim" ||
          moment === "during the claim" ||
          (moment === "while loading the job" && claimed);
        const executed = moment === "never" && claimed;
        expect({ settlements, runs: vi.mocked(runClaimedJob).mock.calls.length }).toEqual({
          settlements: executed ? [] : [expired ? "error" : "queued"],
          runs: executed ? 1 : 0,
        });
      },
    ),
    {
      numRuns: 25,
      examples: MOMENTS.map((moment) => [moment, false, { hasRun: true, maxRetries: 3 }]),
    },
  );
}, 30_000);
