import { describe, expect, it } from "vitest";

import { BOT_TURN_LIMITS, type BotLogMessage, type BotTurnContext } from "./contracts";
import { buildBotMessages, selectContextWindow } from "./prompt";

const message = (
  sequence: number,
  author: BotLogMessage["author"],
  body: string,
  kind: BotLogMessage["kind"] = "message",
): BotLogMessage => ({ sequence, author, kind, body_md: body, payload: {}, turn_id: null });

const context: BotTurnContext = {
  bot_id: "6a700000-0000-4000-8000-000000000001",
  bot_name: "Wallie",
  instructions_md: "  Always answer in French.  ",
  workspace_id: "6a700000-0000-4000-8000-000000000002",
  workspace_slug: "acme",
  workspace_name: "Acme",
  owner_member_id: "6a700000-0000-4000-8000-000000000003",
  owner_name: null,
  owner_role: "admin",
  factories: [],
  encrypted_openrouter_api_key: "ciphertext",
  lease_expires_at: "2026-12-19T00:01:30.000Z",
  deadline_at: "2026-12-19T00:15:00.000Z",
};

describe("selectContextWindow", () => {
  it("keeps user and bot messages in order, joins one role's neighbours and starts with the member", () => {
    expect(
      selectContextWindow([
        message(4, "user", "second"),
        message(1, "bot", "orphan answer"),
        message(2, "user", "first"),
        message(3, "bot", "step", "tool_step"),
        message(5, "system", "notice", "notice"),
        message(6, "bot", "answer"),
        message(7, "user", "third"),
      ]),
    ).toEqual([
      { role: "user", content: "first\n\nsecond" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "third" },
    ]);
  });

  it("bounds the window by message count and characters, newest first", () => {
    const many = Array.from({ length: 100 }, (_, index) =>
      message(index + 1, "user", `m${index + 1}`),
    );
    const window = selectContextWindow(many);
    expect(window).toHaveLength(1);
    expect(window[0]!.content).toContain(`m${100 - BOT_TURN_LIMITS.maxContextMessages + 1}\n\n`);
    expect(window[0]!.content).toMatch(/m100$/);

    const large = "x".repeat(BOT_TURN_LIMITS.maxContextChars - 1);
    expect(selectContextWindow([message(1, "user", "old"), message(2, "user", large)])).toEqual([
      { role: "user", content: large },
    ]);
  });
});

describe("buildBotMessages", () => {
  it("puts trusted rules first and classifies the owner's instructions and facts as data", () => {
    const [system, ...rest] = buildBotMessages(
      context,
      [{ role: "user", content: "hi" }],
      new Date(0),
    );
    expect(system!.role).toBe("system");
    const text = system!.content as string;
    expect(text.indexOf("You are Wallie")).toBe(0);
    expect(text).toMatch(
      /Source: bot\.workspaceContext[\s\S]*"current_time":"1970-01-01T00:00:00.000Z"/,
    );
    expect(text).toMatch(/Source: bot\.ownerInstructions\n[\s\S]*\nAlways answer in French\.\n/);
    expect(text).not.toContain("ciphertext");
    expect(text).toContain('"session_link_example":"[#7](/w/acme/sessions/7)"');
    expect(text).toContain("never add https://, a host or a domain");
    expect(rest).toEqual([{ role: "user", content: "hi" }]);
    const withoutInstructions = buildBotMessages({ ...context, instructions_md: " " }, []);
    expect(withoutInstructions[0]!.content).not.toContain("bot.ownerInstructions");
  });
});
