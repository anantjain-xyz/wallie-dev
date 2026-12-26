import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import { CURRENT_DISPATCHER, RETIRED_DISPATCHERS } from "@/worker/cloudflare/dispatch";
import { Dispatcher, type Env } from "../index";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
// The real drain, unless a test gives it a result.
vi.mock("@/lib/pipeline/canonical-pr-publisher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pipeline/canonical-pr-publisher")>();
  return { ...actual, drainCanonicalPullRequests: vi.fn(actual.drainCanonicalPullRequests) };
});
// Session-event notices drain in the background and have their own test.
vi.mock("@/lib/bots/events", () => ({
  drainBotSessionEvents: vi.fn(),
  createBotSessionEventDrainer: () => ({
    run: () => false,
    running: () => false,
    hasMore: () => false,
  }),
}));

type Result = { data: unknown; error: { message: string } | null };
const EMPTY: Result = { data: [], error: null };

/** An admin client whose reads and RPCs are answered by table or function name. */
function stubAdmin(answer: (name: string) => Result | Promise<Result>) {
  const from = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      in: () => query,
      lte: () => query,
      order: () => query,
      limit: () => query,
      then: (resolve: (value: Result) => unknown, reject?: (error: unknown) => unknown) =>
        Promise.resolve()
          .then(() => answer(table))
          .then(resolve, reject),
    };
    return query;
  };
  const rpc = (name: string) => {
    const result = Promise.resolve().then(() => answer(name));
    return Object.assign(result, { abortSignal: () => result });
  };
  vi.mocked(createSupabaseAdminClient).mockReturnValue({ from, rpc } as never);
}

/** Runs `work` against a dispatcher with its own storage and a stub maintenance binding. */
async function withDispatcher<T>(
  options: {
    dispatch: boolean;
    name?: string;
    previous?: string;
    onSchedule?: (id: string) => void;
  },
  work: (
    dispatcher: Dispatcher,
    storage: DurableObjectStorage,
    state: DurableObjectState,
  ) => Promise<T>,
) {
  const bindings = env as unknown as Env;
  const stub = bindings.DISPATCHER.getByName(options.name ?? `dispatcher-${crypto.randomUUID()}`);
  return runInDurableObject(stub, async (_instance, state) => {
    if (options.previous) await state.storage.put("maintenance", "maintenance-1");
    const maintenance = {
      get: async () => ({ status: async () => ({ status: options.previous }) }),
      create: async ({ id }: { id: string }) => options.onSchedule?.(id),
    };
    const dispatcher = new Dispatcher(state, {
      ...bindings,
      MAINTENANCE: maintenance as unknown as Env["MAINTENANCE"],
      WALLIE_WORKER_DISPATCH_ENABLED: String(options.dispatch),
      WALLIE_WORKER_AUTH_ENABLED: "true",
    });
    try {
      return await work(dispatcher, state.storage, state);
    } finally {
      await state.storage.deleteAlarm();
    }
  });
}

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Fix: 465f5607 (#790)
it("however the dispatch batch ends, the first dispatch-enabled alarm of a minute schedules maintenance once, before a slow batch finishes, unless an earlier pass is still running", async () => {
  const failed: Result = { data: null, error: { message: "unavailable" } };
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("succeeds", "returns an error", "rejects", "hangs"),
      fc.constantFrom("worker_dispatches", "claim_next_worker_dispatch", "worker_auth_dispatches"),
      fc.constantFrom(undefined, "complete", "errored", "terminated", "running"),
      async (batch, step, previous) => {
        let release = () => {};
        const released = new Promise<void>((resolve) => (release = resolve));
        const events: string[] = [];
        stubAdmin((name) => {
          if (name !== step || batch === "succeeds") return EMPTY;
          if (batch === "returns an error") return failed;
          if (batch === "rejects") throw new Error("connection reset");
          return released.then(() => EMPTY);
        });
        const stored = await withDispatcher(
          { dispatch: true, previous, onSchedule: (id) => events.push(id) },
          async (dispatcher, storage) => {
            const alarm = dispatcher.alarm();
            // Ample turns for maintenance to be scheduled while the batch hangs.
            for (let turn = 0; turn < 30; turn += 1) await storage.get("turn");
            events.push("batch released");
            release();
            await alarm;
            return storage.get<string>("maintenance");
          },
        );
        const scheduled = events.filter((event) => event !== "batch released");
        if (previous === "running") {
          expect(scheduled).toEqual([]);
          expect(stored).toBe("maintenance-1");
        } else {
          expect(scheduled).toEqual([expect.stringMatching(/^maintenance-\d{6,}$/)]);
          expect(stored).toBe(scheduled[0]);
          if (batch === "hangs") expect(events).toEqual([stored, "batch released"]);
        }
      },
    ),
    {
      numRuns: 40,
      examples: [
        ["returns an error", "worker_dispatches", undefined],
        ["hangs", "worker_dispatches", "complete"],
      ],
    },
  );
}, 30_000);

// Fix: 41a704a8 (#1163)
it("every subset of the dispatcher's wake-up reads that fails is logged, each read once with its error, and no other read is", async () => {
  // `always`: also read when only Cursor sign-in is enabled.
  const READS = [
    { table: "agent_jobs", read: "active jobs", always: true },
    { table: "cursor_auth_flows", read: "Cursor sign-ins", always: true },
    { table: "session_pr_sync", read: "due canonical PRs", always: false },
    { table: "bot_turns", read: "bot turns", always: false },
  ];
  await fc.assert(
    fc.asyncProperty(
      fc.subarray(READS),
      fc.stringMatching(/^[a-z]{1,12}( [a-z]{1,12})?$/),
      fc.boolean(),
      async (failing, reason, dispatch) => {
        warn.mockClear();
        stubAdmin((name) =>
          failing.some(({ table }) => table === name)
            ? { data: null, error: { message: `${name}: ${reason}` } }
            : EMPTY,
        );
        await withDispatcher({ dispatch }, (dispatcher) => dispatcher.alarm());
        const logged = warn.mock.calls.filter(([message]) =>
          String(message).includes("wake-up check failed"),
        );
        expect(logged.map(([, detail]) => detail as unknown)).toEqual(
          failing
            .filter(({ always }) => always || dispatch)
            .map(({ table, read }) => ({ read, error: `${table}: ${reason}` })),
        );
      },
    ),
    { numRuns: 40, examples: [[READS, "statement timeout", true]] },
  );
});

it("a retired dispatcher ends its alarm chain without dispatching, while the current one keeps its recovery alarm", async () => {
  const reads: string[] = [];
  const scheduled: string[] = [];
  stubAdmin((name) => {
    reads.push(name);
    return EMPTY;
  });
  const visit = (name: string) =>
    withDispatcher(
      { dispatch: true, name, onSchedule: (id) => scheduled.push(id) },
      async (dispatcher, storage) => {
        await dispatcher.kick();
        const kicked = await storage.getAlarm();
        // Drop the kick's alarm: what is left is what the alarm handler arms.
        await storage.deleteAlarm();
        await dispatcher.alarm();
        return { kicked, armed: await storage.getAlarm() };
      },
    );

  // Each name production ever used is either current or retired, never both or neither.
  expect([CURRENT_DISPATCHER, ...RETIRED_DISPATCHERS].sort()).toEqual([
    "production",
    "production-wnam",
  ]);
  for (const name of RETIRED_DISPATCHERS)
    expect(await visit(name)).toEqual({ kicked: null, armed: null });
  expect(reads).toEqual([]);
  expect(scheduled).toEqual([]);

  const before = Date.now();
  const current = await visit(CURRENT_DISPATCHER);
  expect(current.kicked).not.toBeNull();
  expect(current.armed).toBeGreaterThanOrEqual(before + 60_000);
  expect(reads).toContain("claim_next_worker_dispatch");
  expect(scheduled).toHaveLength(1);
});

/**
 * Runs `work` on a stopped clock with one pull request row that is always due.
 * Alarms are recorded, not fired; `settled` waits for the background drains.
 */
async function withDuePullRequest<T>(
  work: (context: {
    dispatcher: Dispatcher;
    alarm: { at: number | null };
    settled: () => Promise<unknown>;
  }) => Promise<T>,
  onCall?: (name: string) => void,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 0, 1) });
  stubAdmin((name) => {
    onCall?.(name);
    if (name === "session_pr_sync") return { data: [{ session_id: "session-1" }], error: null };
    // Nothing is claimable: the claim answers null.
    return name === "claim_session_pr_sync" ? { data: null, error: null } : EMPTY;
  });
  return withDispatcher(
    { dispatch: true, previous: "running" },
    async (dispatcher, storage, state) => {
      const alarm: { at: number | null } = { at: null };
      vi.spyOn(storage, "getAlarm").mockImplementation(async () => alarm.at);
      vi.spyOn(storage, "setAlarm").mockImplementation(async (at) => {
        alarm.at = Number(at);
      });
      const waitUntil = vi.spyOn(state, "waitUntil");
      return work({
        dispatcher,
        alarm,
        settled: () => Promise.all(waitUntil.mock.calls.map(([task]) => task)),
      });
    },
  );
}

/** Keeps the next drain pending until the returned function ends it with one processed row. */
function holdNextDrain() {
  let finish = () => {};
  vi.mocked(drainCanonicalPullRequests).mockReturnValueOnce(
    new Promise((resolve) => (finish = () => resolve({ processed: 1, failed: 0 }))),
  );
  return () => finish();
}

it("a due pull request row that nobody can claim is tried once a minute, not every 2 seconds", async () => {
  const LATENCY_MS = 50;
  const calls: string[] = [];
  const passes: number[] = [];
  await withDuePullRequest(
    async ({ dispatcher, alarm, settled }) => {
      const end = Date.now() + 10 * 60_000;
      alarm.at = Date.now();
      while (alarm.at !== null && alarm.at < end) {
        vi.setSystemTime(Math.max(Date.now(), alarm.at));
        passes.push(Date.now());
        alarm.at = null;
        await dispatcher.alarm();
        await settled();
      }
    },
    (name) => {
      calls.push(name);
      vi.setSystemTime(Date.now() + LATENCY_MS);
    },
  );
  expect(passes).toHaveLength(10);
  // Every pass still tries the claim, so a row that becomes claimable is picked up.
  expect(calls.filter((name) => name === "claim_session_pr_sync")).toHaveLength(10);
});

it.each([
  { processed: 0, failed: 0, nextPassInMs: 60_000 },
  { processed: 1, failed: 0, nextPassInMs: 2_000 },
  { processed: 0, failed: 1, nextPassInMs: 2_000 },
])(
  "after a drain with $processed processed and $failed failed, the next pass is $nextPassInMs ms away",
  async ({ processed, failed, nextPassInMs }) => {
    vi.mocked(drainCanonicalPullRequests).mockResolvedValueOnce({ processed, failed });
    await withDuePullRequest(async ({ dispatcher, alarm, settled }) => {
      await dispatcher.alarm();
      await settled();
      expect(alarm.at).toBe(Date.now() + nextPassInMs);
    });
  },
);

it("a drain that made progress keeps an alarm that is already sooner", async () => {
  const finishDrain = holdNextDrain();
  await withDuePullRequest(async ({ dispatcher, alarm, settled }) => {
    await dispatcher.alarm();
    await dispatcher.kick();
    finishDrain();
    await settled();
    expect(alarm.at).toBe(Date.now() + 1);
  });
});

it("a row that becomes due during a drain gets its own drain 2 seconds after that one", async () => {
  vi.mocked(drainCanonicalPullRequests).mockClear();
  const finishDrain = holdNextDrain();
  await withDuePullRequest(async ({ dispatcher, alarm, settled }) => {
    await dispatcher.alarm();
    // This pass sees the row but must not start a second drain beside the first.
    await dispatcher.alarm();
    expect(drainCanonicalPullRequests).toHaveBeenCalledTimes(1);
    finishDrain();
    await settled();
    expect(alarm.at).toBe(Date.now() + 2_000);
    await dispatcher.alarm();
    expect(drainCanonicalPullRequests).toHaveBeenCalledTimes(2);
    await settled();
  });
});
