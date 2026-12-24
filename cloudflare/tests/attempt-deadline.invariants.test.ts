import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import { runClaimedJob } from "@/worker/loop";
import type { Env } from "../index";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
vi.mock("@/worker/loop", () => ({ runClaimedJob: vi.fn() }));
vi.mock("@/worker/heartbeat", () => ({
  registerWorker: vi.fn(async () => {}),
  sendHeartbeat: vi.fn(async () => {}),
  deregisterWorker: vi.fn(async () => {}),
}));

const bindings = env as unknown as Env;
const hour = 3_600_000;

beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));

describe("Workflow attempt deadlines", () => {
  // Fix: c0211e3f (#732)
  it("retires a Workflow attempt as past its deadline if and only if the deadline passed before it could execute", async () => {
    for (const expiresDuring of ["dispatch", "begin_worker_dispatch", "agent_jobs", "never"]) {
      for (const problem of ["nothing", "claim refused", "execution interrupted"]) {
        let expired = expiresDuring === "dispatch";
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockImplementation(() => now + (expired ? hour : 0));
        const calls: string[] = [];
        const admin = createClient<Database>("https://database.invalid", "fixture-key", {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
          global: {
            fetch: async (input) => {
              const { pathname } = new URL(String(input));
              const name = pathname.split("/").at(-1) ?? "";
              if (pathname.includes("/rpc/")) calls.push(name);
              if (name === expiresDuring) expired = true;
              switch (name) {
                case "worker_dispatches":
                  return Response.json({ deadline_at: new Date(now + hour / 2).toISOString() });
                case "begin_worker_dispatch":
                  return Response.json(problem !== "claim refused");
                case "agent_jobs":
                  return Response.json({ id: "job", attempt_count: 1, status: "running" });
                case "agent_runs":
                  return Response.json({ id: "run", status: "running", workspace_id: "own" });
                case "workspace_agent_config":
                  return Response.json({ value_json: 3 });
                default:
                  return Response.json("error");
              }
            },
          },
        });
        vi.mocked(createSupabaseAdminClient).mockReturnValue(admin);
        vi.mocked(runClaimedJob).mockImplementation(async () => {
          if (problem === "execution interrupted") throw new Error("Connection lost.");
        });
        const workflowId = `job-${crypto.randomUUID()}-1`;
        const inspection = await introspectWorkflowInstance(bindings.SESSION_ATTEMPT, workflowId);
        try {
          await bindings.SESSION_ATTEMPT.create({
            id: workflowId,
            params: { jobId: "job", attemptCount: 1, workflowId },
          });
          await inspection.waitForStatus("complete");
        } finally {
          await inspection.dispose();
          clock.mockRestore();
        }
        const late =
          expiresDuring === "dispatch" ||
          expiresDuring === "begin_worker_dispatch" ||
          (expiresDuring === "agent_jobs" && problem !== "claim refused");
        expect(
          calls.filter((name) => /^fail_\w+_job_attempt$/.test(name)),
          `deadline passed during ${expiresDuring}, problem: ${problem}`,
        ).toEqual(
          late
            ? ["fail_deadline_session_job_attempt"]
            : problem === "nothing"
              ? []
              : ["fail_stalled_session_job_attempt"],
        );
      }
    }
  });
});
