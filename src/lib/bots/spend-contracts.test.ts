import { describe, expect, it } from "vitest";

import {
  BOT_SPEND_LIMITS,
  BOT_SPEND_REFUSAL_CODES,
  botMemberSpendSchema,
  botModelCallBeginSchema,
  botSpendLimitUsdIsValid,
  workspaceBotSpendLimitsSchema,
  workspaceBotSpendSchema,
} from "./spend-contracts";

const axis = (sum: number | null, recorded: number, notRecorded: number) => ({
  sum,
  recorded_calls: recorded,
  not_recorded_calls: notRecorded,
});

const memberSpendRow = {
  as_of: "2026-12-20T12:00:00+00:00",
  since: "2026-12-19T12:00:00+00:00",
  limits: { daily_limit_usd: 5, daily_model_calls: 2000, default_daily_model_calls: 2000 },
  bots: 2,
  model_calls: 3,
  input_tokens: axis(120, 2, 1),
  output_tokens: axis(40, 2, 1),
  cost_usd: axis(0.0123, 2, 1),
  spend_limit_reached: false,
  call_limit_reached: false,
  spend_retry_at: null,
  calls_retry_at: null,
};

describe("bot spend contracts", () => {
  it("matches internal.bot_spend_bounds() (pinned in supabase/tests/bot_spend.sql)", () => {
    expect(BOT_SPEND_LIMITS).toEqual({
      defaultDailyModelCalls: 2_000,
      maxDailyModelCalls: 100_000,
      minDailyLimitUsd: 0.01,
      maxDailyLimitUsd: 10_000,
    });
    expect(BOT_SPEND_REFUSAL_CODES).toEqual(["bot_spend_limit_reached", "bot_call_limit_reached"]);
  });

  it("reads a member's spend, keeping unrecorded amounts apart from zero", () => {
    const parsed = botMemberSpendSchema.parse({
      ...memberSpendRow,
      limits: { ...memberSpendRow.limits, daily_limit_usd: null },
      cost_usd: axis(null, 0, 3),
    });
    expect(parsed.limits.dailyLimitUsd).toBeNull();
    expect(parsed.costUsd).toEqual({ sum: null, recordedCalls: 0, notRecordedCalls: 3 });
    expect(parsed.inputTokens).toEqual({ sum: 120, recordedCalls: 2, notRecordedCalls: 1 });
  });

  it("reads both outcomes of begin_bot_model_call", () => {
    expect(
      botModelCallBeginSchema.parse({
        status: "allowed",
        replayed: false,
        call_id: "00000000-0000-4000-8000-000000000001",
      }).status,
    ).toBe("allowed");
    const refused = botModelCallBeginSchema.parse({
      status: "refused",
      code: "bot_call_limit_reached",
      retry_at: "2026-12-21T01:00:00+00:00",
      spend: { ...memberSpendRow, call_limit_reached: true },
    });
    expect(refused.status === "refused" && refused.spend.callLimitReached).toBe(true);
    expect(
      botModelCallBeginSchema.safeParse({ status: "refused", code: "other", retry_at: null })
        .success,
    ).toBe(false);
  });

  it("reads the limits and the workspace view, refusing extra keys in the view", () => {
    const limits = workspaceBotSpendLimitsSchema.parse({
      daily_limit_usd: null,
      daily_model_calls: 2000,
      default_daily_model_calls: 2000,
      bounds: {
        min_daily_limit_usd: 0.01,
        max_daily_limit_usd: 10000,
        max_daily_model_calls: 100000,
      },
      revision: 0,
      updated_at: null,
      can_manage: false,
    });
    expect(limits).toMatchObject({ dailyLimitUsd: null, revision: 0, canManage: false });

    const member = {
      member_id: "00000000-0000-4000-8000-000000000002",
      name: "Ada",
      active: true,
      bots: 1,
      model_calls: 2,
      input_tokens: axis(10, 2, 0),
      output_tokens: axis(4, 2, 0),
      cost_usd: axis(null, 0, 2),
    };
    const window = {
      window: "24h",
      since: "2026-12-19T12:00:00+00:00",
      totals: {
        members: 1,
        bots: 1,
        model_calls: 2,
        input_tokens: axis(10, 2, 0),
        output_tokens: axis(4, 2, 0),
        cost_usd: axis(null, 0, 2),
      },
      members: [member],
      members_has_more: false,
    };
    const view = workspaceBotSpendSchema.parse({
      as_of: "2026-12-20T12:00:00+00:00",
      windows: [window],
    });
    expect(view.windows[0]!.members[0]).toMatchObject({ name: "Ada", modelCalls: 2 });
    expect(
      workspaceBotSpendSchema.safeParse({
        as_of: "2026-12-20T12:00:00+00:00",
        windows: [{ ...window, members: [{ ...member, bot_name: "Secret" }] }],
      }).success,
    ).toBe(false);
  });

  it("accepts whole cents within the bounds only", () => {
    expect(botSpendLimitUsdIsValid(0.01)).toBe(true);
    expect(botSpendLimitUsdIsValid(12.34)).toBe(true);
    expect(botSpendLimitUsdIsValid(10_000)).toBe(true);
    expect(botSpendLimitUsdIsValid(0)).toBe(false);
    expect(botSpendLimitUsdIsValid(0.005)).toBe(false);
    expect(botSpendLimitUsdIsValid(1.234)).toBe(false);
    expect(botSpendLimitUsdIsValid(10_000.01)).toBe(false);
    expect(botSpendLimitUsdIsValid(Number.NaN)).toBe(false);
  });
});
