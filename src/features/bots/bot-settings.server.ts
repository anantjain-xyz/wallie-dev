import "server-only";

import { z } from "zod";

import type { createSupabaseServerClient } from "@/lib/supabase/server";

import type { BotSettingsPayload, BotUsageAxis, BotUsageSummary } from "./bot-settings-contracts";
import type { BotTurnView } from "./bot-thread-contracts";

type RlsClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const count = z.number().int().nonnegative();
// A sum is a JSON number from Postgres numeric; null when nothing recorded it.
const axisSchema = z
  .object({
    sum: z.number().nonnegative().nullable(),
    recorded_turns: count,
    not_recorded_turns: count,
  })
  .transform(
    (axis): BotUsageAxis => ({
      sum: axis.sum,
      recordedTurns: axis.recorded_turns,
      notRecordedTurns: axis.not_recorded_turns,
    }),
  );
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
        inputTokens: window.input_tokens,
        outputTokens: window.output_tokens,
        costUsd: window.cost_usd,
      })),
      activeTurns: usage.active_turns,
      latestAnswer: usage.latest_answer,
    }),
  );

/** Reads `get_bot_usage`'s answer; throws on a shape this build does not know. */
export function parseBotUsage(raw: unknown): BotUsageSummary {
  return usageSchema.parse(raw);
}

export class BotSettingsReadError extends Error {}

/**
 * The owner's instructions and usage through RLS. Null when the viewer cannot
 * read the bot (it is not theirs, or it is gone).
 */
export async function readBotSettings(
  supabase: RlsClient,
  botId: string,
): Promise<BotSettingsPayload | null> {
  const [bot, usage] = await Promise.all([
    supabase
      .from("bots")
      .select("id, instructions_md, instructions_revision")
      .eq("id", botId)
      .maybeSingle(),
    supabase.rpc("get_bot_usage", { p_bot_id: botId }),
  ]);
  if (bot.error) throw new BotSettingsReadError("Could not read the bot.");
  if (!bot.data || usage.error?.code === "42501") return null;
  if (usage.error) throw new BotSettingsReadError("Could not read the bot's usage.");
  const parsed = usageSchema.safeParse(usage.data);
  if (!parsed.success) throw new BotSettingsReadError("The bot's usage was malformed.");
  return {
    instructions: bot.data.instructions_md,
    instructionsRevision: bot.data.instructions_revision,
    usage: parsed.data,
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
    reason: z.enum([
      "not_found",
      "not_failed",
      "not_retryable",
      "already_retried",
      "not_newest",
      "nothing_to_answer",
      "newer_message",
      "turn_active",
    ]),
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
