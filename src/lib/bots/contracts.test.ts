import { describe, expect, it } from "vitest";

import {
  BOT_CARD_INPUT_LIMITS,
  BOT_CONTEXT_RECORD_LIMITS,
  BOT_INSTRUCTIONS_MAX_CHARACTERS,
  BOT_NOTE_LIMITS,
  BOT_THREAD_SUMMARY_LIMITS,
  botCardTextProblem,
  botNoteProblem,
  botThreadSummaryProblem,
  BOT_TURN_LIMITS,
  BOT_TURN_ERROR_CODES,
  BOT_TURN_RETRYABLE_ERROR_CODES,
  BOT_TURN_ERROR_DETAILS,
  BOT_TURN_STOPPED_ERROR_CODE,
  BOT_TURN_STOPPED_ERROR_DETAIL,
  botNoticeCode,
  botTurnWasStopped,
  botTurnContextSchema,
  botTurnErrorIsRetryable,
} from "./contracts";
import { BOT_JOB_MAX_CHARACTERS } from "./appearance";

describe("bot settings contracts", () => {
  it("matches the instructions column's limit (pinned in supabase/tests/bot_settings.sql)", () => {
    expect(BOT_INSTRUCTIONS_MAX_CHARACTERS).toBe(20_000);
  });

  it("matches internal.bot_turn_retryable_error_codes() (pinned in supabase/tests/bot_settings.sql)", () => {
    expect(BOT_TURN_RETRYABLE_ERROR_CODES).toEqual([
      "provider_unavailable",
      "provider_invalid_response",
      "turn_timeout",
      "max_steps_exhausted",
      "message_conflict",
      "internal_error",
      "lease_expired",
    ]);
  });

  it("offers Try again only for failures that retrying can fix", () => {
    const runnerCodes = BOT_TURN_ERROR_CODES.filter(botTurnErrorIsRetryable);
    expect(runnerCodes).toEqual([
      "provider_unavailable",
      "provider_invalid_response",
      "turn_timeout",
      "max_steps_exhausted",
      "message_conflict",
      "internal_error",
    ]);
    for (const code of [
      "openrouter_key_missing",
      "openrouter_key_unreadable",
      "openrouter_key_rejected",
      "openrouter_payment_required",
      "bot_spend_limit_reached",
      "bot_call_limit_reached",
      "authorization_revoked",
      "superseded",
      "workspace_deleting",
      "something_new",
      null,
      undefined,
    ]) {
      expect(botTurnErrorIsRetryable(code)).toBe(false);
    }
    expect(botTurnErrorIsRetryable("lease_expired")).toBe(true);
  });

  it("names a stopped turn as stop_bot_turn stores it (pinned in supabase/tests/bot_turn_stop.sql)", () => {
    expect(BOT_TURN_STOPPED_ERROR_CODE).toBe("stopped_by_member");
    expect(BOT_TURN_STOPPED_ERROR_DETAIL).toBe("You stopped this reply.");
    expect(BOT_TURN_ERROR_CODES).not.toContain(BOT_TURN_STOPPED_ERROR_CODE);
    expect(botTurnErrorIsRetryable(BOT_TURN_STOPPED_ERROR_CODE)).toBe(false);
    expect(botTurnWasStopped({ status: "canceled", errorCode: "stopped_by_member" })).toBe(true);
    expect(botTurnWasStopped({ status: "canceled", errorCode: "bot_archived" })).toBe(false);
    expect(botTurnWasStopped({ status: "failed", errorCode: "stopped_by_member" })).toBe(false);
    expect(botTurnWasStopped({ status: "running", errorCode: null })).toBe(false);
  });

  it("fails a turn over a spend limit with a notice that names who can change it", () => {
    for (const code of ["bot_spend_limit_reached", "bot_call_limit_reached"] as const) {
      expect(BOT_TURN_ERROR_CODES).toContain(code);
      expect(botNoticeCode(code)).toBe("bot_spend_limit");
      expect(BOT_TURN_ERROR_DETAILS[code]).toContain("owner or admin");
      expect(BOT_TURN_ERROR_DETAILS[code]).toContain("24 hours");
    }
  });

  it("counts the turn's instructions in code points, as the column and the settings form do", () => {
    const context = {
      bot_id: "6a700000-0000-4000-8000-000000000001",
      bot_name: "Wallie",
      workspace_id: "6a700000-0000-4000-8000-000000000002",
      workspace_slug: "acme",
      workspace_name: "Acme",
      owner_member_id: "6a700000-0000-4000-8000-000000000003",
      owner_name: null,
      owner_role: "admin",
      factories: [],
      encrypted_openrouter_api_key: null,
      lease_expires_at: "2026-12-19T00:01:30.000Z",
      deadline_at: "2026-12-19T00:15:00.000Z",
    };
    // Each emoji is one code point and two UTF-16 units.
    const emoji = "\u{1F600}";
    const accepted = emoji.repeat(BOT_INSTRUCTIONS_MAX_CHARACTERS);
    expect(accepted.length).toBe(2 * BOT_INSTRUCTIONS_MAX_CHARACTERS);
    expect(botTurnContextSchema.safeParse({ ...context, instructions_md: accepted }).success).toBe(
      true,
    );
    expect(
      botTurnContextSchema.safeParse({ ...context, instructions_md: `${accepted}${emoji}` })
        .success,
    ).toBe(false);
  });
});

describe("bot context bounds", () => {
  it("pins the thread record limits", () => {
    expect(BOT_CONTEXT_RECORD_LIMITS).toEqual({
      maxRecords: 20,
      maxRowsRead: 60,
      maxDraftedTextChars: 280,
      maxSentenceChars: 300,
      maxTitleChars: 120,
      maxRecordChars: 1_200,
    });
    expect(BOT_TURN_LIMITS.maxContextMessages).toBe(40);
    expect(BOT_TURN_LIMITS.maxContextChars).toBe(60_000);
  });

  it("leaves room for the longest member message next to a full set of records", () => {
    // bot_messages.body_md is at most 16,000 characters.
    const longestMessage = 16_000;
    expect(
      BOT_CONTEXT_RECORD_LIMITS.maxRecords * BOT_CONTEXT_RECORD_LIMITS.maxRecordChars +
        longestMessage,
    ).toBeLessThanOrEqual(BOT_TURN_LIMITS.maxContextChars);
    // Resolutions share the record read with their cards.
    expect(BOT_CONTEXT_RECORD_LIMITS.maxRowsRead).toBeGreaterThanOrEqual(
      2 * BOT_CONTEXT_RECORD_LIMITS.maxRecords,
    );
  });
});

describe("bot card text", () => {
  it("matches internal.bot_card_input_limits() (pinned in supabase/tests/bot_text_cards.sql)", () => {
    expect(BOT_CARD_INPUT_LIMITS).toEqual({
      feedback: 4000,
      answer: 2000,
      prompt: 6000,
      title: 200,
    });
  });

  it("applies internal.bot_card_input_problem's rules, multi-line and single-line", () => {
    const cases: Array<[string, boolean, ReturnType<typeof botCardTextProblem>]> = [
      ["Split it.\n\t1. Add the column.", false, null],
      ["Split it.\n\t1. Add the column.", true, "control_characters"],
      ["é".repeat(40), false, null],
      ["é".repeat(41), false, "too_long"],
      ["\u{1F600}".repeat(40), false, null],
      ["", false, "empty"],
      [" \n\u3000 ", false, "empty"],
      ["trailing\n", false, "untrimmed"],
      ["\u00a0leading", false, "untrimmed"],
      ["windows\r\nline", false, "control_characters"],
      ["bell\u0007", false, "control_characters"],
      ["soft\u00adhyphen", false, "invisible_characters"],
      ["bidi\u2066isolate", false, "invisible_characters"],
    ];
    for (const [text, singleLine, problem] of cases)
      expect(botCardTextProblem(text, 40, singleLine)).toBe(problem);
  });
});

describe("bot note bounds", () => {
  it("matches internal.bot_note_limits() (pinned in supabase/tests/bot_memory.sql)", () => {
    expect(BOT_NOTE_LIMITS).toEqual({ maxChars: 300, perBot: 30, savesPerTurn: 3 });
  });

  it("applies internal.bot_note_problem's rules, case for case with bot_memory.sql", () => {
    const cases: Array<[string, ReturnType<typeof botNoteProblem>]> = [
      ["I only review the payments factory.", null],
      ["é".repeat(300), null],
      ["é".repeat(301), "too_long"],
      ["\u{1F600}".repeat(300), null],
      ["", "empty"],
      [" \u00a0 ", "empty"],
      [" padded", "untrimmed"],
      ["padded\u00a0", "untrimmed"],
      ["two\nlines", "control_characters"],
      ["a\ttab", "control_characters"],
      ["bell\u0007", "control_characters"],
      ["zero\u200bwidth", "invisible_characters"],
      ["bidi\u202eoverride", "invisible_characters"],
    ];
    for (const [text, problem] of cases) expect(botNoteProblem(text)).toBe(problem);
  });

  it("keeps a full memory near 10,000 characters of prompt", () => {
    // The notes block: {"id":"<uuid>","saved":"YYYY-MM-DD","note":"…"} per note.
    const entry = JSON.stringify({
      id: "6a700000-0000-4000-8000-000000000001",
      saved: "2026-12-20",
      note: "x".repeat(BOT_NOTE_LIMITS.maxChars),
    });
    const block = BOT_NOTE_LIMITS.perBot * (entry.length + 1);
    expect(block).toBeLessThanOrEqual(11_500);
  });

  it("reads the bot's job, empty when an older database sends none, in code points", () => {
    const base = {
      bot_id: "6a700000-0000-4000-8000-000000000001",
      bot_name: "Wallie",
      instructions_md: "",
      workspace_id: "6a700000-0000-4000-8000-000000000002",
      workspace_slug: "acme",
      workspace_name: "Acme",
      owner_member_id: "6a700000-0000-4000-8000-000000000003",
      owner_name: null,
      owner_role: "member",
      factories: [],
      encrypted_openrouter_api_key: null,
      lease_expires_at: "2026-12-19T00:01:30.000Z",
      deadline_at: "2026-12-19T00:15:00.000Z",
    };
    expect(botTurnContextSchema.parse(base).bot_job).toBe("");
    expect(botTurnContextSchema.parse({ ...base, bot_job: "Track releases." }).bot_job).toBe(
      "Track releases.",
    );
    const emoji = "\u{1F600}";
    const longest = emoji.repeat(BOT_JOB_MAX_CHARACTERS);
    expect(botTurnContextSchema.safeParse({ ...base, bot_job: longest }).success).toBe(true);
    expect(botTurnContextSchema.safeParse({ ...base, bot_job: longest + emoji }).success).toBe(
      false,
    );
  });

  it("reads the workspace default model, absent on an older database, and refuses a malformed one", () => {
    const base = {
      bot_id: "6a700000-0000-4000-8000-000000000001",
      bot_name: "Wallie",
      instructions_md: "",
      workspace_id: "6a700000-0000-4000-8000-000000000002",
      workspace_slug: "acme",
      workspace_name: "Acme",
      owner_member_id: "6a700000-0000-4000-8000-000000000003",
      owner_name: null,
      owner_role: "member",
      factories: [],
      encrypted_openrouter_api_key: null,
      lease_expires_at: "2026-12-19T00:01:30.000Z",
      deadline_at: "2026-12-19T00:15:00.000Z",
      model: null,
    };
    expect(botTurnContextSchema.parse(base).workspace_model).toBeUndefined();
    expect(
      botTurnContextSchema.parse({ ...base, workspace_model: null }).workspace_model,
    ).toBeNull();
    expect(
      botTurnContextSchema.parse({ ...base, workspace_model: "anthropic/claude-sonnet-5.5" })
        .workspace_model,
    ).toBe("anthropic/claude-sonnet-5.5");
    expect(
      botTurnContextSchema.safeParse({ ...base, workspace_model: "openrouter/a/b/c" }).success,
    ).toBe(false);
  });

  it("reads the turn's notes, absent on an older database, dropping one that breaks the rules", () => {
    const base = {
      bot_id: "6a700000-0000-4000-8000-000000000001",
      bot_name: "Wallie",
      instructions_md: "",
      workspace_id: "6a700000-0000-4000-8000-000000000002",
      workspace_slug: "acme",
      workspace_name: "Acme",
      owner_member_id: "6a700000-0000-4000-8000-000000000003",
      owner_name: null,
      owner_role: "member",
      factories: [],
      encrypted_openrouter_api_key: null,
      lease_expires_at: "2026-12-19T00:01:30.000Z",
      deadline_at: "2026-12-19T00:15:00.000Z",
    };
    expect(botTurnContextSchema.parse(base).notes).toEqual([]);
    const good = {
      id: "6a700000-0000-4000-8000-000000000010",
      note: "Call me Sam.",
      saved_at: "2026-12-20T10:00:00.123456+00:00",
    };
    expect(
      botTurnContextSchema.parse({
        ...base,
        notes: [good, { ...good, note: "two\nlines" }, { id: "nope" }],
      }).notes,
    ).toEqual([good]);
    expect(
      botTurnContextSchema.safeParse({
        ...base,
        notes: Array.from({ length: BOT_NOTE_LIMITS.perBot + 1 }, () => good),
      }).success,
    ).toBe(false);
  });
});

describe("thread summary contracts", () => {
  it("matches internal.bot_thread_summary_limits() (pinned in supabase/tests/bot_thread_summary.sql)", () => {
    expect(BOT_THREAD_SUMMARY_LIMITS.maxChars).toBe(2_000);
  });

  it("applies the card-text rules with line breaks allowed, as internal.bot_thread_summary_problem does", () => {
    expect(botThreadSummaryProblem("- Wants short answers.\n- Asked about #12.")).toBeNull();
    expect(botThreadSummaryProblem("Tabbed\tline")).toBeNull();
    expect(botThreadSummaryProblem("é".repeat(2_000))).toBeNull();
    expect(botThreadSummaryProblem("é".repeat(2_001))).toBe("too_long");
    expect(botThreadSummaryProblem(" \n ")).toBe("empty");
    expect(botThreadSummaryProblem(" Leading")).toBe("untrimmed");
    expect(botThreadSummaryProblem("Trailing\n")).toBe("untrimmed");
    expect(botThreadSummaryProblem("Carriage\rreturn")).toBe("control_characters");
    expect(botThreadSummaryProblem("Bell\u0007")).toBe("control_characters");
    expect(botThreadSummaryProblem("Zero\u200bwidth")).toBe("invisible_characters");
  });

  it("reads at most a bounded slice of older conversation per summary call", () => {
    const { maxInputMessages, maxMessageChars, maxInputChars, maxRecords } =
      BOT_THREAD_SUMMARY_LIMITS;
    expect(maxInputMessages).toBe(40);
    // A clipped message plus its marker always fits the budget on its own.
    expect(maxMessageChars + 40).toBeLessThan(maxInputChars);
    // Records are at most 1,200 characters each, so the input stays within 50,000 characters.
    expect(
      maxInputChars + maxRecords * 1_200 + BOT_THREAD_SUMMARY_LIMITS.maxChars,
    ).toBeLessThanOrEqual(50_000);
  });
});
