import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sendHeartbeat } from "@/worker/heartbeat";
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

const bindings = env as unknown as Env;
const FUTURE = "2999-01-01T00:00:00Z";
/** A database error with a reason worth reading and a credential that must not be. */
const failure = fc
  .tuple(fc.stringMatching(/^[a-z]{4,10} [a-z]{4,10}$/), fc.stringMatching(/^ghs_[A-Za-z0-9]{36}$/))
  .map(([words, token]) => ({
    reason: `reason ${words}`,
    token,
    error: { code: "57014", message: `reason ${words}; Authorization: Bearer ${token}` },
  }));

/** Every read, write and RPC of a Workflow answers, except the `failing` one. */
function connect(failing: string, error: object) {
  const answer = (name: string, data: unknown) =>
    Promise.resolve(name === failing ? { data: null, error } : { data, error: null });
  const rows: Record<string, unknown> = {
    worker_dispatches: { deadline_at: FUTURE },
    agent_jobs: { id: "job", attempt_count: 2, status: "running", workspace_id: "workspace" },
    agent_runs: { id: "run", status: "running", source_recovery_required: false },
    worker_auth_dispatches: { flow_id: "flow" },
  };
  const from = (table: string) => {
    const query = {
      select: () => query,
      update: () => query,
      eq: () => query,
      is: () => query,
      in: () => query,
      gt: () => query,
      single: () => answer(table, rows[table]),
      maybeSingle: () => answer(table, rows[table] ?? null),
    };
    return query;
  };
  const rpc = (name: string) => answer(name, name.startsWith("fail_") ? "queued" : true);
  vi.mocked(createSupabaseAdminClient).mockReturnValue({ from, rpc } as never);
}

describe("a failed call of a Cloudflare Workflow", () => {
  it.each([
    "worker_dispatches",
    "begin_worker_dispatch",
    "agent_jobs",
    "the first heartbeat",
    "a later heartbeat",
  ])(
    "that starts or keeps up an attempt is logged with its redacted reason (%s)",
    async (failing) => {
      await fc.assert(
        fc.asyncProperty(failure, async ({ reason, token, error }) => {
          const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
          connect(failing, error);
          const beat = vi.mocked(sendHeartbeat).mockReset().mockResolvedValue(undefined);
          if (failing === "the first heartbeat") beat.mockRejectedValueOnce(error);
          vi.mocked(runClaimedJob).mockReset();
          if (failing === "a later heartbeat") {
            const realInterval = setInterval;
            vi.spyOn(globalThis, "setInterval").mockImplementation(((tick: () => void) =>
              realInterval(tick, 5)) as never);
            beat.mockResolvedValueOnce(undefined).mockRejectedValueOnce(error);
            vi.mocked(runClaimedJob).mockImplementation(async () => {
              await vi.waitFor(() => expect(beat.mock.calls.length).toBeGreaterThan(1));
            });
          }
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
          }
          const logged = JSON.stringify(warn.mock.calls);
          vi.restoreAllMocks();
          expect(logged).toContain(reason);
          expect(logged).not.toContain(token);
        }),
        { numRuns: 3 },
      );
    },
    30_000,
  );

  it.each(["worker_auth_dispatches", "cursor_auth_flows"])(
    "of a Cursor sign-in ends the Workflow with its redacted reason (%s)",
    async (failing) => {
      await fc.assert(
        fc.asyncProperty(failure, async ({ reason, token, error }) => {
          connect(failing, error);
          const id = `cursor-${crypto.randomUUID()}`;
          const inspection = await introspectWorkflowInstance(bindings.CURSOR_AUTH, id);
          try {
            const instance = await bindings.CURSOR_AUTH.create({
              id,
              params: { flowId: "flow", claimToken: "claim", workflowId: id },
            });
            await inspection.waitForStatus("errored");
            const ended = JSON.stringify((await instance.status()).error);
            expect(ended).toContain(reason);
            expect(ended).not.toContain(token);
          } finally {
            await inspection.dispose();
          }
        }),
        { numRuns: 3 },
      );
    },
    30_000,
  );
});
