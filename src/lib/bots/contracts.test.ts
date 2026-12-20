import { describe, expect, it } from "vitest";

import {
  BOT_INSTRUCTIONS_MAX_CHARACTERS,
  BOT_TURN_ERROR_CODES,
  BOT_TURN_RETRYABLE_ERROR_CODES,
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
});
