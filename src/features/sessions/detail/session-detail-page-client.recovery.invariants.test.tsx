// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { minute, openPage, reviewableSession, serve } from "./session-detail-page.fixtures";

type Status = (status: string) => void;
const server = vi.hoisted(() => ({
  read: (): unknown => null,
  /** The page's own session subscription, replaced whenever the page joins again. */
  status: (() => undefined) as (status: string) => void,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (_: unknown, channel: { topic: string }, onStatus: Status) => {
    if (channel.topic.startsWith("session-detail:")) server.status = onStatus;
    return () => undefined;
  },
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({
    channel: (topic: string) => {
      const channel = { on: () => channel, topic };
      return channel;
    },
    removeChannel: () => undefined,
    rpc: (name: string) => ({
      abortSignal: async () => ({
        data: name === "get_session_detail_page" ? server.read() : [],
        error: null,
      }),
    }),
  }),
}));

setUpOverlayDom();
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const pass = (milliseconds: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
    await new Promise(setImmediate);
  });
/** Makes the browser go away and come back; realtime delivers nothing in between. */
const browser = {
  hidden: { back: "visibilitychange", target: () => document },
  offline: { back: "online", target: () => window },
};
const gone = { hidden: false, offline: false };

describe("session page realtime", () => {
  // Fix: 1c2f58ad (#421)
  it("shows every change that was made while its realtime connection was interrupted once the connection is back", async () => {
    await import("./recovery-snapshot");
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
      gone.hidden ? "hidden" : "visible",
    );
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => !gone.offline);
    const causes = ["CLOSED", "CHANNEL_ERROR", "TIMED_OUT", "hidden", "offline"] as const;
    const gap = fc.record({
      cause: fc.constantFrom(...causes),
      changes: fc.integer({ max: 2, min: 1 }),
      seconds: fc.integer({ max: 90, min: 1 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(gap, { maxLength: 4, minLength: 1 }), async (gaps) => {
        vi.useFakeTimers({
          now: Date.parse(minute(0)),
          toFake: ["Date", "clearTimeout", "setTimeout"],
        });
        let session = reviewableSession;
        server.read = () => ({
          activity: {},
          creatorDisplayName: null,
          session,
          workspaceSlug: "acme",
        });
        serve(() => new Response(null, { status: 500 }));
        const reads = globalThis.fetch;
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
          String(input).endsWith("/review-capabilities")
            ? Response.json({
                canApprove: true,
                hasFailedRun: false,
                stageId: session.currentStageId,
              })
            : reads(input, init),
        );
        await openPage(session);
        act(() => server.status("SUBSCRIBED"));
        await pass(1_000);
        let edits = 0;
        for (const { cause, changes, seconds } of gaps) {
          const away = cause === "hidden" || cause === "offline" ? cause : null;
          if (away) gone[away] = true;
          else act(() => server.status(cause));
          await pass(seconds * 1_000);
          for (let change = 0; change < changes; change += 1) {
            edits += 1;
            session = { ...session, title: `Edit ${edits}`, updatedAt: minute(edits) };
          }
          if (away) {
            gone[away] = false;
            act(() => void browser[away].target().dispatchEvent(new Event(browser[away].back)));
          } else act(() => server.status("SUBSCRIBED"));
          await pass(2_000);
          expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Edit ${edits}`);
        }
        vi.useRealTimers();
      }),
      { examples: causes.map((cause) => [[{ cause, changes: 1, seconds: 1 }]]), numRuns: 12 },
    );
  });
});
