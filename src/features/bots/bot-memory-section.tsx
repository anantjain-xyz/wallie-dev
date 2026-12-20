"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import { useOptionalLiveRegion } from "@/components/ui/live-region";

import {
  botNotesApiPath,
  botNotesErrorFromResponse,
  deleteBotNote,
  type BotNotesPayload,
} from "./bot-memory-contracts";
import { BotMemoryPanel } from "./bot-memory-panel";
import { botMemoryReducer, initialBotMemoryState } from "./bot-memory-state";

/**
 * The Memory section of the bot's settings dialog. Reads the notes each time
 * the dialog opens (it mounts with the dialog's content) and deletes one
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
      const response = await fetch(botNotesApiPath(botId), {
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        dispatch({ type: "load-failed", error: botNotesErrorFromResponse(response.status, body) });
        return;
      }
      dispatch({ type: "loaded", payload: body as BotNotesPayload });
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

  async function remove(noteId: string) {
    if (stateRef.current.deletes[noteId]?.phase === "deleting") return;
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
      onReload={() => void load()}
      state={state}
    />
  );
}
