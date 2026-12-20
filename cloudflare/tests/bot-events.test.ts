import { describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createBotSessionEventDrainer, drainBotSessionEvents } from "@/lib/bots/events";
import type { Database } from "@/lib/supabase/database.types";

// The dispatcher drains session-event notices with the same lib code as the
// Node worker; this proves it loads and runs inside workerd.
describe("bot session events in workerd", () => {
  it("drains the outbox through the service-role RPC", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const calls: unknown[] = [];
    const admin = {
      rpc(name: string, args: unknown) {
        calls.push([name, args]);
        return {
          abortSignal: () =>
            Promise.resolve({
              data: { events: 2, notices: 1, failed: 0, has_more: false },
              error: null,
            }),
        };
      },
    } as unknown as SupabaseClient<Database>;
    const tracked: Array<Promise<void>> = [];
    const drainer = createBotSessionEventDrainer({
      drain: () => drainBotSessionEvents(admin, "workerd"),
      track: (run) => void tracked.push(run()),
    });
    expect(drainer.run()).toBe(true);
    await Promise.all(tracked);
    expect(calls).toEqual([["drain_bot_session_events", { p_limit: 50 }]]);
    expect(drainer.hasMore()).toBe(false);
  });
});
