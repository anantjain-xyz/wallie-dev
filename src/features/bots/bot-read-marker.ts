import { botReadApiPath } from "./bot-thread-contracts";

export type BotReadResult = { lastReadSequence: number; unread: number };

export type BotReadPostResult =
  | { ok: true; result: BotReadResult }
  | { ok: false; unavailable: boolean };

/** Debounce before a read is sent, so a burst of new messages costs one request. */
export const BOT_READ_DELAY_MS = 750;

export async function postBotRead(botId: string, sequence: number): Promise<BotReadPostResult> {
  try {
    const response = await fetch(botReadApiPath(botId), {
      body: JSON.stringify({ sequence }),
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    if (!response.ok) return { ok: false, unavailable: response.status === 404 };
    const body = (await response.json()) as Partial<BotReadResult>;
    if (
      !Number.isSafeInteger(body.lastReadSequence) ||
      !Number.isSafeInteger(body.unread) ||
      (body.unread ?? -1) < 0
    ) {
      return { ok: false, unavailable: false };
    }
    return {
      ok: true,
      result: { lastReadSequence: body.lastReadSequence!, unread: body.unread! },
    };
  } catch {
    return { ok: false, unavailable: false };
  }
}

export type BotReadMarker = {
  /** The owner has seen the thread through `sequence`; sends it unless already sent. */
  seen: (sequence: number) => void;
  dispose: () => void;
};

/**
 * Moves the owner's read marker forward as they see new messages: debounced,
 * one request at a time, never for a sequence already sent. A failed request
 * is not retried on its own; the next new message or return to the tab sends
 * the marker again. The server never moves it backwards, so order is harmless.
 */
export function createBotReadMarker({
  botId,
  delayMs = BOT_READ_DELAY_MS,
  onRead,
  post = postBotRead,
}: {
  botId: string;
  delayMs?: number;
  onRead: (result: BotReadResult) => void;
  post?: (botId: string, sequence: number) => Promise<BotReadPostResult>;
}): BotReadMarker {
  let sentThrough = 0;
  let wanted = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let stopped = false;

  function schedule() {
    if (timer || inFlight || stopped || wanted <= sentThrough) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, delayMs);
  }

  async function flush() {
    if (inFlight || stopped || wanted <= sentThrough) return;
    inFlight = true;
    const target = wanted;
    const outcome = await post(botId, target);
    inFlight = false;
    if (stopped) return;
    if (outcome.ok) {
      sentThrough = Math.max(sentThrough, target, outcome.result.lastReadSequence);
      onRead(outcome.result);
      schedule();
      return;
    }
    // A bot the viewer cannot reach any more: stop asking.
    if (outcome.unavailable) stopped = true;
    // Otherwise wait for the next `seen`.
    else wanted = sentThrough;
  }

  return {
    seen(sequence) {
      if (stopped || !Number.isSafeInteger(sequence) || sequence <= 0) return;
      // A failed send reset `wanted`, so seeing the same messages again retries it.
      if (sequence <= Math.max(sentThrough, wanted)) return;
      wanted = sequence;
      schedule();
    },
    dispose() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
