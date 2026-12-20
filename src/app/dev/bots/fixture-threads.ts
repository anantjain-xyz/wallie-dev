import "server-only";

import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";
import { serializeBotMessage } from "@/features/bots/bot-thread.server";

import { FIXTURE_BOT_IDS } from "./fixture-bot-list";

const turnId = "00000000-0000-4000-8000-0000000002aa";
const at = (minute: number) => `2026-12-19T15:${String(minute).padStart(2, "0")}:00.000Z`;

/**
 * A short thread with a second bot, "Research", through the same serializer
 * as the real thread.
 */
export function researchThread(status: "active" | "archived"): BotThreadPage {
  const message = (sequence: number, author: "user" | "bot", body: string) =>
    serializeBotMessage({
      id: `00000000-0000-4000-9000-0000000002${String(sequence).padStart(2, "0")}`,
      sequence,
      request_id: `00000000-0000-4000-a000-0000000002${String(sequence).padStart(2, "0")}`,
      turn_id: turnId,
      created_at: at(10 + sequence),
      author,
      kind: "message",
      body_md: body,
      payload: author === "bot" ? { final: true, model: "openrouter/auto", step: 0 } : {},
    });
  return {
    bot: {
      id: FIXTURE_BOT_IDS.research,
      name: "Research",
      status,
      isDefault: false,
      job: "Find prior art for importer issues and summarise it.",
      look: "scout",
      color: "teal",
    },
    messages: [
      message(1, "user", "Which sessions touched the importer this week?"),
      message(
        2,
        "bot",
        "Three of them:\n\n- **#141** and **#144** are merged.\n- **#147** is waiting for your review.",
      ),
    ],
    turns: [
      {
        id: turnId,
        status: "succeeded",
        errorCode: null,
        errorDetail: null,
        queuedAt: at(11),
        retryOfTurnId: null,
        updatedAt: at(12),
      },
    ],
    hasOlder: false,
    hasMoreNewer: false,
  };
}
