import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadSessionExecutionBudget, recordSessionRunUsage } from "./execution-budget";

afterEach(() => vi.useRealTimers());

/** The real client over a server that answers after `answerMs`, or never. */
function connect(answerMs: number | null, body: unknown) {
  const fetch = (_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      if (init?.signal?.aborted) return abort();
      init?.signal?.addEventListener("abort", abort, { once: true });
      if (answerMs !== null) setTimeout(() => resolve(Response.json(body)), answerMs);
    });
  return createClient<Database>("http://localhost:54321", "test-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch },
  });
}

const run = { attemptCount: 1, jobId: "job-1", runId: "run-1" };
const calls = {
  "budget lookup": (admin: ReturnType<typeof connect>, signal: AbortSignal) =>
    loadSessionExecutionBudget(admin, "session-1", signal),
  "usage write": (admin: ReturnType<typeof connect>, signal: AbortSignal) =>
    recordSessionRunUsage(admin, { ...run, signal, usage: { inputTokens: 1, outputTokens: 1 } }),
  "final usage write": (admin: ReturnType<typeof connect>, signal: AbortSignal) =>
    recordSessionRunUsage(admin, { ...run, finalize: true, signal }),
};

describe("execution budget calls given an attempt signal", () => {
  // Fix: bb1dc9ec (#930)
  it.each(["budget lookup", "usage write", "final usage write"] as const)(
    "end the %s with the abort reason at the instant of the abort, unless the server answered first",
    async (name) => {
      await fc.assert(
        fc.asyncProperty(
          fc.option(fc.integer({ min: 0, max: 5_000 }), { freq: 2 }),
          fc.integer({ min: 0, max: 5_000 }),
          async (answerMs, abortMs) => {
            fc.pre(answerMs !== abortMs);
            vi.useFakeTimers();
            const reason = new Error("The attempt is over.");
            const controller = new AbortController();
            if (abortMs === 0) controller.abort(reason);
            else setTimeout(() => controller.abort(reason), abortMs);
            const body =
              name === "budget lookup" ? [] : [{ accepted: true, exhaustion_code: null }];
            let outcome: unknown = "pending";
            void calls[name](connect(answerMs, body), controller.signal).then(
              () => (outcome = "answered"),
              (error: unknown) => (outcome = error),
            );
            await vi.advanceTimersByTimeAsync(abortMs);
            expect(outcome).toBe(answerMs !== null && answerMs < abortMs ? "answered" : reason);
          },
        ),
        { numRuns: 60 },
      );
    },
  );
});
