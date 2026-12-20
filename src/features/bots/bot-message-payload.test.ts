import { describe, expect, it } from "vitest";

import {
  BOT_TURN_ERROR_CODES,
  botNoticeCode,
  type BotCardResolutionPayload,
  type BotSessionActionCardPayload,
} from "@/lib/bots/contracts";

import {
  botNoticeKindForError,
  parseBotCard,
  parseBotCardResolution,
  parseBotNotice,
  parseBotToolStep,
} from "./bot-message-payload";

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

const cardPayload = (): BotSessionActionCardPayload => ({
  card: "session_action",
  version: 1,
  action: "approve",
  step: 2,
  request_id: "b0730000-0000-4000-8000-0000000000c1",
  resolution_request_id: "b0730000-0000-4000-8000-0000000000c2",
  expires_at: "2026-12-20T10:00:00.123456+00:00",
  session: {
    id: "b0730000-0000-4000-8000-0000000000c3",
    number: 12,
    title: "Fix   the\nflaky test",
    path: "/w/acme/sessions/12",
    workspace_id: "b0730000-0000-4000-8000-0000000000c4",
    factory_id: "b0730000-0000-4000-8000-0000000000c5",
  },
  expected: {
    stage_id: "b0730000-0000-4000-8000-0000000000c6",
    stage_slug: "plan",
    stage_name: "Plan",
    artifact_id: "b0730000-0000-4000-8000-0000000000c7",
    artifact_version: 2,
    review_revision: 4,
  },
});

describe("bot action cards", () => {
  const sentence = "Approve the Plan stage (version 2) of #12 “Fix the flaky test”.";

  it("reads a session action card, ignoring fields it does not know", () => {
    expect(parseBotCard({ ...cardPayload(), later: { input: "x" } }, sentence)).toEqual({
      kind: "session_action",
      action: "approve",
      sentence,
      requestId: "b0730000-0000-4000-8000-0000000000c1",
      resolutionRequestId: "b0730000-0000-4000-8000-0000000000c2",
      expiresAt: "2026-12-20T10:00:00.123456+00:00",
      session: {
        id: "b0730000-0000-4000-8000-0000000000c3",
        number: 12,
        title: "Fix the flaky test",
        path: "/w/acme/sessions/12",
        workspaceId: "b0730000-0000-4000-8000-0000000000c4",
      },
      expected: {
        stageId: "b0730000-0000-4000-8000-0000000000c6",
        stageName: "Plan",
        artifactId: "b0730000-0000-4000-8000-0000000000c7",
        artifactVersion: 2,
        reviewRevision: 4,
        runId: null,
        runStatus: null,
        cancelVia: null,
        archivedAt: null,
      },
    });
  });

  it.each([
    ["a newer card kind", { card: "session_input" }],
    ["a newer version", { version: 2 }],
    ["an unknown action", { action: "delete" }],
    ["a missing request id", { request_id: "nope" }],
    ["a bad expiry", { expires_at: "soon" }],
    ["an off-site session path", { session: { ...cardPayload().session, path: "//evil.test/x" } }],
    [
      "a session path with a query",
      { session: { ...cardPayload().session, path: "/w/a/sessions/1?x" } },
    ],
    [
      "an approval without its review revision",
      { expected: { ...cardPayload().expected, review_revision: "4" } },
    ],
    [
      "a cancel without its route",
      { action: "cancel", expected: { run_id: cardPayload().session.id } },
    ],
    [
      "an unarchive without its archive time",
      { action: "unarchive", expected: { archived_at: null } },
    ],
  ])("shows %s as an unknown card without buttons", (_label, change) => {
    expect(parseBotCard({ ...cardPayload(), ...change }, sentence)).toEqual({
      kind: "unknown",
      sentence,
    });
  });

  it("never throws on junk", () => {
    for (const payload of [null, 7, "card", [], { card: "session_action", version: 1 }]) {
      expect(parseBotCard(payload, null)).toEqual({ kind: "unknown", sentence: null });
    }
  });

  it("reads each action's identities", () => {
    expect(
      parseBotCard(
        {
          ...cardPayload(),
          action: "cancel",
          expected: { run_id: "b0730000-0000-4000-8000-0000000000d1", cancel_via: "run" },
        },
        "Stop it.",
      ),
    ).toMatchObject({
      action: "cancel",
      expected: { runId: "b0730000-0000-4000-8000-0000000000d1", cancelVia: "run" },
    });
    expect(
      parseBotCard(
        {
          ...cardPayload(),
          action: "unarchive",
          expected: { archived_at: "2026-12-18T10:00:00.123456+00:00" },
        },
        "Unarchive it.",
      ),
    ).toMatchObject({ expected: { archivedAt: "2026-12-18T10:00:00.123456+00:00" } });
    expect(
      parseBotCard({ ...cardPayload(), action: "archive", expected: {} }, "Archive it."),
    ).toMatchObject({ kind: "session_action", action: "archive" });
  });

  it("reads card_resolved notices and nothing else", () => {
    const id = "b0730000-0000-4000-8000-0000000000c9";
    const dismissed: BotCardResolutionPayload = {
      code: "card_resolved",
      card_message_id: id,
      outcome: "dismissed",
      result_code: null,
    };
    expect(parseBotCardResolution(dismissed)).toEqual({
      cardMessageId: id,
      outcome: "dismissed",
      resultCode: null,
    });
    expect(
      parseBotCardResolution({
        code: "card_resolved",
        card_message_id: id,
        outcome: "failed",
        result_code: "stale_version",
      }),
    ).toEqual({ cardMessageId: id, outcome: "failed", resultCode: "stale_version" });
    expect(parseBotCardResolution({ code: "card_resolved", card_message_id: id })).toBeNull();
    expect(parseBotCardResolution({ code: "card_resolved", outcome: "confirmed" })).toBeNull();
    expect(parseBotCardResolution({ code: "bot_turn_failed" })).toBeNull();
    expect(parseBotCardResolution(null)).toBeNull();
  });
});
