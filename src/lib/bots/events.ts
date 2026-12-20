import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/supabase/database.types";

import type { BotWorkerRuntime } from "./worker";

type Admin = SupabaseClient<Database>;

/** Events one `drain_bot_session_events` call takes, and calls per drain. */
export const BOT_SESSION_EVENT_DRAIN = {
  batchSize: 50,
  maxBatches: 4,
  rpcTimeoutMs: 15_000,
} as const;

const drainResultSchema = z.object({
  events: z.number().int().nonnegative(),
  notices: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  has_more: z.boolean(),
  busy: z.boolean().optional(),
});

export type BotSessionEventDrainResult = {
  events: number;
  notices: number;
  failed: number;
  /** True when events may remain: the last batch was full or deferred on a lock. */
  hasMore: boolean;
};

/**
 * Appends session-event notices to bot logs (docs/architecture/bots.md). Each
 * call of `drain_bot_session_events` takes a bounded batch of the outbox,
 * computes recipients at drain time, appends notices and deletes the batch in
 * one transaction; this calls it until the outbox is empty, another drain
 * holds the drain lock, or `maxBatches` ran. No model call here; a notice may
 * queue a brief turn in the same transaction when its owner has briefs on.
 */
export async function drainBotSessionEvents(
  admin: Admin,
  runtime: BotWorkerRuntime,
  options: Partial<Record<keyof typeof BOT_SESSION_EVENT_DRAIN, number>> = {},
): Promise<BotSessionEventDrainResult> {
  const { batchSize, maxBatches, rpcTimeoutMs } = { ...BOT_SESSION_EVENT_DRAIN, ...options };
  const total: BotSessionEventDrainResult = { events: 0, notices: 0, failed: 0, hasMore: false };
  for (let batch = 0; batch < maxBatches; batch++) {
    const { data, error } = await admin
      .rpc("drain_bot_session_events", { p_limit: batchSize })
      .abortSignal(AbortSignal.timeout(rpcTimeoutMs));
    if (error) throw new Error("Could not drain bot session events.");
    const result = drainResultSchema.safeParse(data);
    if (!result.success) throw new Error("The bot session event drain result was invalid.");
    total.events += result.data.events;
    total.notices += result.data.notices;
    total.failed += result.data.failed;
    total.hasMore = result.data.has_more;
    if (result.data.busy || !result.data.has_more) break;
  }
  if (total.events > 0) {
    // Counts only: never session titles or notice text.
    console.info("[bot-events]", { event: "drained", runtime, ...total });
  }
  return total;
}

/**
 * Single-flight wrapper for a runtime's timer or dispatcher: `run()` starts a
 * drain unless one is still running, and hands it to `track` so the runtime
 * can wait for it on shutdown (Node) or keep the isolate alive (workerd).
 */
export function createBotSessionEventDrainer({
  drain,
  track,
  isStopping = () => false,
  onNotices = () => {},
}: {
  drain: () => Promise<BotSessionEventDrainResult>;
  track: (run: () => Promise<void>) => void;
  isStopping?: () => boolean;
  /**
   * Called after a drain that appended notices: a notice may have queued a
   * brief turn (docs/architecture/bots.md, "Briefs"), so the runtime probes
   * for bot turns now instead of at its next tick.
   */
  onNotices?: () => void;
}) {
  let running = false;
  let lastHasMore = false;
  return {
    run() {
      if (running || isStopping()) return false;
      running = true;
      track(async () => {
        try {
          const result = await drain();
          lastHasMore = result.hasMore;
          if (result.notices > 0) onNotices();
        } finally {
          running = false;
        }
      });
      return true;
    },
    /** Whether a drain is running now. */
    running: () => running,
    /** Whether the last finished drain left events behind. */
    hasMore: () => lastHasMore,
  };
}
