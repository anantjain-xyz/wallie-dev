import { z } from "zod";

import { BOT_TURN_LIMITS } from "./contracts";

/**
 * The reply stream: while a bot writes its answer, the worker broadcasts the
 * text written so far on the bot's private Realtime channel, so the owner can
 * watch it appear. It is best effort and never stored: the answer the thread
 * keeps is the `bot_messages` row the turn appends when the call ends, which
 * replaces whatever was streamed.
 *
 * Topic `bot:<bot id>`, private. Only the bot's owner may receive on it (the
 * `bot_owner_receives_reply_stream` policy on `realtime.messages`, by
 * `internal.can_access_bot`), and no browser may send on it.
 *
 * A `reply_delta` carries `text` at character `offset` of the stream of one
 * step of one attempt; deltas of a step are sent in order and join without
 * gaps, so a receiver whose next offset is not the length it holds has missed
 * one and should stop showing the stream. A `reply_reset` says the step's text
 * is not an answer after all (the model called a tool, or the call failed).
 * Offsets and lengths count UTF-16 code units, as JavaScript strings do.
 */
export const BOT_REPLY_STREAM_EVENTS = {
  delta: "reply_delta",
  reset: "reply_reset",
} as const;

export type BotReplyStreamEvent =
  (typeof BOT_REPLY_STREAM_EVENTS)[keyof typeof BOT_REPLY_STREAM_EVENTS];

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** The private Realtime topic of a bot's reply stream. */
export function botReplyStreamTopic(botId: string) {
  return `bot:${uuid.parse(botId).toLowerCase()}`;
}

const streamStep = z.object({
  turnId: uuid,
  attemptId: uuid,
  step: z.number().int().nonnegative().max(1_000),
});

export const botReplyDeltaSchema = streamStep
  .extend({
    offset: z.number().int().nonnegative().max(BOT_TURN_LIMITS.maxAnswerChars),
    text: z.string().min(1).max(BOT_TURN_LIMITS.maxAnswerChars),
  })
  .strict()
  .refine((delta) => delta.offset + delta.text.length <= BOT_TURN_LIMITS.maxAnswerChars, {
    message: "A reply stream never goes past the answer's limit.",
  });
export type BotReplyDelta = z.infer<typeof botReplyDeltaSchema>;

export const botReplyResetSchema = streamStep.strict();
export type BotReplyReset = z.infer<typeof botReplyResetSchema>;
