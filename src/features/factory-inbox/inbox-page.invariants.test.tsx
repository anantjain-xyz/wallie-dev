// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecoverySource } from "@/features/wallie/realtime-recovery";
import type { FactoryInbox, FactoryInboxKind } from "@/lib/factories/inbox-schema";

import { FactoryInboxPage } from "./inbox-page";

const recovery = vi.hoisted(() => ({
  invalidate: vi.fn(),
  register: vi.fn<(source: RecoverySource) => () => void>(() => () => {}),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/features/wallie/realtime-recovery-context", () => ({
  useRealtimeRecovery: () => ({ recovery }),
}));

const FACTORY = "22222222-2222-4222-8222-222222222222";
const START = Date.parse("2026-11-19T08:00:00.000Z");
const TITLE = "Protected payment integration";
const ROWS: FactoryInbox = {
  counts: { clarification: 0, review: 1 },
  items: [
    {
      artifactId: "44444444-4444-4444-8444-444444444444",
      artifactVersion: 3,
      clarificationId: null,
      factoryId: FACTORY,
      factoryName: "Payments",
      hasBlockingFeedback: false,
      kind: "review",
      occurredAt: new Date(START).toISOString(),
      reviewRevision: 7,
      sessionId: "66666666-6666-4666-8666-666666666666",
      sessionNumber: 22,
      sourceLabel: "Release agent",
      stageId: "33333333-3333-4333-8333-333333333333",
      stageName: "Verify",
      stageSlug: "verify",
      title: TITLE,
    },
  ],
  nextCursor: null,
};

let online = true;
let now = START;

function mount(
  inbox: FactoryInbox | null,
  scope: { cursor?: string; factoryId?: string; kind?: FactoryInboxKind } = {},
) {
  recovery.register.mockClear();
  render(
    <FactoryInboxPage
      cursor={scope.cursor ?? null}
      factoryId={scope.factoryId ?? null}
      factoryScopeKey="scope"
      initialInbox={inbox}
      initialNow={new Date(now).toISOString()}
      kind={scope.kind}
      memberId="88888888-8888-4888-8888-888888888888"
      workspaceId="11111111-1111-4111-8111-111111111111"
      workspaceSlug="acme"
    />,
  );
  return recovery.register.mock.calls[0]![0];
}

function fire(name: "focus" | "offline" | "visibilitychange") {
  act(() => {
    (name === "visibilitychange" ? document : window).dispatchEvent(new Event(name));
  });
}

const MESSAGES = {
  checking: /^Checking/,
  error: /^Couldn’t load/,
  factory: /^This factory’s Inbox isn’t available/,
  offline: /^You’re offline/,
  unavailable: /^Can’t show/,
};
type Shown = keyof typeof MESSAGES | "rows";

/** Every state the page is showing, by its rows or its message. */
function shown(): Shown[] {
  const text = screen.queryAllByRole("status").map((status) => status.textContent ?? "");
  return [
    ...(document.body.textContent?.includes(TITLE) ? (["rows"] as const) : []),
    ...(Object.keys(MESSAGES) as (keyof typeof MESSAGES)[]).filter((name) =>
      text.some((message) => MESSAGES[name].test(message)),
    ),
  ];
}

beforeEach(() => {
  online = true;
  now = START;
  vi.spyOn(window.navigator, "onLine", "get").mockImplementation(() => online);
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const outcome = fc.oneof(
  fc.record({ status: fc.constantFrom(401, 403, 404), code: fc.constant("other") }),
  fc.record({ status: fc.constant(404), code: fc.constant("factory_unavailable") }),
  fc.record({ status: fc.constantFrom(400, 409, 429, 500, 502, 503), code: fc.constant("other") }),
  fc.constantFrom("network" as const, "malformed" as const, "rows" as const),
);
const step = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      during: fc.constantFrom("nothing", "nothing", "offline", "silent offline", "timeout"),
      outcome,
      type: fc.constant("read" as const),
    }),
  },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("offline" as const) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("online" as const) }) },
  {
    weight: 1,
    arbitrary: fc.record({ elapsed: fc.nat(60_000), type: fc.constant("focus" as const) }),
  },
);

describe("inbox page invariants", () => {
  // Fix: 26a1339d (#747)
  it("names the latest cause whenever a read, a signal or going offline hides the rows: checking, offline, access refused only on 401, 403 or 404, otherwise a failed read", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.boolean(),
        fc.array(step, { minLength: 1, maxLength: 6 }),
        async (startWithRows, scoped, steps) => {
          online = true;
          now = START;
          let verifiedAt = now;
          let expected: Shown = startWithRows ? "rows" : "unavailable";
          const source = mount(startWithRows ? ROWS : null, scoped ? { factoryId: FACTORY } : {});
          try {
            for (const next of steps) {
              if (next.type === "offline") {
                online = false;
                fire("offline");
                expected = "offline";
              } else if (next.type === "online") online = true;
              else if (next.type === "focus") {
                now += next.elapsed;
                fire("focus");
                if (!online) expected = "offline";
                else if (now - verifiedAt >= 30_000) expected = "checking";
              } else {
                // Recovery only reads while the browser is online.
                online = true;
                const response = Promise.withResolvers<Response>();
                vi.spyOn(globalThis, "fetch").mockReturnValueOnce(response.promise);
                const timeout = new AbortController();
                let read!: Promise<unknown>;
                await act(async () => {
                  read = source.refresh(timeout.signal).catch(() => null);
                });
                if (expected !== "rows") expected = "checking";
                expect(shown()).toEqual([expected]);

                if (next.during === "offline") {
                  online = false;
                  fire("offline");
                } else if (next.during === "silent offline") online = false;
                else if (next.during === "timeout") act(() => timeout.abort());
                const result = next.outcome;
                if (next.during === "timeout") response.reject(new Error("aborted"));
                else if (result === "network") response.reject(new TypeError("Failed to fetch"));
                else if (result === "malformed") response.resolve(Response.json({ items: 1 }));
                else if (result === "rows") response.resolve(Response.json(ROWS));
                else response.resolve(Response.json({ code: result.code }, result));
                await act(() => read);

                if (next.during === "offline") expected = "offline";
                else if (next.during === "timeout") expected = "checking";
                else if (result === "rows") {
                  expected = "rows";
                  verifiedAt = now;
                } else if (!online) expected = "offline";
                else if (typeof result === "string") expected = "error";
                else if (scoped && result.code === "factory_unavailable") expected = "factory";
                else expected = [401, 403, 404].includes(result.status) ? "unavailable" : "error";
              }
              expect(shown()).toEqual([expected]);
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 26a1339d (#747)
  it("shows no row or count from mount, from the offline event, or from the first focus or tab switch while the browser is offline", () => {
    const signal = fc.constantFrom("focus" as const, "visibilitychange" as const);
    fc.assert(
      fc.property(
        fc.constantFrom("before mount", "with an event", "without an event"),
        fc.nat(45_000),
        fc.array(signal, { minLength: 1, maxLength: 3 }),
        (drop, elapsed, signals) => {
          online = drop !== "before mount";
          now = START;
          mount(ROWS);
          const hidden = () => {
            expect(shown()).toEqual(["offline"]);
            expect(screen.queryAllByRole("listitem")).toEqual([]);
            expect(screen.queryByRole("navigation", { name: "Inbox item type" })).toBeNull();
          };
          try {
            if (drop === "before mount") hidden();
            else expect(shown()).toEqual(["rows"]);
            now += elapsed;
            online = false;
            if (drop === "with an event") {
              fire("offline");
              hidden();
            }
            for (const name of signals) {
              fire(name);
              hidden();
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: b2eb64d7 (#826)
  it("claims an empty Inbox means nothing is waiting only without a factory, type or page, and links every empty factory view or later page to all factories, for a member with an active factory", () => {
    const title = (scope: Parameters<typeof mount>[1]) => {
      mount({ ...ROWS, items: [] }, scope);
      const panel = screen.getByRole("region", { name: "Pending items" });
      const text = panel.querySelector("p")!.textContent!;
      const wider = within(panel)
        .queryAllByRole("link", { name: "View Inbox across factories" })
        .map((link) => new URL(link.getAttribute("href")!, "https://wallie.test"));
      cleanup();
      return { text, wider };
    };
    const everything = title({}).text;
    for (const factoryId of [undefined, FACTORY])
      for (const kind of [undefined, "review", "clarification"] as const)
        for (const cursor of [undefined, "older"]) {
          if (!factoryId && !kind && !cursor) continue;
          const { text, wider } = title({ cursor, factoryId, kind });
          expect(text).not.toBe(everything);
          if (cursor) expect(text).toMatch(/end of the inbox/);
          else if (factoryId) expect(text).toMatch(/in this factory$/);
          if (!cursor && !factoryId) continue;
          expect(wider.map((url) => url.pathname)).toEqual(["/w/acme/inbox"]);
          expect(wider[0]!.searchParams.get("factory")).toBe("all");
          expect(wider[0]!.searchParams.get("kind")).toBe(kind ?? null);
          expect(wider[0]!.searchParams.has("cursor")).toBe(false);
        }
  });
});
