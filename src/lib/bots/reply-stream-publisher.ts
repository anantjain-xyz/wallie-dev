import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import {
  BOT_REPLY_STREAM_EVENTS,
  botReplyDeltaSchema,
  botReplyResetSchema,
  botReplyStreamTopic,
  type BotReplyDelta,
  type BotReplyReset,
  type BotReplyStreamEvent,
} from "./reply-stream";

/**
 * Sends one reply-stream event. Rejects (or resolves late) when it could not
 * be sent in time; the publisher treats both as a lost event.
 */
export type BotReplyStreamTransport = (
  topic: string,
  event: BotReplyStreamEvent,
  payload: BotReplyDelta | BotReplyReset,
  timeoutMs: number,
) => Promise<void>;

/**
 * Realtime's HTTP broadcast through the worker's own service-role client: one
 * POST per event to the private topic. Broadcasts sent this way are not
 * stored. The channel is never joined, so no socket is opened. The client
 * keeps every channel it hands out for the life of the process, so the channel
 * is removed again after each send: a worker would otherwise hold one per bot
 * it ever answered for. Removing a channel that was never joined is immediate.
 */
export function realtimeBotReplyTransport(
  admin: SupabaseClient<Database>,
): BotReplyStreamTransport {
  return async (topic, event, payload, timeoutMs) => {
    const channel = admin.channel(topic, { config: { private: true } });
    try {
      const sent = await channel.httpSend(event, payload, { timeout: timeoutMs });
      if (!sent.success) throw new Error("The reply stream broadcast was refused.");
    } finally {
      void admin.removeChannel(channel).catch(() => undefined);
    }
  };
}

type Job = { kind: "delta"; payload: BotReplyDelta } | { kind: "reset"; payload: BotReplyReset };

type StepState = {
  step: number;
  /** Everything the model wrote in this step so far, unredacted. */
  raw: string;
  /** The redacted prefix already handed to the queue. Only ever grows. */
  published: string;
  /** No more deltas for this step: it ended, or an event of it was lost. */
  stopped: boolean;
  /** An event of this step was lost: later ones would arrive out of order. */
  broken: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

export type BotReplyStepStream = {
  /** A content delta of the model call. Never throws, never blocks. */
  onContent: (delta: string) => void;
  /** The call answered with this text: publish what is left, up to the cap. */
  finish: () => void;
  /** The call's text is not an answer (tool calls, or the call failed). */
  reset: () => void;
};

/**
 * Publishes one attempt's reply stream. Safe by construction:
 *
 * - The API key never appears, whole or in part: each publish redacts the
 *   whole text written so far and holds back its last `apiKey.length - 1`
 *   characters, so a key split across deltas is complete (and redacted)
 *   before any of it is published. The published text is a prefix of the
 *   redacted answer and only grows.
 * - Nothing past `maxAnswerChars` is published.
 * - At most one publish per `intervalMs`, carrying everything since the last.
 * - Best effort: events go out one at a time, in order, each bounded by
 *   `sendTimeoutMs`. A failed or slow event never fails or delays the turn;
 *   it stops its step's stream, since a later event could overtake it.
 * - Once `lost` aborts (lease lost, Stop, access revoked), nothing more is sent.
 */
export function createBotReplyPublisher({
  transport,
  botId,
  turnId,
  attemptId,
  apiKey,
  maxAnswerChars,
  intervalMs,
  sendTimeoutMs,
  lost,
  onDropped,
}: {
  transport: BotReplyStreamTransport;
  botId: string;
  turnId: string;
  attemptId: string;
  apiKey: string;
  maxAnswerChars: number;
  intervalMs: number;
  sendTimeoutMs: number;
  lost: AbortSignal;
  /** Told once per step whose stream stopped because an event was lost. */
  onDropped?: (step: number) => void;
}) {
  const topic = botReplyStreamTopic(botId);
  const holdback = Math.max(0, apiKey.length - 1);
  const queue: Job[] = [];
  let sending: Promise<void> | null = null;
  let current: StepState | null = null;
  let lastPublishAt = -Infinity;

  const closed = () => lost.aborted;

  const close = () => {
    if (current?.timer) clearTimeout(current.timer);
    if (current) current.timer = null;
    queue.length = 0;
  };
  lost.addEventListener("abort", close, { once: true });

  const markBroken = (step: number) => {
    if (current?.step === step && !current.broken) {
      current.broken = true;
      current.stopped = true;
      if (current.timer) clearTimeout(current.timer);
      current.timer = null;
    }
    // Queued deltas of the step would follow a gap.
    for (let index = queue.length - 1; index >= 0; index--) {
      const job = queue[index]!;
      if (job.kind === "delta" && job.payload.step === step) queue.splice(index, 1);
    }
    onDropped?.(step);
  };

  const sendOne = async (job: Job) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), sendTimeoutMs);
    });
    try {
      const event =
        job.kind === "delta" ? BOT_REPLY_STREAM_EVENTS.delta : BOT_REPLY_STREAM_EVENTS.reset;
      await Promise.race([transport(topic, event, job.payload, sendTimeoutMs), timedOut]);
    } catch {
      if (job.kind === "delta") markBroken(job.payload.step);
    } finally {
      clearTimeout(timer);
    }
  };

  const drain = () => {
    if (sending) return;
    sending = (async () => {
      for (;;) {
        if (closed()) {
          queue.length = 0;
          break;
        }
        const job = queue.shift();
        if (!job) break;
        await sendOne(job);
      }
      sending = null;
    })();
  };

  const enqueue = (job: Job) => {
    if (closed()) return;
    const last = queue.at(-1);
    if (
      job.kind === "delta" &&
      last?.kind === "delta" &&
      last.payload.step === job.payload.step &&
      last.payload.offset + last.payload.text.length === job.payload.offset
    ) {
      // Not sent yet: one event carries both.
      last.payload = { ...last.payload, text: last.payload.text + job.payload.text };
    } else {
      queue.push(job);
    }
    drain();
  };

  const publish = (state: StepState, final: boolean) => {
    if (closed() || state.stopped) return;
    const redacted = state.raw.replaceAll(apiKey, "[REDACTED]");
    let end = Math.min(final ? redacted.length : redacted.length - holdback, maxAnswerChars);
    // Never end on the first half of a surrogate pair.
    const last = redacted.charCodeAt(end - 1);
    if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
    if (end <= state.published.length) return;
    if (!redacted.startsWith(state.published)) {
      // Cannot happen with the holdback; never publish a text that is not a prefix.
      state.stopped = true;
      return;
    }
    const payload = botReplyDeltaSchema.safeParse({
      turnId,
      attemptId,
      step: state.step,
      offset: state.published.length,
      text: redacted.slice(state.published.length, end),
    });
    if (!payload.success) {
      state.stopped = true;
      return;
    }
    state.published = redacted.slice(0, end);
    lastPublishAt = Date.now();
    enqueue({ kind: "delta", payload: payload.data });
  };

  const step = (stepIndex: number): BotReplyStepStream => {
    if (current?.timer) clearTimeout(current.timer);
    const state: StepState = {
      step: stepIndex,
      raw: "",
      published: "",
      stopped: false,
      broken: false,
      timer: null,
    };
    current = state;
    const flush = () => {
      state.timer = null;
      publish(state, false);
    };
    return {
      onContent(delta) {
        if (closed() || state.stopped || current !== state) return;
        state.raw += delta;
        if (state.timer) return;
        const wait = Math.max(0, lastPublishAt + intervalMs - Date.now());
        state.timer = setTimeout(flush, wait);
      },
      finish() {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
        publish(state, true);
        state.stopped = true;
      },
      reset() {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
        state.stopped = true;
        if (closed() || state.published.length === 0) return;
        for (let index = queue.length - 1; index >= 0; index--) {
          const job = queue[index]!;
          if (job.kind === "delta" && job.payload.step === state.step) queue.splice(index, 1);
        }
        enqueue({
          kind: "reset",
          payload: botReplyResetSchema.parse({ turnId, attemptId, step: state.step }),
        });
      },
    };
  };

  return {
    step,
    /** Resolves once every queued event was sent or given up. For tests. */
    async idle() {
      while (sending) await sending;
    },
  };
}
