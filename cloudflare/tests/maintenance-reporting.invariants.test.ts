import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import { drainCheckpointPublications } from "@/lib/pipeline/checkpoint-publication";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { RecoveryEvent } from "@/lib/worker/recovery-events";
import { reapOrphanSandboxes, type SandboxReapResult } from "@/worker/sandbox-reaper";
import { sweepStalledRuns, type StallSweepResult } from "@/worker/stall-detector";
import { Dispatcher, MaintenanceWorkflow, type Env } from "../index";
import type { runMaintenanceStep } from "../maintenance-steps";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
vi.mock("@/lib/pipeline/canonical-pr-publisher", () => ({ drainCanonicalPullRequests: vi.fn() }));
vi.mock("@/lib/pipeline/checkpoint-publication", () => ({ drainCheckpointPublications: vi.fn() }));
vi.mock("@/worker/stall-detector", () => ({ sweepStalledRuns: vi.fn() }));
vi.mock("@/worker/sandbox-reaper", () => ({ reapOrphanSandboxes: vi.fn() }));
vi.mock("@/lib/bots/events", () => ({
  drainBotSessionEvents: vi.fn(),
  createBotSessionEventDrainer: () => ({ run: () => false, hasMore: () => false }),
}));

type Perform = (name: string, task: () => Promise<unknown>) => Promise<unknown>;
const pass = vi.hoisted(() => ({ perform: undefined as Perform | undefined }));
/** Runs each grouped step for real, with every task inside it carried out by `perform`. */
vi.mock("../maintenance-steps", async (importOriginal) => {
  const actual = await importOriginal<{ runMaintenanceStep: typeof runMaintenanceStep }>();
  const inline = { do: (...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)() };
  return {
    runMaintenanceStep: ((_step, name, tasks) =>
      actual.runMaintenanceStep(
        inline as unknown as Parameters<typeof runMaintenanceStep>[0],
        name,
        tasks.map(([task, run]) => [task, () => pass.perform!(task, async () => run())]),
      )) satisfies typeof runMaintenanceStep,
  };
});

const bindings = env as unknown as Env;
let output: { message: unknown; error: unknown; task: unknown }[];

beforeEach(() => {
  output = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((message: unknown, detail?: unknown) => {
      const { error, task } = (detail ?? {}) as Record<string, unknown>;
      output.push({ message, error, task });
    });
});
afterEach(() => vi.restoreAllMocks());

/** Runs one maintenance cycle whose tasks and ungrouped steps are carried out by `perform`. */
async function maintain(perform: Perform) {
  pass.perform = perform;
  const step = {
    do: (name: string, ...rest: unknown[]) => perform(name, rest.at(-1) as () => Promise<unknown>),
  };
  await MaintenanceWorkflow.prototype.run.call(
    { env: bindings } as unknown as MaintenanceWorkflow,
    { payload: { tick: 1 } } as Parameters<MaintenanceWorkflow["run"]>[0],
    step as unknown as Parameters<MaintenanceWorkflow["run"]>[1],
  );
}

const words = fc.stringMatching(/^[a-z]{4,10} [a-z]{4,10}$/).map((text) => `reason ${text}`);
const secret = fc.stringMatching(/^ghs_[A-Za-z0-9]{36}$/);
/** An error whose own message and cause both matter, one of them carrying a credential. */
const failure = fc.tuple(words, words, secret).map(([outer, inner, token]) => ({
  reasons: [outer, inner],
  token,
  error: new Error(outer, { cause: new Error(`${inner}; Authorization: Bearer ${token}`) }),
}));

describe("Cloudflare maintenance reporting", () => {
  // Fix: 2f9e0d55 (#1172)
  it("logs the redacted error and cause of every maintenance task that fails, whichever tasks fail together", async () => {
    const names: string[] = [];
    await maintain(async (name) => void names.push(name));
    // Waking the dispatcher is not a task: its failure fails the Workflow itself.
    const tasks = names.filter((name) => name !== "wake dispatcher");
    expect(tasks.length).toBeGreaterThan(50);

    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constant(tasks), fc.subarray(tasks)),
        fc.array(failure, { minLength: 1, maxLength: 4 }),
        async (failing, failures) => {
          output = [];
          const failureOf = (name: string) => failures[failing.indexOf(name) % failures.length]!;
          await maintain(async (name) => {
            if (failing.includes(name)) throw failureOf(name).error;
          });
          expect(output.map(({ task }) => String(task))).toEqual(
            failing.map((name) => name.replace(/^run factory /, "factory ")),
          );
          failing.forEach((name, index) => {
            const logged = String(output[index]!.error);
            for (const reason of failureOf(name).reasons) expect(logged).toContain(reason);
            expect(logged).not.toContain(failureOf(name).token);
          });
        },
      ),
      { numRuns: 30 },
    );
  });

  // Fix: 2f9e0d55 (#1172)
  it("logs the redacted error and cause when starting maintenance, a dispatch batch or a pull request drain fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.constantFrom("maintenance", "batch", "pull requests"), { minLength: 1 }),
        failure,
        async (failing, { reasons, token, error }) => {
          output = [];
          const table = (name: string) => {
            const query = {
              then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
                (name === "worker_dispatches" && failing.includes("batch")
                  ? Promise.resolve({ data: null, error })
                  : Promise.resolve({
                      data: name === "session_pr_sync" ? [{ session_id: "session" }] : [],
                      count: 0,
                      error: null,
                    })
                ).then(resolve, reject),
            } as Record<string, unknown>;
            for (const method of ["select", "eq", "is", "in", "lte", "order", "limit"])
              query[method] = () => query;
            return query;
          };
          vi.mocked(createSupabaseAdminClient).mockReturnValue({
            from: table,
            rpc: async () => ({ data: null, error: null }),
          } as never);
          vi.mocked(drainCanonicalPullRequests).mockImplementation(async () => {
            if (failing.includes("pull requests")) throw error;
            return { processed: 0, failed: 0 };
          });
          const maintenance = {
            create: async () => {
              if (failing.includes("maintenance")) throw error;
            },
            get: async () => ({ status: async () => ({ status: "unknown" }) }),
          };
          const stub = bindings.DISPATCHER.getByName(`reporting-${crypto.randomUUID()}`);
          await runInDurableObject(stub, async (_instance, state) => {
            const background = vi.spyOn(state, "waitUntil");
            const dispatcher = new Dispatcher(state, {
              ...bindings,
              MAINTENANCE: maintenance as unknown as Env["MAINTENANCE"],
              WALLIE_WORKER_DISPATCH_ENABLED: "true",
              WALLIE_WORKER_AUTH_ENABLED: "false",
            });
            await dispatcher.alarm();
            await Promise.all(background.mock.calls.map(([work]) => work));
            await state.storage.deleteAlarm();
          });

          const reports = {
            maintenance: "[cloudflare-dispatch] maintenance failed; recovery alarm armed",
            batch: "[cloudflare-dispatch] batch failed; recovery alarm armed",
            "pull requests": "[cloudflare-dispatch] canonical PR drain deferred",
          };
          expect(output.map(({ message }) => message).sort()).toEqual(
            failing.map((name) => reports[name]).sort(),
          );
          for (const { error: logged } of output) {
            for (const reason of reasons) expect(String(logged)).toContain(reason);
            expect(String(logged)).not.toContain(token);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  const attempt = fc.record({
    workspaceId: fc.constant("workspace"),
    sessionId: fc.uuid(),
    jobId: fc.uuid(),
    attemptCount: fc.integer({ min: 1, max: 9 }),
    runId: fc.uuid(),
  });
  /** Each maintenance task that recovers work, the events it can find, and how it returns them. */
  const sweeps = {
    "stall recovery": {
      event: fc.oneof(
        attempt.map((entity): RecoveryEvent => ({ event: "publication_ack_recovered", ...entity })),
        attempt.map(
          (entity): RecoveryEvent => ({
            event: "sweep_incomplete",
            sweep: "stall",
            reason: "stall_recovery_failed",
            ...entity,
          }),
        ),
      ),
      returns: (events: RecoveryEvent[]) =>
        vi.mocked(sweepStalledRuns).mockResolvedValue({
          events,
          claimedAttemptKeys: [],
        } as Partial<StallSweepResult> as StallSweepResult),
    },
    "sandbox reaping": {
      event: attempt.map(
        ({ workspaceId }): RecoveryEvent => ({
          event: "sweep_incomplete",
          sweep: "reaper",
          reason: "sandbox_ownership_unreadable",
          workspaceId,
          provider: "e2b",
        }),
      ),
      returns: (events: RecoveryEvent[]) =>
        vi
          .mocked(reapOrphanSandboxes)
          .mockResolvedValue({ events } as Partial<SandboxReapResult> as SandboxReapResult),
    },
    "checkpoint publication": {
      event: attempt.map(
        (entity): RecoveryEvent => ({
          event: "publication_adoption_recovered",
          publicationAttemptCount: 2,
          ...entity,
        }),
      ),
      returns: (events: RecoveryEvent[]) =>
        vi
          .mocked(drainCheckpointPublications)
          .mockResolvedValue({ adopted: events.length, failed: 0, events }),
    },
  };

  const logsEveryEvent = (task: keyof typeof sweeps) =>
    fc.assert(
      fc.asyncProperty(
        fc.array(sweeps[task].event, { minLength: 1, maxLength: 6 }),
        async (events) => {
          output = [];
          sweeps[task].returns(events);
          await maintain(async (name, run) => {
            if (name === task) await run();
          });
          const lines = output.map(({ message }) => JSON.parse(String(message)) as object);
          expect(lines).toEqual(
            events.map((event) =>
              expect.objectContaining({ ...event, origin: "cloudflare-maintenance" }),
            ),
          );
        },
      ),
      { numRuns: 50 },
    );

  // Fix: 8a85bec3 (#1162)
  it("logs every recovery event a stall sweep returns", () => logsEveryEvent("stall recovery"));

  // Fix: 8a85bec3 (#1162)
  it("logs every recovery event a sandbox reaper sweep returns", () =>
    logsEveryEvent("sandbox reaping"));

  // Fix: 41a704a8 (#1163)
  it("logs every recovery event a checkpoint publication drain returns", () =>
    logsEveryEvent("checkpoint publication"));
});
