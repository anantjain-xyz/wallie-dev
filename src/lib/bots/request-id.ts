import { createHash } from "node:crypto";

/**
 * The request id of the message a turn appends at `step`. Steps number every
 * message one turn appends (tool steps, the answer, a failure notice) across
 * all of the turn's attempts, so the id depends only on the turn and the step:
 * an append retried by the same attempt returns the stored row, and a later
 * attempt continues after the highest step already stored instead of reusing
 * an id with different input (which append_bot_turn_message refuses as P0005).
 *
 * A name-based UUID (version 8, RFC 9562) from SHA-256.
 */
export function botTurnRequestId(turnId: string, step: number): string {
  if (!Number.isSafeInteger(step) || step < 0)
    throw new RangeError("A step is a non-negative integer.");
  const hex = createHash("sha256")
    .update(`wallie.bot-turn-message.v1:${turnId.toLowerCase()}:${step}`)
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "8" + hex.slice(13, 16),
    variant + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}
