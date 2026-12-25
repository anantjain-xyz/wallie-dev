import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { BotThreadMessage, BotTurnView } from "./bot-thread-contracts";
import {
  botReplyStreamTurnId,
  botRetryableTurnId,
  botStoppableTurnId,
  initialBotThreadState,
} from "./bot-thread-state";

const SECOND = "2026-12-19T10:00:0";

/** An instant as Postgres prints it: microseconds, without trailing zeros. */
function instant(microseconds: number) {
  const fraction = String(microseconds % 1_000_000)
    .padStart(6, "0")
    .replace(/0+$/, "");
  const second = Math.floor(microseconds / 1_000_000);
  return `${SECOND}${second}${fraction && `.${fraction}`}+00:00`;
}

/** Turns with their queue time in microseconds, most of them sharing a millisecond. */
const queue = fc
  .record({
    ids: fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 6 }),
    start: fc.nat(2_000_000),
    steps: fc.array(
      fc.oneof({ weight: 4, arbitrary: fc.nat(999) }, { weight: 1, arbitrary: fc.nat(3_000_000) }),
      { minLength: 6, maxLength: 6 },
    ),
  })
  .map(({ ids, start, steps }) =>
    ids.map((id, index) => ({ id, queued: Math.floor(start / 1000) * 1000 + steps[index]! })),
  );

/** The same turns as SQL's `order by queued_at, id` returns them. */
const inDatabaseOrder = (turns: { id: string; queued: number }[]) =>
  turns.toSorted((a, b) => a.queued - b.queued || (a.id < b.id ? -1 : 1)).map(({ id }) => id);

function threadWith(
  turns: { id: string; queued: number }[],
  status: BotTurnView["status"],
  errorCode: string | null = null,
  asked?: string,
) {
  const message: BotThreadMessage[] = asked
    ? [
        {
          createdAt: `${SECOND}9Z`,
          id: "message",
          requestId: "request",
          sequence: 1,
          text: "Which runs failed?",
          turnId: asked,
          view: "user",
        },
      ]
    : [];
  return initialBotThreadState({
    bot: {
      color: "indigo",
      id: "bot",
      isDefault: true,
      job: "",
      look: "classic",
      name: "Wallie",
      status: "active",
    },
    hasMoreNewer: false,
    hasOlder: false,
    messages: message,
    turns: turns.map(({ id, queued }) => ({
      errorCode,
      errorDetail: null,
      id,
      queuedAt: instant(queued),
      retryOfTurnId: null,
      status,
      updatedAt: `${SECOND}9Z`,
    })),
  });
}

describe("bot turn order invariants", () => {
  // Fix: 0c5b5d98 (#1305)
  it("applies Stop to the turn the database orders last and streams the one it orders first", () => {
    fc.assert(
      fc.property(queue, (turns) => {
        const state = threadWith(turns, "queued");
        const order = inDatabaseOrder(turns);
        expect(botStoppableTurnId(state)).toBe(order.at(-1));
        expect(botReplyStreamTurnId(state)).toBe(order[0]);
      }),
    );
  });

  // Fix: 0c5b5d98 (#1305)
  it("offers Try again only on the failed turn the database orders last", () => {
    fc.assert(
      fc.property(queue, fc.nat(), (turns, pick) => {
        const asked = turns[pick % turns.length]!.id;
        const newest = inDatabaseOrder(turns).at(-1);
        for (const turnId of [asked, newest]) {
          const state = threadWith(turns, "failed", "turn_timeout", turnId);
          expect(botRetryableTurnId(state)).toBe(turnId === newest ? newest : null);
        }
      }),
    );
  });
});
