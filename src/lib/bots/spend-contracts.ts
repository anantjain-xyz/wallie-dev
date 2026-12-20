import { z } from "zod";

/**
 * Spend controls for bot inference (docs/architecture/bots.md, "Spend").
 * Every model call a bot turn makes is a row of the usage ledger
 * (`bot_model_calls`), begun before the request and completed with the
 * response's usage. A workspace owner or admin can set a dollar limit per
 * member per rolling 24 hours (unset by default) and a model-call cap per
 * member per rolling 24 hours (always on). `begin_bot_model_call` enforces
 * both under the turn's lease.
 *
 * Mirrors `internal.bot_spend_bounds()`; supabase/tests/bot_spend.sql and
 * spend-contracts.test.ts pin both.
 */
export const BOT_SPEND_LIMITS = {
  /** Model calls per member per rolling 24 hours when no owner changed it. */
  defaultDailyModelCalls: 2_000,
  maxDailyModelCalls: 100_000,
  /** A dollar limit is whole cents between these. */
  minDailyLimitUsd: 0.01,
  maxDailyLimitUsd: 10_000,
} as const;

/** The ledger's rolling window for both limits, in milliseconds. */
export const BOT_SPEND_WINDOW_MS = 24 * 60 * 60 * 1000;

const count = z.number().int().nonnegative();
const instant = z.string().datetime({ offset: true });
// A sum is a JSON number from Postgres numeric; null when no call recorded it.
const sum = z.number().nonnegative().nullable();

/**
 * One usage axis over a set of model calls. `sum` covers the calls that
 * recorded it and is null when none did; a call that did not record it is
 * unknown, never zero.
 */
export type BotSpendAxis = {
  sum: number | null;
  recordedCalls: number;
  notRecordedCalls: number;
};

export const botSpendAxisSchema = z
  .object({ sum, recorded_calls: count, not_recorded_calls: count })
  .strict()
  .transform(
    (axis): BotSpendAxis => ({
      sum: axis.sum,
      recordedCalls: axis.recorded_calls,
      notRecordedCalls: axis.not_recorded_calls,
    }),
  );

/** A member's last 24 hours across all their bots in the workspace, against the limits. */
export type BotMemberSpend = {
  asOf: string;
  since: string;
  limits: {
    /** Null: no dollar limit. */
    dailyLimitUsd: number | null;
    dailyModelCalls: number;
    defaultDailyModelCalls: number;
  };
  /** Bots of the member that made calls in the window. */
  bots: number;
  modelCalls: number;
  inputTokens: BotSpendAxis;
  outputTokens: BotSpendAxis;
  costUsd: BotSpendAxis;
  spendLimitReached: boolean;
  callLimitReached: boolean;
  /** When the oldest spend ages out far enough to allow a call again; null when not reached. */
  spendRetryAt: string | null;
  callsRetryAt: string | null;
};

/** `get_my_bot_spend`, and the `spend` of a refusal from `begin_bot_model_call`. */
export const botMemberSpendSchema = z
  .object({
    as_of: instant,
    since: instant,
    limits: z.object({
      daily_limit_usd: z.number().positive().nullable(),
      daily_model_calls: z.number().int().positive(),
      default_daily_model_calls: z.number().int().positive(),
    }),
    bots: count,
    model_calls: count,
    input_tokens: botSpendAxisSchema,
    output_tokens: botSpendAxisSchema,
    cost_usd: botSpendAxisSchema,
    spend_limit_reached: z.boolean(),
    call_limit_reached: z.boolean(),
    spend_retry_at: instant.nullable(),
    calls_retry_at: instant.nullable(),
  })
  .transform(
    (report): BotMemberSpend => ({
      asOf: report.as_of,
      since: report.since,
      limits: {
        dailyLimitUsd: report.limits.daily_limit_usd,
        dailyModelCalls: report.limits.daily_model_calls,
        defaultDailyModelCalls: report.limits.default_daily_model_calls,
      },
      bots: report.bots,
      modelCalls: report.model_calls,
      inputTokens: report.input_tokens,
      outputTokens: report.output_tokens,
      costUsd: report.cost_usd,
      spendLimitReached: report.spend_limit_reached,
      callLimitReached: report.call_limit_reached,
      spendRetryAt: report.spend_retry_at,
      callsRetryAt: report.calls_retry_at,
    }),
  );

/** Why `begin_bot_model_call` refused a call. Not retryable with Try again. */
export const BOT_SPEND_REFUSAL_CODES = [
  "bot_spend_limit_reached",
  "bot_call_limit_reached",
] as const;
export type BotSpendRefusalCode = (typeof BOT_SPEND_REFUSAL_CODES)[number];

/** `begin_bot_model_call`: the call may go ahead (its ledger row exists), or the member is over a limit. */
export const botModelCallBeginSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("allowed"), replayed: z.boolean(), call_id: z.string().uuid() }),
  z.object({
    status: z.literal("refused"),
    code: z.enum(BOT_SPEND_REFUSAL_CODES),
    retry_at: instant.nullable(),
    spend: botMemberSpendSchema,
  }),
]);

/** The workspace's limits, as `get_workspace_bot_spend_limits` reads them for any member. */
export type WorkspaceBotSpendLimits = {
  dailyLimitUsd: number | null;
  dailyModelCalls: number;
  defaultDailyModelCalls: number;
  bounds: { minDailyLimitUsd: number; maxDailyLimitUsd: number; maxDailyModelCalls: number };
  /** 0 when never saved; the next save passes it as `expectedRevision`. */
  revision: number;
  updatedAt: string | null;
  /** Whether the viewer is an owner or admin, who can change the limits. */
  canManage: boolean;
};

export const workspaceBotSpendLimitsSchema = z
  .object({
    daily_limit_usd: z.number().positive().nullable(),
    daily_model_calls: z.number().int().positive(),
    default_daily_model_calls: z.number().int().positive(),
    bounds: z.object({
      min_daily_limit_usd: z.number().positive(),
      max_daily_limit_usd: z.number().positive(),
      max_daily_model_calls: z.number().int().positive(),
    }),
    revision: count,
    updated_at: instant.nullable(),
    can_manage: z.boolean(),
  })
  .transform(
    (limits): WorkspaceBotSpendLimits => ({
      dailyLimitUsd: limits.daily_limit_usd,
      dailyModelCalls: limits.daily_model_calls,
      defaultDailyModelCalls: limits.default_daily_model_calls,
      bounds: {
        minDailyLimitUsd: limits.bounds.min_daily_limit_usd,
        maxDailyLimitUsd: limits.bounds.max_daily_limit_usd,
        maxDailyModelCalls: limits.bounds.max_daily_model_calls,
      },
      revision: limits.revision,
      updatedAt: limits.updated_at,
      canManage: limits.can_manage,
    }),
  );

export type WorkspaceBotSpendWindowName = "24h" | "7d" | "30d";

/** One member's amounts in a window: no bot names, ids or content. */
export type WorkspaceBotSpendMember = {
  memberId: string;
  /** Null when the member has no name or username. */
  name: string | null;
  active: boolean;
  bots: number;
  modelCalls: number;
  inputTokens: BotSpendAxis;
  outputTokens: BotSpendAxis;
  costUsd: BotSpendAxis;
};

export type WorkspaceBotSpendWindow = {
  window: WorkspaceBotSpendWindowName;
  since: string;
  totals: {
    members: number;
    bots: number;
    modelCalls: number;
    inputTokens: BotSpendAxis;
    outputTokens: BotSpendAxis;
    costUsd: BotSpendAxis;
  };
  /** At most 100, highest cost first. */
  members: WorkspaceBotSpendMember[];
  membersHasMore: boolean;
};

export type WorkspaceBotSpend = { asOf: string; windows: WorkspaceBotSpendWindow[] };

const spendMemberSchema = z
  .object({
    member_id: z.string().uuid(),
    name: z.string().max(200).nullable(),
    active: z.boolean(),
    bots: count,
    model_calls: count,
    input_tokens: botSpendAxisSchema,
    output_tokens: botSpendAxisSchema,
    cost_usd: botSpendAxisSchema,
  })
  .strict()
  .transform(
    (member): WorkspaceBotSpendMember => ({
      memberId: member.member_id,
      name: member.name,
      active: member.active,
      bots: member.bots,
      modelCalls: member.model_calls,
      inputTokens: member.input_tokens,
      outputTokens: member.output_tokens,
      costUsd: member.cost_usd,
    }),
  );

/** `get_workspace_bot_spend`, for owners and admins only. */
export const workspaceBotSpendSchema = z
  .object({
    as_of: instant,
    windows: z
      .array(
        z
          .object({
            window: z.enum(["24h", "7d", "30d"]),
            since: instant,
            totals: z
              .object({
                members: count,
                bots: count,
                model_calls: count,
                input_tokens: botSpendAxisSchema,
                output_tokens: botSpendAxisSchema,
                cost_usd: botSpendAxisSchema,
              })
              .strict(),
            members: z.array(spendMemberSchema).max(100),
            members_has_more: z.boolean(),
          })
          .strict(),
      )
      .max(3),
  })
  .transform(
    (view): WorkspaceBotSpend => ({
      asOf: view.as_of,
      windows: view.windows.map((window) => ({
        window: window.window,
        since: window.since,
        totals: {
          members: window.totals.members,
          bots: window.totals.bots,
          modelCalls: window.totals.model_calls,
          inputTokens: window.totals.input_tokens,
          outputTokens: window.totals.output_tokens,
          costUsd: window.totals.cost_usd,
        },
        members: window.members,
        membersHasMore: window.members_has_more,
      })),
    }),
  );

/** Whether a dollar amount is whole cents within the bounds, as the RPC accepts it. */
export function botSpendLimitUsdIsValid(value: number) {
  return (
    Number.isFinite(value) &&
    value >= BOT_SPEND_LIMITS.minDailyLimitUsd &&
    value <= BOT_SPEND_LIMITS.maxDailyLimitUsd &&
    Math.abs(Math.round(value * 100) - value * 100) < 1e-6
  );
}
