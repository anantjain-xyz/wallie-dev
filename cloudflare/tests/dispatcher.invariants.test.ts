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

/**
 * An admin client whose reads and RPCs are answered by table or function name;
 * `due` marks the read that looks only for due queued jobs.
 */
function stubAdmin(answer: (name: string, due?: boolean) => Result | Promise<Result>) {
  const from = (table: string) => {
    let due = false;
    const query = {
      select: () => query,
      eq: () => query,
      or: () => {
        due = true;
        return query;
      },
      is: () => query,
      in: () => query,
      lte: () => query,
      order: () => query,
      limit: () => query,
      then: (resolve: (value: Result) => unknown, reject?: (error: unknown) => unknown) =>
        Promise.resolve()
          .then(() => answer(table, due))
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
    onSchedule?: (id: string, params: { tick: number; previousTick?: number }) => void;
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
      create: async (pass: { id: string; params: { tick: number; previousTick?: number } }) =>
        options.onSchedule?.(pass.id, pass.params),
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

it("tells a maintenance pass when the pass before it started", async () => {
  stubAdmin(() => EMPTY);
  const previousTicks: (number | undefined)[] = [];
  for (const previous of [undefined, "complete"]) {
    await withDispatcher(
      {
        dispatch: true,
        previous,
        onSchedule: (_id, { previousTick }) => previousTicks.push(previousTick),
      },
      (dispatcher) => dispatcher.alarm(),
    );
  }
  expect(previousTicks).toEqual([undefined, 1]);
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

type Job = { status: "queued" | "running"; at: number; dueAt: number; blocked: boolean };

/**
 * Fires the dispatcher's alarms on a simulated clock for `forMs`, each database
 * call taking `latencyMs`. A job appears at `at`, unannounced; a claim starts the
 * first due queued job unless it is blocked.
 */
async function simulate(options: {
  jobs: Job[];
  forMs: number;
  latencyMs: number;
  undelivered?: boolean;
  kickAt?: number;
  kickDuringPass?: boolean;
}) {
  const start = Date.UTC(2026, 0, 1);
  let now = start;
  let calls = 0;
  let kick: (() => Promise<void>) | undefined;
  const claims: number[] = [];
  const started = new Map<Job, number>();
  const jobs = options.jobs.map((job) => ({ ...job }));
  const setNow = (value: number) => vi.setSystemTime((now = value));
  vi.useFakeTimers({ toFake: ["Date"] });
  setNow(start);
  stubAdmin(async (name, due) => {
    calls += 1;
    setNow(now + options.latencyMs);
    const elapsed = now - start;
    const present = jobs.filter((job) => job.at <= elapsed);
    const ready = present.filter((job) => job.status === "queued" && job.dueAt <= elapsed);
    if (name === "agent_jobs") return { data: due ? ready : present, error: null };
    if (name === "worker_dispatches" && options.undelivered)
      return { data: null, error: { message: "unavailable" } };
    if (name === "claim_next_worker_dispatch") {
      claims.push(elapsed);
      const job = ready.find(({ blocked }) => !blocked);
      if (job) {
        job.status = "running";
        started.set(job, elapsed);
      }
    }
    if (name === "cursor_auth_flows" && options.kickDuringPass) {
      const during = kick;
      kick = undefined;
      await during?.();
    }
    return EMPTY;
  });
  await withDispatcher({ dispatch: true, previous: "running" }, async (dispatcher, storage) => {
    let alarm: number | null = start;
    vi.spyOn(storage, "getAlarm").mockImplementation(async () => alarm);
    vi.spyOn(storage, "setAlarm").mockImplementation(async (at) => {
      alarm = Number(at);
    });
    kick = () => dispatcher.kick();
    let kickAt = options.kickAt;
    while (alarm !== null) {
      if (kickAt !== undefined && start + kickAt <= Math.max(now, alarm)) {
        setNow(Math.max(now, start + kickAt));
        kickAt = undefined;
        await dispatcher.kick();
      }
      if (alarm - start > options.forMs) break;
      setNow(Math.max(now, alarm));
      alarm = null;
      await dispatcher.alarm();
    }
  });
  return { calls, claims, jobs, started };
}

const running: Job = { status: "running", at: 0, dueAt: 0, blocked: false };

it("a job that becomes due while others run is claimed within seconds, whatever the job mix and with no wake", async () => {
  const job = fc.record({
    status: fc.constantFrom("queued" as const, "running" as const),
    at: fc.integer({ min: 0, max: 40_000 }),
    dueAt: fc.integer({ min: 0, max: 90_000 }),
    blocked: fc.boolean(),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(job, { maxLength: 5 }), async (mix) => {
      const { jobs, started } = await simulate({
        jobs: [running, ...mix],
        forMs: 120_000,
        latencyMs: 10,
      });
      for (const queued of jobs.filter(({ blocked }) => !blocked)) {
        // Every unblocked job was claimed, so none is left waiting.
        expect(queued.status).toBe("running");
        const startedAt = started.get(queued);
        // Two seconds to notice, plus this mix's passes when several fall due together.
        if (startedAt !== undefined)
          expect(startedAt - Math.max(queued.at, queued.dueAt)).toBeLessThanOrEqual(
            2_500 + 2_200 * mix.length,
          );
      }
    }),
    {
      numRuns: 60,
      examples: [
        [[{ status: "queued", at: 5_000, dueAt: 0, blocked: false }]],
        [[{ status: "queued", at: 0, dueAt: 33_000, blocked: false }]],
      ],
    },
  );
}, 30_000);

it("runs a full pass about every 10 seconds, not every 2, while jobs only run", async () => {
  // 70 ms is about what a production database call takes.
  const { calls, claims } = await simulate({
    jobs: [running],
    forMs: 600_000,
    latencyMs: 70,
  });
  const gaps = claims.slice(1).map((at, index) => at - claims[index]!);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10_000);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(13_000);
  expect(calls / 10).toBeLessThan(90);
});

it("keeps full passes 2 seconds apart while a due job cannot be claimed yet", async () => {
  const { claims } = await simulate({
    jobs: [running, { status: "queued", at: 0, dueAt: 0, blocked: true }],
    forMs: 20_000,
    latencyMs: 10,
  });
  expect(claims.length).toBeGreaterThanOrEqual(9);
});

it("retries an undelivered attempt after 2 seconds, not 10", async () => {
  const { calls } = await simulate({
    jobs: [running],
    forMs: 20_000,
    latencyMs: 0,
    undelivered: true,
  });
  const onePass = await simulate({
    jobs: [running],
    forMs: 0,
    latencyMs: 0,
    undelivered: true,
  });
  expect(calls).toBeGreaterThanOrEqual(10 * onePass.calls);
});

it("a kick runs a full pass at once, between passes or during one", async () => {
  const between = await simulate({
    jobs: [running],
    forMs: 9_000,
    latencyMs: 0,
    kickAt: 4_500,
  });
  expect(between.claims).toHaveLength(2);
  expect(between.claims[1]).toBeLessThanOrEqual(4_501);
  const during = await simulate({
    jobs: [running],
    forMs: 9_000,
    latencyMs: 0,
    kickDuringPass: true,
  });
  expect(during.claims).toEqual([0, 1]);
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
  jobRunning = false,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 0, 1) });
  stubAdmin((name, due) => {
    onCall?.(name);
    if (name === "agent_jobs" && jobRunning && !due)
      return { data: [{ id: "job-1" }], error: null };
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

it("a drain that made progress gets the next drain 2 seconds later even while a job runs", async () => {
  vi.mocked(drainCanonicalPullRequests).mockClear();
  const finishDrain = holdNextDrain();
  await withDuePullRequest(
    async ({ dispatcher, alarm, settled }) => {
      await dispatcher.alarm();
      finishDrain();
      await settled();
      expect(alarm.at).toBe(Date.now() + 2_000);
      vi.setSystemTime(alarm.at!);
      await dispatcher.alarm();
      expect(drainCanonicalPullRequests).toHaveBeenCalledTimes(2);
      await settled();
    },
    undefined,
    true,
  );
});
