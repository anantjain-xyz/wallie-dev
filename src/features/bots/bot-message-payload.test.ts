import { describe, expect, it } from "vitest";

import { isMissingModelKeyCode, parseBotNotice, parseBotToolStep } from "./bot-message-payload";

describe("bot message payloads", () => {
  it("reads a tool step's name, outcome and argument summary", () => {
    expect(
      parseBotToolStep({ tool: "list_sessions", status: "succeeded", summary: "owner: me" }),
    ).toEqual({ tool: "list_sessions", status: "succeeded", summary: "owner: me" });
    expect(
      parseBotToolStep({ name: "get_run", outcome: "ERROR", args_summary: "run  42\n" }),
    ).toEqual({ tool: "get_run", status: "failed", summary: "run 42" });
    expect(parseBotToolStep({ tool: "get_run", status: "started" }).status).toBe("running");
  });

  it.each([null, "text", 42, [], { tool: 7, status: {}, summary: ["x"] }, { tool: "   " }])(
    "falls back to a generic step for %j",
    (payload) => {
      expect(parseBotToolStep(payload)).toEqual({ tool: null, status: "unknown", summary: null });
    },
  );

  it("ignores unknown fields and clips long text", () => {
    const step = parseBotToolStep({
      tool: "t",
      status: "weird",
      summary: "x".repeat(500),
      extra: 1,
    });
    expect(step.status).toBe("unknown");
    expect(Array.from(step.summary!)).toHaveLength(300);
    expect(step.summary!.endsWith("…")).toBe(true);
  });

  it("recognises the missing model key notice by its stable code", () => {
    expect(parseBotNotice({ code: "openrouter_key_missing" })).toEqual({
      code: "openrouter_key_missing",
      missingModelKey: true,
    });
    expect(parseBotNotice({ code: "missing_openrouter_key", detail: "x" }).missingModelKey).toBe(
      true,
    );
    expect(parseBotNotice({ code: "budget_paused" })).toEqual({
      code: "budget_paused",
      missingModelKey: false,
    });
    expect(parseBotNotice({ code: "<script>" })).toEqual({ code: null, missingModelKey: false });
    expect(parseBotNotice(undefined)).toEqual({ code: null, missingModelKey: false });
    expect(isMissingModelKeyCode("openrouter_key_missing")).toBe(true);
    expect(isMissingModelKeyCode(null)).toBe(false);
  });
});
