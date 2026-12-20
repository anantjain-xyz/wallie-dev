import { describe, expect, it } from "vitest";

import {
  BOT_CONTEXT_RECORD_LIMITS,
  BOT_INSTRUCTIONS_MAX_CHARACTERS,
  BOT_TURN_LIMITS,
  BOT_TURN_ERROR_CODES,
  BOT_TURN_RETRYABLE_ERROR_CODES,
  botTurnContextSchema,
  botTurnErrorIsRetryable,
} from "./contracts";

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
