import type {
  BotThreadSummaryErrorCode,
  BotThreadSummaryPayload,
  BotThreadSummaryView,
} from "./bot-summary-contracts";

/** The Clear control: asking to confirm, clearing, done, or failed. */
export type BotThreadSummaryClear =
  | { phase: "idle" }
  | { phase: "confirming" }
  | { phase: "clearing" }
  | { phase: "cleared" }
  | { phase: "failed"; error: BotThreadSummaryErrorCode };

/** The Summary section of the settings dialog. */
export type BotThreadSummaryState = {
  load: "loading" | "loaded" | "failed";
  loadError: BotThreadSummaryErrorCode | null;
  summary: BotThreadSummaryView | null;
  clear: BotThreadSummaryClear;
};

export type BotThreadSummaryAction =
  | { type: "load-started" }
  | { type: "loaded"; payload: BotThreadSummaryPayload }
  | { type: "load-failed"; error: BotThreadSummaryErrorCode }
  | { type: "clear-asked" }
  | { type: "clear-cancelled" }
  | { type: "clear-started" }
  /** Gone either way: cleared now, or already clear. */
  | { type: "clear-succeeded" }
  | { type: "clear-failed"; error: BotThreadSummaryErrorCode };

export const initialBotThreadSummaryState: BotThreadSummaryState = {
  load: "loading",
  loadError: null,
  summary: null,
  clear: { phase: "idle" },
};

export function botThreadSummaryReducer(
  state: BotThreadSummaryState,
  action: BotThreadSummaryAction,
): BotThreadSummaryState {
  switch (action.type) {
    case "load-started":
      // A reload keeps the summary on screen; only a first load shows loading.
      return state.load === "loaded" ? state : { ...state, load: "loading", loadError: null };
    case "loaded":
      return {
        load: "loaded",
        loadError: null,
        summary: action.payload.summary,
        // A clear in flight stays; a finished one stays said until a new summary arrives.
        clear:
          state.clear.phase === "clearing" ||
          (state.clear.phase === "cleared" && action.payload.summary === null)
            ? state.clear
            : { phase: "idle" },
      };
    case "load-failed":
      return state.load === "loaded"
        ? state
        : { ...state, load: "failed", loadError: action.error };
    case "clear-asked":
      return state.clear.phase === "clearing"
        ? state
        : { ...state, clear: { phase: "confirming" } };
    case "clear-cancelled":
      return state.clear.phase === "clearing" ? state : { ...state, clear: { phase: "idle" } };
    case "clear-started":
      return { ...state, clear: { phase: "clearing" } };
    case "clear-succeeded":
      return { ...state, summary: null, clear: { phase: "cleared" } };
    case "clear-failed":
      return { ...state, clear: { phase: "failed", error: action.error } };
  }
}
