// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRealtimeRecovery } from "./realtime-recovery";

const FAILURES = ["CLOSED", "CHANNEL_ERROR", "TIMED_OUT"] as const;
const failure = fc.constantFrom(...FAILURES);
const channelStatus = fc.oneof(fc.constant("SUBSCRIBED" as const), failure);

/** Longest wait before a channel is replaced: the 30 s step plus 20% jitter. */
const LONGEST_REJOIN_MS = 36_000;
/** A hung read is cut off after 10 s and the next one starts at most 10 s later. */
const LONGEST_REREAD_MS = 20_400;

type Read = "ok" | "fail" | "hang";
type Channel = { key: string; removed: boolean; report: (status: string) => void };

/** One page: every channel it ever opened, its reads, and the page events that reach the controller. */
function openPage(options: { closeOnRemove?: boolean; jitter?: number } = {}) {
  const channels: Channel[] = [];
  const registered = new Map<string, () => void>();
  const states: string[] = [];
  const page = { online: true, visible: true, read: "ok" as Read, reads: 0 };
  const recovery = createRealtimeRecovery({
    online: () => page.online,
    available: () => page.online && page.visible,
    random: () => options.jitter ?? 0.5,
    report: () => undefined,
  });
  const detach = recovery.attach();
  recovery.subscribe(() => states.push(recovery.getSnapshot().connection));
  return {
    channels,
    page,
    recovery,
    states,
    current: (key: string) =>
      channels.findLast((channel) => channel.key === key && !channel.removed),
    open(key: string) {
      registered.set(
        key,
        recovery.register({
          key,
          role: "runs",
          required: key !== "history",
          refresh: () => {
            page.reads += 1;
            if (page.read === "ok") return Promise.resolve();
            return page.read === "fail"
              ? Promise.reject(new Error("HTTP 503"))
              : new Promise(() => undefined);
          },
          subscribe: (report) => {
            const channel: Channel = { key, removed: false, report };
            channels.push(channel);
            return () => {
              channel.removed = true;
              if (options.closeOnRemove) report("CLOSED");
            };
          },
        }),
      );
    },
    close(key: string) {
      registered.get(key)?.();
      registered.delete(key);
    },
    set(next: Partial<Pick<typeof page, "online" | "visible">>) {
      Object.assign(page, next);
      window.dispatchEvent(new Event("online"));
    },
    dispose() {
      registered.forEach((close) => close());
      detach();
    },
  };
}

type Page = ReturnType<typeof openPage>;
type OutageStep = {
  status?: string;
  ms?: number;
  read?: Read;
  online?: boolean;
  visible?: boolean;
};

async function withPages(pages: Page[], run: () => Promise<void>) {
  try {
    await run();
  } finally {
    pages.forEach((page) => page.dispose());
    vi.clearAllTimers();
  }
}

const pause = fc.constantFrom(0, 100, 250, 1_000, 3_000, 9_900, 31_000);

describe("realtime recovery invariants", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // Fix: 7dbb853a (#440)
  it("a channel the page removed itself never changes the connection state, whatever it reports later", async () => {
    const key = fc.constantFrom("run", "history");
    const step = fc.oneof(
      { weight: 2, arbitrary: fc.record({ type: fc.constantFrom("open", "close"), key }) },
      { weight: 3, arbitrary: fc.record({ type: fc.constant("status"), key, status: failure }) },
      {
        weight: 4,
        arbitrary: fc.record({
          type: fc.constant("status"),
          key,
          status: fc.constant("SUBSCRIBED"),
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({ type: fc.constant("late"), pick: fc.nat(20), status: failure }),
      },
      { weight: 5, arbitrary: fc.record({ type: fc.constant("wait"), ms: pause }) },
    ) as fc.Arbitrary<{ type: string; key: string; status: string; pick: number; ms: number }>;

    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 8, maxLength: 30 }), async (steps) => {
        // The same script on two pages; only one hears from the channels it removed.
        const noisy = openPage({ closeOnRemove: true });
        const quiet = openPage();
        const pages = [noisy, quiet];
        await withPages(pages, async () => {
          pages.forEach((page) => page.open("run"));
          for (const { type, key, status, pick, ms } of steps) {
            for (const page of pages) {
              if (type === "open") page.open(key);
              if (type === "close") page.close(key);
              if (type === "status") page.current(key)?.report(status);
            }
            const removed = noisy.channels.filter((channel) => channel.removed);
            if (type === "late" && removed.length) removed[pick % removed.length]!.report(status);
            if (type === "wait") await vi.advanceTimersByTimeAsync(ms);
            expect(noisy.recovery.getSnapshot()).toEqual(quiet.recovery.getSnapshot());
          }
          expect(noisy.states).toEqual(quiet.states);
          expect(noisy.channels.length).toBe(quiet.channels.length);
        });
      }),
      { numRuns: 150 },
    );
  });

  const outageStep = fc.oneof(
    { weight: 4, arbitrary: fc.record({ status: channelStatus }) },
    { weight: 3, arbitrary: fc.record({ ms: pause }) },
    { weight: 1, arbitrary: fc.record({ read: fc.constantFrom<Read>("ok", "fail", "hang") }) },
    { weight: 1, arbitrary: fc.record({ online: fc.boolean(), visible: fc.boolean() }) },
  ) as fc.Arbitrary<OutageStep>;

  /** Plays the steps, then leaves the page visible and online. */
  async function replay(page: Page, steps: OutageStep[]) {
    for (const step of steps) {
      if (step.status) page.current("run")?.report(step.status);
      if (step.ms !== undefined) await vi.advanceTimersByTimeAsync(step.ms);
      if (step.read) page.page.read = step.read;
      if (step.online !== undefined) page.set({ online: step.online, visible: step.visible });
    }
    if (!page.page.online || !page.page.visible) page.set({ online: true, visible: true });
  }

  // Fix: 7dbb853a (#440)
  it("while the page is visible and online, a channel that is not joined is replaced within 36 seconds", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(outageStep, { maxLength: 12 }),
        fc.constantFrom("silent", ...FAILURES),
        fc.boolean(),
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        async (steps, ending, joinedFirst, jitter) => {
          const page = openPage({ jitter });
          await withPages([page], async () => {
            page.open("run");
            await replay(page, steps);
            if (ending === "silent") {
              // A channel that has only just been opened and never answers.
              page.open("run");
            } else {
              if (joinedFirst) page.current("run")!.report("SUBSCRIBED");
              page.current("run")!.report(ending);
            }
            const opened = page.channels.length;
            await vi.advanceTimersByTimeAsync(LONGEST_REJOIN_MS);
            expect(page.channels.length).toBeGreaterThan(opened);
          });
        },
      ),
      { numRuns: 120 },
    );
  });

  // Fix: 7dbb853a (#440)
  it("after a channel failure on a visible, online page, saved data is re-read at least every 20 seconds until it is live", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(outageStep, { maxLength: 12 }),
        failure,
        fc.array(fc.constantFrom<Read>("ok", "fail", "hang"), { minLength: 4, maxLength: 6 }),
        async (steps, ending, reads) => {
          const page = openPage();
          await withPages([page], async () => {
            page.open("run");
            await replay(page, steps);
            page.current("run")!.report(ending);
            for (const read of reads) {
              page.page.read = read;
              const before = page.page.reads;
              await vi.advanceTimersByTimeAsync(LONGEST_REREAD_MS);
              expect(page.page.reads).toBeGreaterThan(before);
            }
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 7580ee7b (#1099)
  it("a page whose channels are live within 6 seconds of opening never shows an outage or a restored notice", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 900 }), fc.nat(1), failure), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.boolean(),
        async (drops, twoSources) => {
          const keys = twoSources ? ["run", "session"] : ["run"];
          const page = openPage();
          await withPages([page], async () => {
            keys.forEach((key) => page.open(key));
            for (const [ms, source, status] of drops) {
              await vi.advanceTimersByTimeAsync(ms);
              page.current(keys[source % keys.length]!)!.report(status);
            }
            keys.forEach((key) => page.current(key)!.report("SUBSCRIBED"));
            // The catch-up read is batched for 200 ms, so the page is live before 6 s.
            await vi.advanceTimersByTimeAsync(400);
            expect(page.recovery.getSnapshot().connection).toBe("live");
            await vi.advanceTimersByTimeAsync(60_000);
            expect(page.states.filter((state) => !["connecting", "live"].includes(state))).toEqual(
              [],
            );
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
