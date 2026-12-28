"use client";

import { useReducer, useState } from "react";

import { useOptionalLiveRegion } from "@/components/ui/live-region";

import {
  botNotesApiPath,
  botMemoryErrorFromResponse,
  deleteBotNote,
  type BotMemoryErrorCode,
  type BotNotesPayload,
} from "./bot-memory-contracts";
import { BotMemoryPanel } from "./bot-memory-panel";
import { useBotDetailsLoad } from "./use-bot-details-load";
import { botMemoryReducer, initialBotMemoryState } from "./bot-memory-state";

/**
 * The Memory section of the bot's Details panel. Reads the notes when it
 * mounts, the first time its tab shows after the panel opens, and deletes one
 * through `delete_bot_note`, which also tells the thread.
 */
export function BotMemorySection({
  botId,
  botName,
  className,
}: {
  botId: string;
  botName: string;
  className?: string;
}) {
  const [state, dispatch] = useReducer(botMemoryReducer, initialBotMemoryState);
  const [initialNow] = useState(() => new Date().toISOString());
  const { announce } = useOptionalLiveRegion();

  const load = useBotDetailsLoad<BotNotesPayload, BotMemoryErrorCode>({
    path: botNotesApiPath(botId),
    errorFromResponse: botMemoryErrorFromResponse,
    onStarted: () => dispatch({ type: "load-started" }),
    onLoaded: (payload) => dispatch({ type: "loaded", payload }),
    onFailed: (error) => dispatch({ type: "load-failed", error }),
  });

  async function remove(noteId: string) {
    if (state.deletes[noteId]?.phase === "deleting") return;
    dispatch({ type: "delete-started", noteId });
    const deleted = await deleteBotNote(botId, noteId);
    if (!deleted.ok) {
      dispatch({ type: "delete-failed", noteId, error: deleted.error });
      announce("Couldn’t delete the note.");
      return;
    }
    dispatch({ type: "delete-succeeded", noteId });
    announce(
      deleted.result.status === "forgotten"
        ? `Note deleted. ${botName} no longer remembers it.`
        : `${botName} had already forgotten that note.`,
    );
  }

  return (
    <BotMemoryPanel
      botName={botName}
      className={className}
      initialNow={initialNow}
      onAskDelete={(noteId) => dispatch({ type: "delete-asked", noteId })}
      onCancelDelete={(noteId) => dispatch({ type: "delete-cancelled", noteId })}
      onConfirmDelete={(noteId) => void remove(noteId)}
      onReload={load}
      state={state}
    />
  );
}
