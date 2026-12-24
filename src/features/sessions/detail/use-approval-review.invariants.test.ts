// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RECOVERY_WATCHDOG_MS } from "@/features/wallie/realtime-recovery";
import type { Database } from "@/lib/supabase/database.types";

import { useApprovalReview } from "./use-approval-review";

const mocked = vi.hoisted(() => ({
  client: null as unknown,
  config: null as { publishableKey: string; url: string } | null,
}));
vi.mock("@/lib/supabase/browser", () => ({ createSupabaseBrowserClient: () => mocked.client }));
vi.mock("@/lib/supabase/deferred-browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/deferred-browser")>()),
  loadSupabaseBrowserClient: async () => mocked.client as SupabaseClient<Database>,
}));
vi.mock("@/lib/supabase/public-config-provider", () => ({
  useSupabasePublicConfig: () => mocked.config,
}));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  mocked.config = null;
});

type Target = { artifact: string; verification: string | undefined };
const target = fc.record({
  artifact: fc.constantFrom("artifact-1", "artifact-2"),
  verification: fc.constantFrom(undefined, "blocked", "ready"),
});
const step = fc.oneof(
  { weight: 3, arbitrary: target.map((next) => ({ kind: "show" as const, next })) },
  { weight: 3, arbitrary: fc.constant({ kind: "recheck" as const }) },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("answer" as const),
      fails: fc.oneof(
        { weight: 4, arbitrary: fc.constant(false) },
        { weight: 1, arbitrary: fc.constant(true) },
      ),
      /** Which unanswered request, counted back from the newest. */
      pick: fc.oneof({ weight: 2, arbitrary: fc.constant(0) }, { arbitrary: fc.nat(3), weight: 1 }),
    }),
  },
);

type Step = typeof step extends fc.Arbitrary<infer Value> ? Value : never;

/** Each request is answered with its own index as the review revision, so a value names its request. */
async function drive(
  first: Target,
  steps: readonly Step[],
  check: (seen: {
    /** How many times the reviewed target had changed when each request was sent. */
    changesAt: readonly number[];
    changes: number;
    kind: "show" | "recheck" | "answer";
    before: number | null;
    shown: number | null;
    /** Set when this step answered the newest request. */
    newest?: { index: number; fails: boolean };
    targetChanged: boolean;
  }) => void,
) {
  const changesAt: number[] = [];
  const open = new Map<number, (response: Response) => void>();
  let changes = 0;
  vi.stubGlobal("fetch", () => {
    const index = changesAt.push(changes) - 1;
    return new Promise<Response>((resolve) => open.set(index, resolve));
  });
  let current = first;
  const hook = renderHook(
    (props: Target) => useApprovalReview("session", props.artifact, props.verification),
    { initialProps: first },
  );
  const shown = () => hook.result.current.value?.reviewRevision ?? null;
  for (const next of steps) {
    const before = shown();
    let newest: { index: number; fails: boolean } | undefined;
    let targetChanged = false;
    if (next.kind === "show") {
      targetChanged =
        next.next.artifact !== current.artifact || next.next.verification !== current.verification;
      if (targetChanged) changes += 1;
      current = next.next;
      hook.rerender(current);
    } else if (next.kind === "recheck") {
      await act(async () => void window.dispatchEvent(new Event("focus")));
    } else {
      const index = [...open.keys()].sort((a, b) => b - a)[next.pick % Math.max(1, open.size)];
      if (index === undefined) continue;
      const answer = open.get(index)!;
      open.delete(index);
      if (index === changesAt.length - 1) newest = { index, fails: next.fails };
      await act(async () =>
        answer(
          next.fails
            ? new Response("{}", { status: 503 })
            : Response.json({ blockingCount: 0, reviewRevision: index }),
        ),
      );
    }
    check({ before, changes, changesAt, kind: next.kind, newest, shown: shown(), targetChanged });
  }
}

const property = (run: (first: Target, sequence: Step[]) => Promise<void>) =>
  fc.asyncProperty(target, fc.array(step, { minLength: 8, maxLength: 30 }), run).afterEach(cleanup);

describe("useApprovalReview", () => {
  // Fix: bd0903ad (#822)
  it("only shows an approval review requested after the last change of artifact or PR verification, and shows the newest one once answered, whatever order answers arrive in", async () => {
    await fc.assert(
      property((first, sequence) =>
        drive(first, sequence, ({ changes, changesAt, newest, shown }) => {
          if (shown !== null) expect(changesAt[shown]).toBe(changes);
          if (newest) expect(shown).toBe(newest.fails ? null : newest.index);
        }),
      ),
      { numRuns: 60 },
    );
  });

  // Fix: f09668a7 (#1103)
  it("keeps the loaded approval review through every recheck of the same artifact and verification until the newest answer arrives, and drops it when either changes", async () => {
    await fc.assert(
      property((first, sequence) =>
        drive(first, sequence, ({ before, newest, shown, targetChanged }) => {
          if (targetChanged) expect(shown).toBeNull();
          else if (!newest) expect(shown).toBe(before);
        }),
      ),
      { numRuns: 60 },
    );
  });
});

type SessionLookup = "ok" | "signed-out" | "error";
const terminal = fc.constantFrom("CHANNEL_ERROR", "TIMED_OUT", "CLOSED");
/** A failed join is retried after the watchdog, a closed one after a shorter backoff. */
const RETRY_WINDOW_MS = RECOVERY_WATCHDOG_MS + 1_000;

function realtimeWorld(lookups: readonly SessionLookup[]) {
  const joins: Array<{ onStatus: (status: string) => void; token: string | null }> = [];
  const world = { joins, lookups: 0, requests: 0 };
  let token: string | null = null;
  mocked.client = {
    auth: {
      getSession: async () => {
        const lookup = lookups[world.lookups++] ?? "ok";
        return {
          data: { session: lookup === "ok" ? { access_token: "reviewer" } : null },
          error: lookup === "error" ? new Error("offline") : null,
        };
      },
    },
    channel: () => {
      const channel = {
        on: () => channel,
        subscribe: (onStatus: (status: string) => void) => {
          joins.push({ onStatus, token });
          return channel;
        },
      };
      return channel;
    },
    realtime: {
      setAuth: async (value: string) => {
        await Promise.resolve();
        token = value;
      },
    },
    removeChannel: () => undefined,
  };
  mocked.config = { publishableKey: "public", url: "https://example.supabase.co" };
  vi.stubGlobal("fetch", async () => {
    world.requests += 1;
    return Response.json({ blockingCount: 0, reviewRevision: 1 });
  });
  return world;
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useApprovalReview realtime channel", () => {
  // Fix: 2d9c33d4 (#590)
  it("joins the approval-review channel only with the signed-in reviewer's token set, and does join after any run of failed session lookups", async () => {
    await fc.assert(
      fc
        .asyncProperty(
          fc.array(fc.constantFrom<SessionLookup>("signed-out", "error"), { maxLength: 3 }),
          async (lookups) => {
            const world = realtimeWorld(lookups);
            renderHook(() => useApprovalReview("session", "artifact"));
            await pass(0);
            for (let failed = 0; failed < lookups.length; failed += 1) await pass(RETRY_WINDOW_MS);
            expect(world.joins.map(({ token }) => token)).toEqual(["reviewer"]);
          },
        )
        .afterEach(cleanup),
      { numRuns: 25 },
    );
  });

  // Fix: 2d9c33d4 (#590)
  it("rejoins the approval-review channel and reads the review again after every channel error, timeout or close, however many follow each other", async () => {
    await fc.assert(
      fc
        .asyncProperty(
          fc.array(fc.record({ joinedFirst: fc.boolean(), status: terminal }), {
            minLength: 1,
            maxLength: 4,
          }),
          async (outages) => {
            const world = realtimeWorld([]);
            renderHook(() => useApprovalReview("session", "artifact"));
            await pass(0);
            for (const { joinedFirst, status } of outages) {
              const { onStatus } = world.joins.at(-1)!;
              const joins = world.joins.length;
              if (joinedFirst) act(() => onStatus("SUBSCRIBED"));
              await pass(1_000);
              act(() => onStatus(status));
              await pass(RETRY_WINDOW_MS);
              expect(world.joins.length).toBeGreaterThan(joins);
              const requests = world.requests;
              act(() => world.joins.at(-1)!.onStatus("SUBSCRIBED"));
              await pass(1_000);
              expect(world.requests).toBeGreaterThan(requests);
            }
          },
        )
        .afterEach(cleanup),
      { numRuns: 25 },
    );
  });
});
