"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import { useOptionalLiveRegion } from "@/components/ui/live-region";

import {
  botThreadSummaryApiPath,
  botThreadSummaryErrorFromResponse,
  clearBotThreadSummary,
  type BotThreadSummaryPayload,
} from "./bot-summary-contracts";
import { BotSummaryPanel } from "./bot-summary-panel";
import { botThreadSummaryReducer, initialBotThreadSummaryState } from "./bot-summary-state";

/**
 * The Summary section of the bot's settings dialog. Reads the summary each
 * time the dialog opens (it mounts with the dialog's content) and clears it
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
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const [initialNow] = useState(() => new Date().toISOString());
  const { announce } = useOptionalLiveRegion();
  const loadRef = useRef<AbortController | null>(null);

  async function load() {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    dispatch({ type: "load-started" });
    try {
      const response = await fetch(botThreadSummaryApiPath(botId), {
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        dispatch({
          type: "load-failed",
          error: botThreadSummaryErrorFromResponse(response.status, body),
        });
        return;
      }
      dispatch({ type: "loaded", payload: body as BotThreadSummaryPayload });
    } catch {
      if (!controller.signal.aborted) dispatch({ type: "load-failed", error: "network" });
    }
  }

  const loadOnMount = useRef(load);
  useEffect(() => {
    loadOnMount.current = load;
  });
  useEffect(() => {
    void loadOnMount.current();
    return () => loadRef.current?.abort();
  }, []);

  async function clear() {
    if (stateRef.current.clear.phase === "clearing") return;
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
      onReload={() => void load()}
      state={state}
    />
  );
}
