import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { cloudflareEnvSchema } from "@/env/cloudflare";
import { workerControlEnvSchema } from "@/env/worker";
import { SessionAttemptWorkflow } from "../index";

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    rpc: async () => ({ data: null, error: null }),
    from: () => ({}),
  }),
}));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const units: Record<string, number> = { second: 1000, minute: MINUTE, hour: 60 * MINUTE, day: DAY };

/** The time limit the Workflow puts on the step that runs a whole attempt. */
async function attemptStepLimit() {
  const limits: number[] = [];
  const step = {
    do: async (name: string, config: { timeout?: number | string }) => {
      if (name === "execute captured attempt") {
        const [, amount, unit] = String(config.timeout).match(/^(\d+) ([a-z]+?)s?$/) ?? [];
        limits.push(Number(amount) * units[unit!]!);
      }
      throw new Error("The step is not run here.");
    },
  };
  const payload = { attemptCount: 1, jobId: "job", workflowId: "job-1" };
  await SessionAttemptWorkflow.prototype.run
    .call(
      { env: {} } as unknown as SessionAttemptWorkflow,
      { instanceId: "job-1", payload } as WorkflowEvent<typeof payload>,
      step as unknown as WorkflowStep,
    )
    .catch(() => undefined);
  expect(limits).toHaveLength(1);
  return limits[0]!;
}

// Fix: cc80dc46 (#1034)
it("lets every attempt timeout up to 24 hours pass both worker environments and finish inside the Workflow's step, and refuses longer ones", async () => {
  const limit = await attemptStepLimit();
  const milliseconds = fc.oneof(
    fc.integer({ max: DAY, min: 1 }),
    fc.integer({ max: DAY, min: 30 * MINUTE + 1 }),
    fc.constantFrom(1, 30 * MINUTE, 30 * MINUTE + 1, 60 * MINUTE, DAY),
  );
  fc.assert(
    fc.property(milliseconds, fc.integer({ max: 100 * DAY, min: DAY + 1 }), (timeout, tooLong) => {
      for (const schema of [workerControlEnvSchema, cloudflareEnvSchema]) {
        const accepted = schema.safeParse({ WORKER_JOB_TIMEOUT_MS: `${timeout}` });
        expect(accepted.data?.WORKER_JOB_TIMEOUT_MS, accepted.error?.message).toBe(timeout);
        expect(schema.safeParse({ WORKER_JOB_TIMEOUT_MS: `${tooLong}` }).success).toBe(false);
      }
      expect(limit).toBeGreaterThanOrEqual(timeout);
    }),
    { numRuns: 200 },
  );
});
