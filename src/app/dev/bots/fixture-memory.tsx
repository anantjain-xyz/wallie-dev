"use client";

import { useReducer } from "react";

import type { BotNotesPayload } from "@/features/bots/bot-memory-contracts";
import { BotMemoryPanel } from "@/features/bots/bot-memory-panel";
import {
  botMemoryReducer,
  initialBotMemoryState,
  type BotMemoryAction,
} from "@/features/bots/bot-memory-state";

/**
 * The settings dialog's Memory section over fixture data, laid out as the
 * dialog shows it. `then` replays actions after loading; a confirmed delete
 * stays "Deleting…": there is no server behind the fixture.
 */
export function FixtureMemory({
  payload,
  then = [],
}: {
  /** Null shows the section still loading. */
  payload: BotNotesPayload | null;
  then?: BotMemoryAction[];
}) {
  const [state, dispatch] = useReducer(botMemoryReducer, null, () =>
    [...(payload ? [{ type: "loaded", payload } as const] : []), ...then].reduce(
      botMemoryReducer,
      initialBotMemoryState,
    ),
  );
  return (
    <div className="mx-auto w-full max-w-[40rem] rounded-content border border-border bg-sheet p-5 shadow-sm">
      <BotMemoryPanel
        botName="Wallie"
        initialNow="2026-12-19T16:00:00.000Z"
        onAskDelete={(noteId) => dispatch({ type: "delete-asked", noteId })}
        onCancelDelete={(noteId) => dispatch({ type: "delete-cancelled", noteId })}
        onConfirmDelete={(noteId) => dispatch({ type: "delete-started", noteId })}
        onReload={() => dispatch({ type: "load-started" })}
        state={state}
      />
    </div>
  );
}
