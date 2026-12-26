import { describe, expect, it } from "vitest";

import {
  BOT_CARD_INPUT_LIMITS,
  BOT_TURN_ERROR_CODES,
  botNoticeCode,
  type BotCardResolutionPayload,
  type BotNewSessionCardPayload,
  type BotSessionActionCardPayload,
} from "@/lib/bots/contracts";

import {
  botNoticeKindForError,
  parseBotCard,
  parseBotCardResolution,
  parseBotNotice,
  parseBotMemoryNotice,
  parseBotSessionEventNotice,
  parseBotToolStep,
} from "./message-payload";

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

  it("reads a spend limit notice with when the oldest spend ages out", () => {
    const notice = parseBotNotice({
      code: "bot_spend_limit",
      error_code: "bot_spend_limit_reached",
      final: true,
      retry_at: "2026-12-21T09:30:00+00:00",
      settings: "workspace_bot_spend",
      step: 0,
    });
    expect(notice).toEqual({
      kind: "bot_spend_limit",
      errorCode: "bot_spend_limit_reached",
      secretName: null,
      retryAt: "2026-12-21T09:30:00+00:00",
    });
    expect("retryAt" in notice).toBe(true);
    // A malformed time is unknown, never guessed; an older runner's turn reads alike.
    expect(
      parseBotNotice({
        code: "bot_spend_limit",
        error_code: "bot_call_limit_reached",
        retry_at: "soon",
      }).retryAt,
    ).toBeNull();
    expect(botNoticeKindForError("bot_call_limit_reached")).toBe("bot_spend_limit");
    expect(
      "retryAt" in parseBotNotice({ code: "bot_turn_failed", error_code: "turn_timeout" }),
    ).toBe(false);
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
        clarificationId: null,
        question: null,
      },
      text: null,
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

  it("reads the text a member sent when they edited a card's draft", () => {
    const id = "b0730000-0000-4000-8000-0000000000c9";
    const edited: BotCardResolutionPayload = {
      code: "card_resolved",
      card_message_id: id,
      outcome: "confirmed",
      result_code: null,
      sent_text: "Keep the old column.\n\tAnd add a test.",
    };
    expect(parseBotCardResolution(edited)).toEqual({
      cardMessageId: id,
      outcome: "confirmed",
      resultCode: null,
      sentText: "Keep the old column.\n\tAnd add a test.",
      sessionPath: null,
      sessionNumber: null,
    });
    // A prompt at the longest limit reads; anything the server would refuse does not.
    const longest = "p".repeat(BOT_CARD_INPUT_LIMITS.prompt);
    expect(parseBotCardResolution({ ...edited, sent_text: longest })?.sentText).toBe(longest);
    for (const sentText of [
      `${longest}p`,
      " untrimmed",
      "",
      "zero\u200bwidth",
      "carriage\r\nreturn",
      42,
    ]) {
      expect(parseBotCardResolution({ ...edited, sent_text: sentText })).toMatchObject({
        outcome: "confirmed",
        sentText: null,
      });
    }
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
      sentText: null,
      sessionPath: null,
      sessionNumber: null,
    });
    expect(
      parseBotCardResolution({
        code: "card_resolved",
        card_message_id: id,
        outcome: "failed",
        result_code: "stale_version",
      }),
    ).toEqual({
      cardMessageId: id,
      outcome: "failed",
      resultCode: "stale_version",
      sentText: null,
      sessionPath: null,
      sessionNumber: null,
    });
    expect(parseBotCardResolution({ code: "card_resolved", card_message_id: id })).toBeNull();
    expect(parseBotCardResolution({ code: "card_resolved", outcome: "confirmed" })).toBeNull();
    expect(parseBotCardResolution({ code: "bot_turn_failed" })).toBeNull();
    expect(parseBotCardResolution(null)).toBeNull();
  });

  describe("session-event notices", () => {
    const session = {
      id: "b0750000-0000-4000-8000-000000000001",
      number: 142,
      title: "Fix flaky checkout test",
      path: "/w/acme/sessions/142",
    };
    const sentence =
      'The Plan stage (version 2) of #142 "Fix flaky checkout test" is ready for review.';

    it("reads each event with its session link", () => {
      expect(
        parseBotSessionEventNotice(
          {
            code: "session_event",
            event: "review_ready",
            session,
            stage: { id: "x", slug: "plan", name: "Plan" },
            artifact: { id: "y", version: 2 },
          },
          sentence,
        ),
      ).toEqual({
        event: "review_ready",
        sentence,
        session,
        stageName: "Plan",
        reason: null,
        // A notice that names no readable artifact (written before ids were kept).
        artifactId: null,
        clarificationId: null,
      });
      expect(
        parseBotSessionEventNotice(
          { code: "session_event", event: "run_failed", session, reason: "budget_exhausted" },
          "Stopped.",
        ),
      ).toMatchObject({ event: "run_failed", reason: "budget_exhausted", stageName: null });
      expect(
        parseBotSessionEventNotice(
          { code: "session_event", event: "session_done", session: { ...session, title: "" } },
          "Done.",
        ),
      ).toMatchObject({ session: { title: "Session #142" }, reason: null });
    });

    it("keeps the artifact and question a notice is about", () => {
      const artifact = "a0000000-0000-4000-8000-000000000002";
      const question = "c0000000-0000-4000-8000-000000000001";
      expect(
        parseBotSessionEventNotice(
          {
            code: "session_event",
            event: "review_ready",
            session,
            artifact: { id: artifact, version: 2 },
            clarification_id: question,
          },
          "Ready.",
        ),
      ).toMatchObject({ artifactId: artifact, clarificationId: null });
      expect(
        parseBotSessionEventNotice(
          {
            code: "session_event",
            event: "clarification_asked",
            session,
            artifact: { id: artifact, version: 2 },
            clarification_id: question,
          },
          "Question.",
        ),
      ).toMatchObject({ artifactId: artifact, clarificationId: question });
      // Older notices without them still read.
      expect(
        parseBotSessionEventNotice(
          { code: "session_event", event: "clarification_asked", session, artifact: "x" },
          "Question.",
        ),
      ).toMatchObject({ event: "clarification_asked", artifactId: null, clarificationId: null });
    });

    it.each([
      ["another notice", { code: "card_resolved", event: "review_ready", session }],
      ["an unknown event", { code: "session_event", event: "session_paused", session }],
      [
        "no session id",
        { code: "session_event", event: "review_ready", session: { ...session, id: "x" } },
      ],
      [
        "no number",
        { code: "session_event", event: "review_ready", session: { ...session, number: "142" } },
      ],
      [
        "a foreign path",
        {
          code: "session_event",
          event: "review_ready",
          session: { ...session, path: "https://evil.test/w/acme/sessions/142" },
        },
      ],
      [
        "a path elsewhere in the app",
        {
          code: "session_event",
          event: "review_ready",
          session: { ...session, path: "/w/acme/settings" },
        },
      ],
    ])("refuses %s, so it shows as plain text", (_label, payload) => {
      expect(parseBotSessionEventNotice(payload, sentence)).toBeNull();
    });

    it("needs a sentence", () => {
      expect(
        parseBotSessionEventNotice({ code: "session_event", event: "review_ready", session }, "  "),
      ).toBeNull();
    });
  });
});

describe("bot text cards", () => {
  const feedback =
    "Split it in two:\n\n\t1. add the column\n\t2. backfill\n\n**Keep** <b>this</b> & “quotes”.";
  const requestChanges = (input: unknown = { feedback }): Record<string, unknown> => ({
    ...cardPayload(),
    action: "request_changes",
    input,
  });
  const answerClarification = (overrides: Record<string, unknown> = {}) => ({
    ...cardPayload(),
    action: "answer_clarification",
    expected: {
      ...cardPayload().expected,
      clarification_id: "b0730000-0000-4000-8000-0000000000d9",
      question: "Which database?\n  Postgres or the   replica?",
    },
    input: { answer: "The replica." },
    ...overrides,
  });
  const newSession = (
    overrides: Partial<Record<keyof BotNewSessionCardPayload, unknown>> = {},
  ): Record<string, unknown> => ({
    card: "new_session",
    version: 1,
    action: "create_session",
    step: 1,
    request_id: "b0730000-0000-4000-8000-0000000000e1",
    resolution_request_id: "b0730000-0000-4000-8000-0000000000e2",
    expires_at: "2026-12-20T10:00:00.123456+00:00",
    workspace: { id: "b0730000-0000-4000-8000-0000000000c4", slug: "acme" },
    factory: {
      id: "b0730000-0000-4000-8000-0000000000e3",
      slug: "platform",
      name: "Platform",
      is_default: false,
    },
    expected: { scope: "factory", definition_digest: "a".repeat(64) },
    input: { title: "CSV export", prompt: "# Export\n\nAs CSV." },
    ...overrides,
  });

  it("keeps drafted feedback exactly, without collapsing or shortening it", () => {
    const card = parseBotCard(requestChanges(), "Request changes.");
    expect(card).toMatchObject({
      kind: "session_action",
      action: "request_changes",
      text: feedback,
    });
    const long = "é".repeat(3_999) + "x";
    expect(parseBotCard(requestChanges({ feedback: long }), "Request changes.")).toMatchObject({
      text: long,
    });
  });

  it("keeps the whole clarification question and the drafted answer", () => {
    expect(parseBotCard(answerClarification(), "Answer it.")).toMatchObject({
      kind: "session_action",
      action: "answer_clarification",
      text: "The replica.",
      expected: {
        clarificationId: "b0730000-0000-4000-8000-0000000000d9",
        question: "Which database?\n  Postgres or the   replica?",
      },
    });
  });

  it.each([
    ["feedback over the limit", requestChanges({ feedback: "x".repeat(4_001) })],
    ["missing feedback", requestChanges({})],
    ["feedback under another name", requestChanges({ answer: "x" })],
    ["untrimmed feedback", requestChanges({ feedback: " x" })],
    ["feedback with a no-break space at the end", requestChanges({ feedback: "x\u00a0" })],
    ["feedback with a carriage return", requestChanges({ feedback: "a\r\nb" })],
    ["feedback with a bell", requestChanges({ feedback: "a\u0007b" })],
    ["feedback with a zero-width space", requestChanges({ feedback: "a\u200bb" })],
    ["feedback with a bidi override", requestChanges({ feedback: "a\u202eb" })],
    ["an answer over the limit", answerClarification({ input: { answer: "a".repeat(2_001) } })],
    [
      "an answer without its clarification",
      answerClarification({ expected: { ...cardPayload().expected } }),
    ],
    [
      "a question over 800 characters",
      answerClarification({
        expected: {
          ...answerClarification().expected,
          question: "q".repeat(801),
        },
      }),
    ],
    ["a request without its review identities", { ...requestChanges(), expected: {} }],
  ])("shows %s as an unknown card without buttons", (_label, payload) => {
    expect(parseBotCard(payload, "A request.")).toEqual({
      kind: "unknown",
      sentence: "A request.",
    });
  });

  it("reads a new-session card with its exact title and prompt", () => {
    expect(parseBotCard(newSession(), "Start a new session in Platform.")).toEqual({
      kind: "new_session",
      action: "create_session",
      sentence: "Start a new session in Platform.",
      requestId: "b0730000-0000-4000-8000-0000000000e1",
      resolutionRequestId: "b0730000-0000-4000-8000-0000000000e2",
      expiresAt: "2026-12-20T10:00:00.123456+00:00",
      workspace: { id: "b0730000-0000-4000-8000-0000000000c4", slug: "acme" },
      factory: {
        id: "b0730000-0000-4000-8000-0000000000e3",
        slug: "platform",
        name: "Platform",
        isDefault: false,
      },
      expected: { scope: "factory", definitionDigest: "a".repeat(64) },
      input: { title: "CSV export", prompt: "# Export\n\nAs CSV." },
    });
    expect(
      parseBotCard(
        newSession({
          factory: { ...(newSession().factory as object), is_default: true },
          expected: { scope: "workspace_default", definition_digest: null },
          input: { title: null, prompt: "Fix it." },
        }),
        "Start.",
      ),
    ).toMatchObject({
      expected: { scope: "workspace_default", definitionDigest: null },
      input: { title: null, prompt: "Fix it." },
    });
  });

  it.each([
    ["a newer version", { version: 2 }],
    ["another action", { action: "approve" }],
    ["a prompt over the limit", { input: { title: null, prompt: "p".repeat(6_001) } }],
    ["a missing prompt", { input: { title: "T" } }],
    ["a title on two lines", { input: { title: "a\nb", prompt: "p" } }],
    ["a title over 200", { input: { title: "t".repeat(201), prompt: "p" } }],
    [
      "a factory scope without a digest",
      { expected: { scope: "factory", definition_digest: null } },
    ],
    [
      "a workspace-default scope on a non-default factory",
      { expected: { scope: "workspace_default", definition_digest: null } },
    ],
    ["a digest that is not one", { expected: { scope: "factory", definition_digest: "abc" } }],
    [
      "a workspace slug that is not one",
      { workspace: { id: "b0730000-0000-4000-8000-0000000000c4", slug: "../x" } },
    ],
    ["a bad factory id", { factory: { id: "x", slug: "platform", name: "P", is_default: false } }],
  ])("shows a new-session card with %s as unknown", (_label, change) => {
    expect(parseBotCard(newSession(change), "Start.")).toEqual({
      kind: "unknown",
      sentence: "Start.",
    });
  });
});

describe("parseBotMemoryNotice", () => {
  const noteId = "6a700000-0000-4000-8000-000000000010";

  it("reads saved and forgotten notes exactly", () => {
    expect(
      parseBotMemoryNotice({
        code: "memory_saved",
        note_id: noteId,
        note: "Call me *Sam*.",
        step: 2,
      }),
    ).toEqual({ change: "saved", noteId, note: "Call me *Sam*.", by: null });
    expect(
      parseBotMemoryNotice({
        code: "memory_forgotten",
        note_id: noteId.toUpperCase(),
        note: "Old.",
        by: "member",
      }),
    ).toEqual({ change: "forgotten", noteId, note: "Old.", by: "member" });
    expect(
      parseBotMemoryNotice({
        code: "memory_forgotten",
        note_id: noteId,
        note: "Old.",
        by: "wallie",
      })?.by,
    ).toBe("wallie");
    expect(
      parseBotMemoryNotice({ code: "memory_forgotten", note_id: noteId, note: "Old.", by: "bob" })
        ?.by,
    ).toBeNull();
  });

  it("shows text that breaks the note rules on one clipped line", () => {
    expect(
      parseBotMemoryNotice({ code: "memory_saved", note_id: noteId, note: "two\nlines " })?.note,
    ).toBe("two lines");
    expect(
      parseBotMemoryNotice({ code: "memory_saved", note_id: noteId, note: "x".repeat(400) })?.note,
    ).toHaveLength(300);
  });

  it("is null for anything else", () => {
    for (const payload of [
      { code: "card_resolved" },
      { code: "memory_saved", note: "No id" },
      { code: "memory_saved", note_id: "nope", note: "x" },
      { code: "memory_saved", note_id: noteId },
      { code: "memory_saved", note_id: noteId, note: "   " },
      null,
      "memory_saved",
    ])
      expect(parseBotMemoryNotice(payload)).toBeNull();
  });
});
