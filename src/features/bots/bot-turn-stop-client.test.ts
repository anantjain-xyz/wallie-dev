import { describe, expect, it, vi } from "vitest";

import {
  botStopErrorCopy,
  botStopErrorIsTransient,
  type BotStopErrorCode,
} from "./bot-settings-contracts";
import { botStopResultTurns, stopBotTurnFromClient } from "./bot-turn-stop-client";
import type { BotTurnView } from "./bot-thread-contracts";

const botId = "b0750000-0000-4000-8000-000000000001";
const turnId = "b0750000-0000-4000-8000-000000000002";
const turn = (id: string, status: BotTurnView["status"] = "canceled"): BotTurnView => ({
  id,
  status,
  errorCode: status === "canceled" ? "stopped_by_member" : null,
  errorDetail: status === "canceled" ? "You stopped this reply." : null,
  queuedAt: "2026-12-20T10:00:00.000Z",
  retryOfTurnId: null,
  briefOfMessageId: null,
  updatedAt: "2026-12-20T10:00:05.000Z",
});

describe("stopBotTurnFromClient", () => {
  it("posts an empty object to the stop route and returns its answer", async () => {
    const answer = {
      status: "stopped",
      turn: turn(turnId),
      turns: [turn("earlier"), turn(turnId)],
    };
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(answer));
    await expect(stopBotTurnFromClient(botId, turnId, fetcher)).resolves.toEqual({
      ok: true,
      value: answer,
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`/api/bots/${botId}/turns/${turnId}/stop`);
    expect(init).toMatchObject({ method: "POST", body: "{}", cache: "no-store" });
    expect(botStopResultTurns(answer as never).map(({ id }) => id)).toEqual(["earlier", turnId]);
  });

  it("gives the ended turn when it had already finished", () => {
    const ended = turn(turnId, "succeeded");
    expect(botStopResultTurns({ status: "finished", turn: ended, turns: [] })).toEqual([ended]);
  });

  it.each([
    [404, { code: "not_found" }, "not_found"],
    [404, { code: "unavailable" }, "unavailable"],
    [404, null, "unavailable"],
    [401, null, "unauthenticated"],
    [429, null, "rate_limited"],
    [400, { code: "invalid_request" }, "invalid_request"],
    [502, "nope", "server"],
  ] as const)("reads a %i answer as %s", async (status, body, error) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body, { status }));
    await expect(stopBotTurnFromClient(botId, turnId, fetcher)).resolves.toEqual({
      ok: false,
      error,
    });
  });

  it("reports a network failure", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      throw new TypeError("offline");
    });
    await expect(stopBotTurnFromClient(botId, turnId, fetcher)).resolves.toEqual({
      ok: false,
      error: "network",
    });
  });
});

describe("Stop errors", () => {
  const codes: BotStopErrorCode[] = [
    "not_found",
    "unavailable",
    "unauthenticated",
    "invalid_request",
    "rate_limited",
    "network",
    "server",
  ];

  it("says which failures pressing Stop again can fix", () => {
    expect(codes.filter(botStopErrorIsTransient)).toEqual(["rate_limited", "network", "server"]);
  });

  it("explains every failure in plain words with the bot's name where it helps", () => {
    for (const code of codes) expect(botStopErrorCopy(code, "Research")).toMatch(/\S/);
    expect(botStopErrorCopy("network", "Research")).toContain("Research wasn’t stopped");
    expect(botStopErrorCopy("not_found", "Research")).toBe(
      "Research has nothing to stop right now.",
    );
  });
});
