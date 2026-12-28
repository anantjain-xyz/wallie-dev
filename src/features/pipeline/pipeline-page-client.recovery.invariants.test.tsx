// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  applyChange,
  changeOf,
  Database,
  databaseCards,
  type Payload,
  shownCards,
  stagesOf,
} from "@/features/pipeline/pipeline-board.fixtures";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";

const mocked = vi.hoisted(() => ({
  router: { refresh: vi.fn(), replace: vi.fn() },
  createSupabaseBrowserClient: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => mocked.router,
  useSearchParams: () => null,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: mocked.createSupabaseBrowserClient,
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    _client: unknown,
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => undefined;
  },
}));

const STAGES = stagesOf(3);
const byId = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id);

describe("pipeline board recovery", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Fix: d5ba6e1f (#559)
  it("shows the stored sessions once the first join and all traffic settle, whichever changes came before the join", async () => {
    const change = fc.record({
      change: changeOf(["insert", "move", "edit", "archive"]),
      waitMs: fc.constantFrom(0, 50, 250, 900),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(change, { maxLength: 4 }),
        fc.array(change, { maxLength: 4 }),
        fc.constantFrom(0, 100, 700),
        async (count, beforeJoin, afterJoin, latencyMs) => {
          const database = new Database(
            STAGES,
            25,
            STAGES.map((_, stage) => Math.ceil((count - stage) / STAGES.length)),
          );
          const channel = {
            sessions: undefined as ((payload: Payload) => void) | undefined,
            join: undefined as ((status: string) => void) | undefined,
            on(_event: string, filter: { table: string }, handler: (payload: Payload) => void) {
              if (filter.table === "sessions") channel.sessions = handler;
              return channel;
            },
            subscribe(onStatus: (status: string) => void) {
              channel.join = onStatus;
              return channel;
            },
          };
          mocked.createSupabaseBrowserClient.mockReturnValue({ channel: () => channel });
          vi.stubGlobal("fetch", async () => {
            const body = JSON.stringify(database.snapshot());
            await new Promise((resolve) => setTimeout(resolve, latencyMs));
            return new Response(body, { status: 200 });
          });
          const wait = (ms: number) =>
            act(async () => {
              await vi.advanceTimersByTimeAsync(ms);
            });
          const view = render(<PipelinePageClient initialData={database.snapshot()} />, {
            wrapper: OverlayProvider,
          });
          try {
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            for (const { change, waitMs } of beforeJoin) {
              applyChange(database, change); // Nobody hears it: the channel has not joined.
              await wait(waitMs);
            }
            await act(async () => channel.join!("SUBSCRIBED"));
            for (const { change, waitMs } of afterJoin) {
              const payload = applyChange(database, change);
              if (payload) await act(async () => channel.sessions!(payload));
              await wait(waitMs);
            }
            await wait(5_000);
            expect(shownCards().sort(byId)).toEqual(databaseCards(database).sort(byId));
          } finally {
            view.unmount();
            vi.clearAllTimers();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
