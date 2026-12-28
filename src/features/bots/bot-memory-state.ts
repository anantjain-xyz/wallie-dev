import type { BotMemoryErrorCode, BotNotesPayload, BotNoteView } from "./bot-memory-contracts";

/** One note's delete control: asking to confirm, deleting, or failed. */
export type BotNoteDeleteLocal =
  | { phase: "confirming" }
  | { phase: "deleting" }
  | { phase: "failed"; error: BotMemoryErrorCode };

/** The Memory section of the settings dialog. */
export type BotMemoryState = {
  load: "loading" | "loaded" | "failed";
  loadError: BotMemoryErrorCode | null;
  /** Newest first, as the route answers. */
  notes: BotNoteView[];
  limit: number;
  deletes: Record<string, BotNoteDeleteLocal>;
};

export type BotMemoryAction =
  | { type: "load-started" }
  | { type: "loaded"; payload: BotNotesPayload }
  | { type: "load-failed"; error: BotMemoryErrorCode }
  | { type: "delete-asked"; noteId: string }
  | { type: "delete-cancelled"; noteId: string }
  | { type: "delete-started"; noteId: string }
  /** Gone either way: deleted now, or already forgotten. */
  | { type: "delete-succeeded"; noteId: string }
  | { type: "delete-failed"; noteId: string; error: BotMemoryErrorCode };

export const initialBotMemoryState: BotMemoryState = {
  load: "loading",
  loadError: null,
  notes: [],
  limit: 0,
  deletes: {},
};

function withDelete(state: BotMemoryState, noteId: string, local: BotNoteDeleteLocal | null) {
  const deletes = { ...state.deletes };
  if (local) deletes[noteId] = local;
  else delete deletes[noteId];
  return { ...state, deletes };
}

export function botMemoryReducer(state: BotMemoryState, action: BotMemoryAction): BotMemoryState {
  switch (action.type) {
    case "load-started":
      // A reload keeps the list on screen; only a first load shows loading.
      return state.load === "loaded" ? state : { ...state, load: "loading", loadError: null };
    case "loaded": {
      const ids = new Set(action.payload.notes.map(({ id }) => id));
      // Keep a delete in flight or a failure for notes still listed.
      const deletes = Object.fromEntries(
        Object.entries(state.deletes).filter(
          ([id, local]) => ids.has(id) && local.phase !== "confirming",
        ),
      );
      return {
        load: "loaded",
        loadError: null,
        notes: action.payload.notes,
        limit: action.payload.limit,
        deletes,
      };
    }
    case "load-failed":
      return state.load === "loaded"
        ? state
        : { ...state, load: "failed", loadError: action.error };
    case "delete-asked":
      return state.deletes[action.noteId]?.phase === "deleting"
        ? state
        : withDelete(state, action.noteId, { phase: "confirming" });
    case "delete-cancelled":
      return state.deletes[action.noteId]?.phase === "deleting"
        ? state
        : withDelete(state, action.noteId, null);
    case "delete-started":
      return withDelete(state, action.noteId, { phase: "deleting" });
    case "delete-succeeded": {
      const next = withDelete(state, action.noteId, null);
      return { ...next, notes: state.notes.filter(({ id }) => id !== action.noteId) };
    }
    case "delete-failed":
      return withDelete(state, action.noteId, { phase: "failed", error: action.error });
  }
}
