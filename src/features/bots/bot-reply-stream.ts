import type { BotReplyDelta, BotReplyReset } from "@/lib/bots/reply-stream";

/**
 * The reply a bot is writing, as this tab received it on the bot's reply
 * stream (docs/architecture/bots.md, "Reply stream"). Best effort and never
 * stored: the thread shows it only while its turn runs, and the stored answer
 * replaces it. One turn at a time; `current` is the step whose text is shown.
 */
export type BotReplyStreamState = {
  turnId: string;
  current: { attemptId: string; step: number; text: string } | null;
  /**
   * Steps of this turn (`attempt:step`) whose stream is over here: a delta was
   * missed, the server reset it, or a newer step or attempt began. Their later
   * events are ignored; the stored message answers for them.
   */
  closed: readonly string[];
};

/** Enough to outlast every step a turn can run; older keys are forgotten first. */
const MAX_CLOSED_STEPS = 64;

function stepKey({ attemptId, step }: { attemptId: string; step: number }) {
  return `${attemptId}:${step}`;
}

function close(closed: readonly string[], key: string) {
  return closed.includes(key) ? closed : [...closed, key].slice(-MAX_CLOSED_STEPS);
}

function forTurn(stream: BotReplyStreamState | null, turnId: string): BotReplyStreamState {
  return stream?.turnId === turnId ? stream : { turnId, current: null, closed: [] };
}

/**
 * Applies one `reply_delta` of the turn the thread is running. A delta whose
 * offset is the length held appends; a step's first delta (offset 0) starts
 * that step over and ends the one shown; any other gap ends the step's stream
 * here. Returns `stream` itself when nothing changes.
 */
export function botReplyStreamDelta(
  stream: BotReplyStreamState | null,
  delta: BotReplyDelta,
): BotReplyStreamState | null {
  const base = forTurn(stream, delta.turnId);
  const key = stepKey(delta);
  if (base.closed.includes(key)) return stream;
  const { current } = base;
  if (current && stepKey(current) === key) {
    if (delta.offset === current.text.length) {
      return { ...base, current: { ...current, text: current.text + delta.text } };
    }
    return { ...base, current: null, closed: close(base.closed, key) };
  }
  // A step this tab has not seen yet: the one shown is over, whatever came of it.
  const closed = current ? close(base.closed, stepKey(current)) : base.closed;
  if (delta.offset === 0) {
    return {
      ...base,
      current: { attemptId: delta.attemptId, step: delta.step, text: delta.text },
      closed,
    };
  }
  return { ...base, current: null, closed: close(closed, key) };
}

/** Applies a `reply_reset`: the step's text was not an answer, so it goes. */
export function botReplyStreamReset(
  stream: BotReplyStreamState | null,
  reset: BotReplyReset,
): BotReplyStreamState | null {
  if (stream?.turnId !== reset.turnId) return stream;
  const key = stepKey(reset);
  if (stream.closed.includes(key)) return stream;
  return {
    ...stream,
    current: stream.current && stepKey(stream.current) === key ? null : stream.current,
    closed: close(stream.closed, key),
  };
}
