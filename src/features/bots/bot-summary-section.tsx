"use client";

import { useReducer, useState } from "react";

import { useOptionalLiveRegion } from "@/components/ui/live-region";

import { botMemoryErrorFromResponse, type BotMemoryErrorCode } from "./bot-memory-contracts";
import {
  botThreadSummaryApiPath,
  clearBotThreadSummary,
  type BotThreadSummaryPayload,
} from "./bot-summary-contracts";
import { BotSummaryPanel } from "./bot-summary-panel";
import { useBotDetailsLoad } from "./use-bot-details-load";
import { botThreadSummaryReducer, initialBotThreadSummaryState } from "./bot-summary-state";

/**
 * The Summary section of the bot's Details panel. Reads the summary when it
 * mounts, the first time its tab shows after the panel opens, and clears it
 * through `clear_bot_thread_summary`.
 */
export function BotSummarySection({
  botId,
  botName,
  className,
}: {
  botId: string;
  botName: string;
  className?: string;
}) {
  const [state, dispatch] = useReducer(botThreadSummaryReducer, initialBotThreadSummaryState);
  const [initialNow] = useState(() => new Date().toISOString());
  const { announce } = useOptionalLiveRegion();

  const load = useBotDetailsLoad<BotThreadSummaryPayload, BotMemoryErrorCode>({
    path: botThreadSummaryApiPath(botId),
    errorFromResponse: botMemoryErrorFromResponse,
    onStarted: () => dispatch({ type: "load-started" }),
    onLoaded: (payload) => dispatch({ type: "loaded", payload }),
    onFailed: (error) => dispatch({ type: "load-failed", error }),
  });

  async function clear() {
    if (state.clear.phase === "clearing") return;
    dispatch({ type: "clear-started" });
    const cleared = await clearBotThreadSummary(botId);
    if (!cleared.ok) {
      dispatch({ type: "clear-failed", error: cleared.error });
      announce("Couldn’t clear the summary.");
      return;
    }
    dispatch({ type: "clear-succeeded" });
    announce(`Summary cleared. Older messages are still in the conversation with ${botName}.`);
  }

  return (
    <BotSummaryPanel
      botName={botName}
      className={className}
      initialNow={initialNow}
      onAskClear={() => dispatch({ type: "clear-asked" })}
      onCancelClear={() => dispatch({ type: "clear-cancelled" })}
      onConfirmClear={() => void clear()}
      onReload={load}
      state={state}
    />
  );
}
