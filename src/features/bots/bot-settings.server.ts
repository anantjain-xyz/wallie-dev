import "server-only";

import { z } from "zod";

import { botMemberSpendSchema, botSpendAxisSchema } from "@/lib/bots/spend-contracts";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

import {
  BOT_RETRY_REFUSALS,
  type BotSettingsPayload,
  type BotUsageSummary,
} from "./bot-settings-contracts";
import type { BotTurnView } from "./bot-thread-contracts";

type RlsClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const count = z.number().int().nonnegative();
const axisSchema = botSpendAxisSchema;
const instant = z.string().datetime({ offset: true });

const usageSchema = z
  .object({
    as_of: instant,
    windows: z
      .array(
        z.object({
          window: z.enum(["24h", "7d", "30d"]),
          since: instant,
          turns: z.object({
            finished: count,
            succeeded: count,
            failed: count,
            canceled: count,
          }),
          model_calls: count,
          input_tokens: axisSchema,
          output_tokens: axisSchema,
          cost_usd: axisSchema,
        }),
      )
      .max(3),
    active_turns: count,
    latest_answer: z.object({ at: instant, model: z.string().max(200).nullable() }).nullable(),
  })
  .transform(
    (usage): BotUsageSummary => ({
      asOf: usage.as_of,
      windows: usage.windows.map((window) => ({
        window: window.window,
        since: window.since,
        turns: window.turns,
        modelCalls: window.model_calls,
        inputTokens: window.input_tokens,
        outputTokens: window.output_tokens,
        costUsd: window.cost_usd,
      })),
      activeTurns: usage.active_turns,
      latestAnswer: usage.latest_answer,
    }),
  );

export class BotSettingsReadError extends Error {}

/**
 * The owner's instructions, usage and spend against the workspace's limits
 * through RLS. Null when the viewer cannot read the bot (it is not theirs, or
 * it is gone).
 */
export async function readBotSettings(
  supabase: RlsClient,
  botId: string,
): Promise<BotSettingsPayload | null> {
  const [bot, usage, spend] = await Promise.all([
    supabase
      .from("bots")
      .select("id, instructions_md, instructions_revision")
      .eq("id", botId)
      .maybeSingle(),
    supabase.rpc("get_bot_usage", { p_bot_id: botId }),
    supabase.rpc("get_my_bot_spend", { p_bot_id: botId }),
  ]);
  if (bot.error) throw new BotSettingsReadError("Could not read the bot.");
  if (!bot.data || usage.error?.code === "42501" || spend.error?.code === "42501") return null;
  if (usage.error) throw new BotSettingsReadError("Could not read the bot's usage.");
  if (spend.error) throw new BotSettingsReadError("Could not read the bot spend.");
  const parsed = usageSchema.safeParse(usage.data);
  if (!parsed.success) throw new BotSettingsReadError("The bot's usage was malformed.");
  const parsedSpend = botMemberSpendSchema.safeParse(spend.data);
  if (!parsedSpend.success) throw new BotSettingsReadError("The bot spend was malformed.");
  return {
    instructions: bot.data.instructions_md,
    instructionsRevision: bot.data.instructions_revision,
    usage: parsed.data,
    spend: parsedSpend.data,
  };
}

const retryTurnSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["queued", "running", "succeeded", "failed", "canceled"]),
  retry_of_turn_id: z.string().uuid(),
  queued_at: instant,
  updated_at: instant,
});

export const botRetryResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("queued"), replayed: z.boolean(), turn: retryTurnSchema }),
  z.object({
    status: z.literal("refused"),
    reason: z.enum(BOT_RETRY_REFUSALS),
  }),
]);

/** The queued retry as the thread shows a turn. */
export function serializeRetryTurn(turn: z.infer<typeof retryTurnSchema>): BotTurnView {
  return {
    id: turn.id,
    status: turn.status,
    errorCode: null,
    errorDetail: null,
    queuedAt: turn.queued_at,
    retryOfTurnId: turn.retry_of_turn_id,
    updatedAt: turn.updated_at,
  };
}

const stoppedTurnSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["queued", "running", "succeeded", "failed", "canceled"]),
  error_code: z.string().nullable(),
  error_detail: z.string().nullable(),
  queued_at: instant,
  retry_of_turn_id: z.string().uuid().nullable(),
  brief_of_message_id: z.string().uuid().nullable(),
  updated_at: instant,
});

/** What `stop_bot_turn` answers. */
export const botStopResultSchema = z.union([
  z.object({
    status: z.enum(["stopped", "finished"]),
    turn: stoppedTurnSchema,
    turns: z.array(stoppedTurnSchema),
  }),
  z.object({ status: z.literal("refused"), reason: z.literal("not_found") }),
]);

/** A turn `stop_bot_turn` reported, as the thread shows a turn. */
export function serializeStoppedTurn(turn: z.infer<typeof stoppedTurnSchema>): BotTurnView {
  return {
    id: turn.id,
    status: turn.status,
    errorCode: turn.error_code,
    errorDetail: turn.error_detail,
    queuedAt: turn.queued_at,
    retryOfTurnId: turn.retry_of_turn_id,
    briefOfMessageId: turn.brief_of_message_id,
    updatedAt: turn.updated_at,
  };
}
