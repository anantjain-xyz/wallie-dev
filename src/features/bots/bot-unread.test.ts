import { describe, expect, it } from "vitest";

import { botMessageCountsAsUnread } from "./bot-unread";

describe("bot unread", () => {
  it("counts what internal.bot_unread_count counts", () => {
    const counts = (author: string, kind: string, payload: unknown = {}) =>
      botMessageCountsAsUnread({ author, kind, payload });
    expect(counts("bot", "message", { final: true })).toBe(true);
    expect(counts("system", "notice", { code: "bot_turn_failed", final: true })).toBe(true);
    expect(counts("bot", "card", { card: "session_action" })).toBe(true);
    expect(counts("system", "notice", { code: "session_event", event: "review_ready" })).toBe(true);
    expect(counts("user", "message", { final: true })).toBe(false);
    expect(counts("bot", "message", { final: false })).toBe(false);
    expect(counts("bot", "message", { final: "true" })).toBe(false);
    expect(counts("bot", "tool_step", { final: true })).toBe(false);
    expect(counts("system", "notice", { code: "card_resolved" })).toBe(false);
    expect(counts("system", "notice", null)).toBe(false);
  });
});
