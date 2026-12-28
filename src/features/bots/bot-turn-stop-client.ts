"use client";

import {
  botStopErrorFromResponse,
  botTurnStopApiPath,
  type BotStopErrorCode,
  type BotStopResult,
} from "./bot-settings-contracts";

/**
 * `POST /api/bots/<botId>/turns/<turnId>/stop`: stops that turn and every
 * queued or running turn of the bot before it. Safe to repeat: a turn that
 * already ended answers `status: "finished"` with how it ended. Dispatch
 * `stop-succeeded` with `botStopResultTurns(value)` so the thread stops
 * showing the bot as working at once.
 */
export async function stopBotTurnFromClient(
  botId: string,
  turnId: string,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: true; value: BotStopResult } | { ok: false; error: BotStopErrorCode }> {
  try {
    const response = await fetcher(botTurnStopApiPath(botId, turnId), {
      body: "{}",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, error: botStopErrorFromResponse(response.status, body) };
    const result = body as BotStopResult | null;
    // The answer was cut off. Stop is safe to repeat, so offer it again.
    if (result?.status !== "stopped" && result?.status !== "finished") {
      return { ok: false, error: "network" };
    }
    return { ok: true, value: result };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** The turns a stop answer changes in the thread: the ones it stopped, or the one that had ended. */
export function botStopResultTurns(result: BotStopResult) {
  return result.status === "stopped" ? result.turns : [result.turn];
}
