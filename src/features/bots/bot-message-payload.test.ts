import { describe, expect, it } from "vitest";

import { BOT_TURN_ERROR_CODES, botNoticeCode } from "@/lib/bots/contracts";

import { botNoticeKindForError, parseBotNotice, parseBotToolStep } from "./bot-message-payload";

describe("bot message payloads", () => {
  it("reads the runner's tool steps, with the summary from body_md", () => {
    expect(
      parseBotToolStep(
        { tool: "get_session", arguments: { number: 12 }, status: "succeeded", step: 1 },
        "Read session #12",
      ),
    ).toEqual({
      tool: "get_session",
      status: "succeeded",
      summary: "Read session #12",
      arguments: "number: 12",
      errorCode: null,
    });
    expect(
      parseBotToolStep(
        {
          tool: "get_session",
          arguments: { number: 1390, verbose: false },
          status: "failed",
          error_code: "not_found",
          step: 2,
        },
        "Read session #1390",
      ),
    ).toMatchObject({
      status: "failed",
      arguments: "number: 1390, verbose: false",
      errorCode: "not_found",
    });
  });

  it("reads the steps of every read tool the runner logs", () => {
    expect(
      parseBotToolStep(
        { tool: "list_inbox", arguments: {}, status: "succeeded", step: 0 },
        "Checked the inbox",
      ),
    ).toEqual({
      tool: "list_inbox",
      status: "succeeded",
      summary: "Checked the inbox",
      arguments: null,
      errorCode: null,
    });
    expect(
      parseBotToolStep(
        {
          tool: "read_artifact",
          arguments: { number: 142, stage: "build", version: 2 },
          status: "succeeded",
          step: 1,
        },
        "Read version 2 of the build artifact of #142",
      ),
    ).toMatchObject({
      tool: "read_artifact",
      summary: "Read version 2 of the build artifact of #142",
      arguments: "number: 142, stage: build, version: 2",
    });
    expect(
      parseBotToolStep(
        { tool: "list_runs", arguments: { number: 7 }, status: "failed", error_code: "not_found" },
        "Listed the runs of #7",
      ),
    ).toMatchObject({ tool: "list_runs", status: "failed", errorCode: "not_found" });
  });

  it("tolerates unknown or malformed tool steps", () => {
    for (const payload of [null, "x", 42, [], { tool: 7, status: {}, arguments: "nope" }]) {
      expect(parseBotToolStep(payload)).toEqual({
        tool: null,
        status: "unknown",
        summary: null,
        arguments: null,
        errorCode: null,
      });
    }
    expect(parseBotToolStep({ tool: "t", status: "running" }).status).toBe("unknown");
    const step = parseBotToolStep(
      { arguments: { query: "q".repeat(200), nested: { a: 1 }, "Bad Key": "x" } },
      "word ".repeat(200),
    );
    expect(Array.from(step.summary!)).toHaveLength(300);
    expect(step.summary!.endsWith("…")).toBe(true);
    expect(step.arguments).toBe(`query: ${"q".repeat(59)}…`);
  });

  it("reads the runner's failure notices", () => {
    expect(
      parseBotNotice({
        code: "openrouter_key_required",
        error_code: "openrouter_key_missing",
        final: true,
        secret_name: "OPENROUTER_API_KEY",
        settings: "workspace_integrations",
        step: 0,
      }),
    ).toEqual({
      kind: "openrouter_key_required",
      errorCode: "openrouter_key_missing",
      secretName: "OPENROUTER_API_KEY",
    });
    expect(
      parseBotNotice({
        code: "openrouter_payment_required",
        error_code: "openrouter_payment_required",
        final: true,
        step: 3,
      }),
    ).toEqual({
      kind: "openrouter_payment_required",
      errorCode: "openrouter_payment_required",
      secretName: null,
    });
    expect(
      parseBotNotice({ code: "bot_turn_failed", error_code: "turn_timeout", final: true }),
    ).toEqual({ kind: "bot_turn_failed", errorCode: "turn_timeout", secretName: null });
  });

  it("falls back for unknown notices and keeps a safe secret name", () => {
    expect(parseBotNotice({ code: "budget_paused" })).toEqual({
      kind: "generic",
      errorCode: "budget_paused",
      secretName: null,
    });
    expect(parseBotNotice({ error_code: "openrouter_key_rejected" }).kind).toBe(
      "openrouter_key_required",
    );
    expect(
      parseBotNotice({ code: "openrouter_key_required", secret_name: "<b>x</b>" }).secretName,
    ).toBe("OPENROUTER_API_KEY");
    expect(parseBotNotice({ code: "<script>" })).toEqual({
      kind: "generic",
      errorCode: null,
      secretName: null,
    });
    expect(parseBotNotice(undefined).kind).toBe("generic");
  });

  it("maps every runner error code like the runner's own notice", () => {
    for (const code of BOT_TURN_ERROR_CODES) {
      expect(botNoticeKindForError(code)).toBe(botNoticeCode(code));
    }
    expect(botNoticeKindForError("authorization_revoked")).toBe("bot_turn_failed");
    expect(botNoticeKindForError(null)).toBe("generic");
  });
});
