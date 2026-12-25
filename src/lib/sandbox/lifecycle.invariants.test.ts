import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { finalizeSandboxAcquisition, runBoundedSandboxProviderOperation } from "./lifecycle";
import { SANDBOX_PROVIDER_IDS, type CreateSessionSandboxInput, type SandboxHandle } from "./types";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What `promise` came to, and when, on the fake clock. */
function observe<T>(promise: Promise<T>) {
  const startedAt = Date.now();
  const seen: { error?: unknown; settledAfter?: number; value?: T } = {};
  void promise.then(
    (value) => Object.assign(seen, { settledAfter: Date.now() - startedAt, value }),
    (error: unknown) => Object.assign(seen, { error, settledAfter: Date.now() - startedAt }),
  );
  return seen;
}

describe("a provider call", () => {
  // Distinct instants, so no two of the answer, the deadline and the abort coincide.
  const instants = fc
    .uniqueArray(fc.integer({ min: 1, max: 10_000 }), { maxLength: 3, minLength: 3 })
    .map(([answerMs, deadlineMs, abortMs]) => ({ abortMs, answerMs, deadlineMs }));

  // Fix: 66e300de (#312)
  it("settles at its answer, its deadline or its cancellation, whichever is first, and a value that arrives later is cleaned up once", async () => {
    await fc.assert(
      fc.asyncProperty(
        instants,
        fc.constantFrom("value", "error"),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async ({ abortMs, answerMs, deadlineMs }, answer, cancels, honorsAbort, cleanupFails) => {
          const caller = new AbortController();
          const canceled = new Error("canceled by the caller");
          const failure = new Error("provider failure");
          const value = {};
          const cleaned: unknown[] = [];
          const call = observe(
            runBoundedSandboxProviderOperation({
              onLateSuccess: async (late) => {
                cleaned.push(late);
                if (cleanupFails) throw new Error("cleanup failed");
              },
              operation: "acquire",
              provider: "e2b",
              run: async (signal) => {
                await wait(answerMs);
                if (answer === "error") throw failure;
                if (honorsAbort) signal.throwIfAborted();
                return value;
              },
              signal: caller.signal,
              timeoutMs: deadlineMs,
            }),
          );
          if (cancels) setTimeout(() => caller.abort(canceled), abortMs);
          await vi.advanceTimersByTimeAsync(20_000);

          const endMs = Math.min(deadlineMs, cancels ? abortMs : Infinity);
          expect(call.settledAfter).toBe(Math.min(answerMs, endMs));
          if (answerMs < endMs) {
            if (answer === "value") expect(call.value).toBe(value);
            else expect(call.error).toBe(failure);
          } else if (endMs === deadlineMs) {
            expect(call.error).toMatchObject({ name: "SandboxProviderDeadlineError" });
          } else {
            expect(call.error).toBe(canceled);
          }
          const arrivesLate = answerMs > endMs && answer === "value" && !honorsAbort;
          expect(cleaned).toEqual(arrivesLate ? [value] : []);
        },
      ),
      { numRuns: 200 },
    );
  });
});

type Step = "recording the sandbox" | "the setup command" | "the setup command's result";
const steps: Step[] = ["recording the sandbox", "the setup command", "the setup command's result"];

/** Acquires a sandbox whose steps take a second each; `at` runs as each step starts. */
function acquire(input: {
  at?: (step: Step) => void;
  signal?: AbortSignal;
  stop: () => Promise<void>;
  provider: (typeof SANDBOX_PROVIDER_IDS)[number];
}) {
  const recorded: string[] = [];
  const step = async (name: Step) => {
    await wait(500);
    input.at?.(name);
    await wait(500);
  };
  const handle: SandboxHandle = {
    exec: async () => {
      await step("the setup command");
      return {
        exitCode: step("the setup command's result").then(() => 0),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({ stderr: "", stdout: "" }),
      };
    },
    id: "sandbox",
    readFile: async () => null,
    repoPath: "/repo",
    stop: input.stop,
    writeFile: async () => undefined,
  };
  const request: CreateSessionSandboxInput = {
    agentProvider: "codex",
    baseBranch: "main",
    branch: "wallie/session",
    installationToken: "installation-token",
    onSandboxCreated: async ({ sandboxId }) => {
      recorded.push(sandboxId);
      await step("recording the sandbox");
    },
    repoFullName: "acme/app",
    sessionId: "session",
    signal: input.signal,
  };
  const acquisition = observe(
    finalizeSandboxAcquisition({
      handle,
      provider: input.provider,
      repoAlreadyCloned: false,
      request,
    }),
  );
  return { acquisition, handle, recorded };
}

const provider = fc.constantFrom(...SANDBOX_PROVIDER_IDS);
const stopOutcome = fc.constantFrom("stops", "rejects", "throws at once");
const stopWith = (outcome: string, stopped: () => void) => (): Promise<void> => {
  stopped();
  if (outcome === "throws at once") throw new Error("stop failed");
  return outcome === "stops" ? wait(100) : wait(100).then(() => Promise.reject(new Error("stop")));
};

describe("a sandbox the provider created", () => {
  // Fix: 66e300de (#312)
  it("whose setup fails is stopped and rejects with that setup error, whether or not the stop fails too", async () => {
    await fc.assert(
      fc.asyncProperty(
        provider,
        fc.constantFrom(...steps),
        stopOutcome,
        fc.anything({ maxDepth: 1 }),
        async (id, failing, outcome, reason) => {
          let stops = 0;
          const { acquisition } = acquire({
            at: (step) => {
              if (step === failing) throw reason;
            },
            provider: id,
            stop: stopWith(outcome, () => (stops += 1)),
          });
          await vi.advanceTimersByTimeAsync(10_000);
          expect(acquisition.settledAfter).toBeGreaterThan(0);
          expect("error" in acquisition).toBe(true);
          expect(acquisition.error).toBe(reason);
          expect(stops).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 93d67a05 (#775)
  it("has its id recorded before a cancellation is honored, whenever that comes, and is then stopped", async () => {
    await fc.assert(
      fc.asyncProperty(
        provider,
        // Before the sandbox arrives (the case that lost the id), or at any instant of its setup.
        fc.oneof(fc.constant(-1), fc.integer({ min: 1, max: 4_000 })),
        stopOutcome,
        async (id, abortMs, outcome) => {
          const caller = new AbortController();
          const canceled = new Error("canceled by the caller");
          if (abortMs < 0) caller.abort(canceled);
          else setTimeout(() => caller.abort(canceled), abortMs);
          let stops = 0;
          const { acquisition, handle, recorded } = acquire({
            provider: id,
            signal: caller.signal,
            stop: stopWith(outcome, () => (stops += 1)),
          });
          await vi.advanceTimersByTimeAsync(10_000);
          expect(recorded).toEqual([handle.id]);
          // Recording, the command and its result take three seconds.
          if (abortMs < 3_000) {
            expect(acquisition.error).toBe(canceled);
            expect(stops).toBe(1);
          } else if (abortMs > 3_000) {
            expect(acquisition.value).toBe(handle);
            expect(stops).toBe(0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
