import { describe, expect, it } from "vitest";

import {
  BOT_SEND_ERROR_STATUS,
  botSendErrorCopy,
  botSendErrorFromDatabase,
  botSendErrorFromResponse,
  type BotSendErrorCode,
} from "./bot-send-errors";

describe("bot send errors", () => {
  it.each([
    ["42501", "unavailable"],
    ["P0003", "archived"],
    ["22023", "invalid_body"],
    ["P0005", "request_conflict"],
    ["P0010", "workspace_deleting"],
    ["57014", "server"],
    [undefined, "server"],
  ] as const)("maps post_bot_message %s to %s", (code, expected) => {
    expect(botSendErrorFromDatabase(code)).toBe(expected);
  });

  it("reads the endpoint's code and falls back on the HTTP status", () => {
    expect(botSendErrorFromResponse(409, { code: "archived" })).toBe("archived");
    expect(botSendErrorFromResponse(401, null)).toBe("unauthenticated");
    expect(botSendErrorFromResponse(404, { code: "something-else" })).toBe("unavailable");
    expect(botSendErrorFromResponse(502, "<html>")).toBe("server");
    expect(
      botSendErrorFromResponse(429, { error: "Rate limit exceeded.", retryAfterSeconds: 12 }),
    ).toBe("rate_limited");
  });

  it("offers a retry only where the same request id can still succeed", () => {
    const codes = Object.keys(BOT_SEND_ERROR_STATUS) as BotSendErrorCode[];
    expect(codes.filter((code) => botSendErrorCopy(code).retryable)).toEqual([
      "rate_limited",
      "network",
      "server",
    ]);
    for (const code of codes) expect(botSendErrorCopy(code).message).not.toBe("");
  });
});
