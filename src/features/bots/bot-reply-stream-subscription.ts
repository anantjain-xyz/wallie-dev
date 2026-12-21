import type { SupabaseClient } from "@supabase/supabase-js";

import {
  BOT_REPLY_STREAM_EVENTS,
  botReplyDeltaSchema,
  botReplyResetSchema,
  botReplyStreamTopic,
  type BotReplyDelta,
  type BotReplyReset,
} from "@/lib/bots/reply-stream";
import type { Database } from "@/lib/supabase/database.types";
import { subscribeDeferredAuthenticatedChannel } from "@/lib/supabase/deferred-browser";

/**
 * Listens to a bot's private reply stream (docs/architecture/bots.md, "Reply
 * stream") with the signed-in member's token, through the same helper as the
 * thread's own channel but on a channel of its own (a private broadcast topic
 * cannot share the thread's `postgres_changes` channel). Every payload is
 * validated; anything else is dropped. It is best effort: a channel that
 * fails or never joins is silent, and the thread works as without it, from
 * its stored messages. Returns the unsubscribe.
 */
export function subscribeBotReplyStream({
  botId,
  getClient,
  onDelta,
  onReset,
}: {
  botId: string;
  getClient: () => Promise<SupabaseClient<Database>>;
  onDelta: (delta: BotReplyDelta) => void;
  onReset: (reset: BotReplyReset) => void;
}): () => void {
  let topic: string;
  try {
    topic = botReplyStreamTopic(botId);
  } catch {
    return () => {};
  }
  let active = true;
  const unsubscribe = subscribeDeferredAuthenticatedChannel(
    getClient,
    (supabase) =>
      supabase
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: BOT_REPLY_STREAM_EVENTS.delta }, ({ payload }) => {
          const parsed = botReplyDeltaSchema.safeParse(payload);
          if (active && parsed.success) onDelta(parsed.data);
        })
        .on("broadcast", { event: BOT_REPLY_STREAM_EVENTS.reset }, ({ payload }) => {
          const parsed = botReplyResetSchema.safeParse(payload);
          if (active && parsed.success) onReset(parsed.data);
        }),
    // Joining, errors and timeouts change nothing: the stored answer still arrives.
    () => {},
    () => active,
  );
  return () => {
    active = false;
    unsubscribe();
  };
}
