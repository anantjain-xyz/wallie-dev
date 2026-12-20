import {
  BOT_INSTRUCTIONS_MAX_CHARACTERS,
  botInstructionsLength,
  normalizeBotInstructions,
  type BotInstructionsProblem,
  type BotInstructionsSaved,
  type BotSettingsErrorCode,
  type BotSettingsPayload,
  type BotUsageAxis,
  type BotUsageWindow,
  type BotUsageWindowName,
} from "./bot-settings-contracts";

/**
 * The bot settings dialog as pure state: the instructions form and the usage
 * block it reads with them. The container only fetches and dispatches.
 */
export type BotSettingsState = {
  load: "loading" | "ready" | "failed";
  loadError: BotSettingsErrorCode | null;
  /** What the server stores; the draft is compared with it. */
  saved: { instructions: string; revision: number } | null;
  draft: string;
  saving: boolean;
  saveError: BotSettingsErrorCode | null;
  /** Set by a save until the next edit, so the form can say it was saved. */
  justSaved: boolean;
  usage: BotSettingsPayload["usage"] | null;
  spend: BotSettingsPayload["spend"] | null;
};

export type BotSettingsAction =
  | { type: "load-started" }
  | { type: "loaded"; payload: BotSettingsPayload }
  | { type: "load-failed"; error: BotSettingsErrorCode }
  | { type: "edited"; text: string }
  | { type: "cancelled" }
  | { type: "save-started" }
  | { type: "save-succeeded"; saved: BotInstructionsSaved }
  | { type: "save-failed"; error: BotSettingsErrorCode };

export const initialBotSettingsState: BotSettingsState = {
  load: "loading",
  loadError: null,
  saved: null,
  draft: "",
  saving: false,
  saveError: null,
  justSaved: false,
  usage: null,
  spend: null,
};

export function botSettingsReducer(
  state: BotSettingsState,
  action: BotSettingsAction,
): BotSettingsState {
  switch (action.type) {
    case "load-started":
      return { ...state, load: state.saved ? "ready" : "loading", loadError: null };
    case "loaded": {
      const saved = {
        instructions: action.payload.instructions,
        revision: action.payload.instructionsRevision,
      };
      // A reload replaces the text only when nothing is being edited (or after
      // a stale save, where the member asked for the saved text).
      const replace = !state.saved || !botSettingsDirty(state) || state.saveError === "stale";
      if (!replace && state.saved && state.saved.revision !== saved.revision) {
        // The stored text changed under a draft. The draft stays tied to the
        // revision it was written from, so saving it is refused as stale
        // instead of overwriting the newer text; say so now.
        return {
          ...state,
          load: "ready",
          loadError: null,
          saveError: "stale",
          usage: action.payload.usage,
          spend: action.payload.spend,
        };
      }
      return {
        ...state,
        load: "ready",
        loadError: null,
        saved,
        draft: replace ? saved.instructions : state.draft,
        saveError: replace ? null : state.saveError,
        usage: action.payload.usage,
        spend: action.payload.spend,
      };
    }
    case "load-failed":
      return { ...state, load: state.saved ? "ready" : "failed", loadError: action.error };
    case "edited":
      return { ...state, draft: action.text, justSaved: false, saveError: null };
    case "cancelled":
      return {
        ...state,
        draft: state.saved?.instructions ?? "",
        saveError: null,
        justSaved: false,
      };
    case "save-started":
      return { ...state, saving: true, saveError: null, justSaved: false };
    case "save-succeeded": {
      const saved = {
        instructions: action.saved.instructions,
        revision: action.saved.instructionsRevision,
      };
      return { ...state, saving: false, saved, draft: saved.instructions, justSaved: true };
    }
    case "save-failed":
      return { ...state, saving: false, saveError: action.error };
  }
}

/** Whether saving would change what is stored (the RPC trims and normalizes too). */
export function botSettingsDirty(state: Pick<BotSettingsState, "draft" | "saved">) {
  return normalizeBotInstructions(state.draft) !== (state.saved?.instructions ?? "");
}

/** Show the counter from 80% of the limit, so it never nags a short note. */
export const BOT_INSTRUCTIONS_COUNTER_FROM = Math.floor(BOT_INSTRUCTIONS_MAX_CHARACTERS * 0.8);

export type BotInstructionsCounter = {
  length: number;
  over: number;
  text: string;
} | null;

export function botInstructionsCounter(draft: string): BotInstructionsCounter {
  const length = botInstructionsLength(normalizeBotInstructions(draft));
  if (length < BOT_INSTRUCTIONS_COUNTER_FROM) return null;
  return {
    length,
    over: Math.max(0, length - BOT_INSTRUCTIONS_MAX_CHARACTERS),
    text: `${length.toLocaleString("en-US")} / ${BOT_INSTRUCTIONS_MAX_CHARACTERS.toLocaleString("en-US")}`,
  };
}

export function botInstructionsProblemCopy(problem: BotInstructionsProblem, draft: string) {
  if (problem === "control_characters") {
    return "Remove the hidden control characters (often pasted from another app). Tabs and line breaks are fine.";
  }
  const over =
    botInstructionsLength(normalizeBotInstructions(draft)) - BOT_INSTRUCTIONS_MAX_CHARACTERS;
  return `Shorten the instructions by ${over.toLocaleString("en-US")} character${over === 1 ? "" : "s"}.`;
}

export function botSettingsSaveErrorCopy(code: BotSettingsErrorCode, botName: string): string {
  switch (code) {
    case "stale":
      return "These instructions changed in another tab. Load the saved version, then make your edit again.";
    case "invalid_instructions":
      return "These instructions can’t be saved. Remove control characters and keep them under 20,000 characters.";
    case "archived":
      return `${botName} is archived, so its instructions can’t change.`;
    case "workspace_deleting":
      return "This workspace is being deleted, so nothing can be saved.";
    case "unauthenticated":
      return "Your sign-in expired. Reload the page to sign in again.";
    case "not_found":
      return `${botName} isn’t available anymore.`;
    case "rate_limited":
      return "Not saved: too many changes at once. Wait a moment, then save again.";
    case "network":
      return "Not saved. Check your connection and save again.";
    case "invalid_request":
    case "server":
      return "Not saved. Something went wrong on our side. Save again.";
  }
}

export function botSettingsLoadErrorCopy(code: BotSettingsErrorCode, botName: string): string {
  switch (code) {
    case "not_found":
      return `${botName}’s settings aren’t available.`;
    case "unauthenticated":
      return "Your sign-in expired. Reload the page to sign in again.";
    case "rate_limited":
      return "Too many requests. Wait a moment, then try again.";
    case "network":
      return "Couldn’t load the settings. Check your connection and try again.";
    default:
      return "Couldn’t load the settings. Something went wrong on our side.";
  }
}

export const BOT_USAGE_WINDOW_LABEL: Record<BotUsageWindowName, string> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};

export type BotUsageCell = {
  /** The figure, or "Not recorded" when no model call recorded it. Never a made-up zero. */
  value: string;
  /** How many model calls the figure covers, when not all of them recorded it. */
  coverage: string | null;
};

function plural(count: number, one: string, many: string) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/** One usage figure with what it covers. */
export function botUsageCell(axis: BotUsageAxis, format: (value: number) => string): BotUsageCell {
  const total = axis.recordedCalls + axis.notRecordedCalls;
  if (total === 0) return { value: "—", coverage: null };
  if (axis.sum === null) {
    return {
      value: "Not recorded",
      coverage: `None of ${plural(total, "model call", "model calls")} recorded it`,
    };
  }
  return {
    value: format(axis.sum),
    coverage:
      axis.notRecordedCalls === 0
        ? null
        : `From ${axis.recordedCalls.toLocaleString("en-US")} of ${plural(total, "model call", "model calls")}; ${axis.notRecordedCalls.toLocaleString("en-US")} not recorded`,
  };
}

/**
 * The one coverage line a window shows when every figure covers the same
 * model calls (the usual case: a provider reports all three or none); null when
 * each figure has to say it itself, or when there is nothing to qualify.
 */
export function botUsageWindowCoverage(window: BotUsageWindow): string | null {
  const axes = [window.inputTokens, window.outputTokens, window.costUsd];
  const [first] = axes;
  if (
    !first ||
    !axes.every(
      (axis) =>
        axis.recordedCalls === first.recordedCalls &&
        axis.notRecordedCalls === first.notRecordedCalls &&
        (axis.sum === null) === (first.sum === null),
    )
  ) {
    return null;
  }
  return botUsageCell(first, String).coverage;
}

export function formatBotTokens(value: number) {
  return value.toLocaleString("en-US");
}

/**
 * Cost in US dollars, with enough digits that a fraction of a cent is not
 * shown as zero. Below one dollar it keeps up to four decimals, so small
 * amounts in one column add up to the total shown under them.
 */
export function formatBotCost(value: number) {
  if (value === 0) return "$0.00";
  if (value < 0.01) {
    const text = value.toLocaleString("en-US", {
      maximumSignificantDigits: 2,
      maximumFractionDigits: 6,
    });
    return `$${text}`;
  }
  return `$${value.toLocaleString("en-US", {
    maximumFractionDigits: value < 1 ? 4 : 2,
    minimumFractionDigits: 2,
  })}`;
}

/** "4 replies: 3 answered, 1 failed" (stopped ones only when there are any). */
export function botUsageRepliesSummary(turns: BotUsageWindow["turns"]) {
  if (turns.finished === 0) return "No replies";
  const parts = [`${turns.succeeded.toLocaleString("en-US")} answered`];
  if (turns.failed > 0) parts.push(`${turns.failed.toLocaleString("en-US")} failed`);
  if (turns.canceled > 0) parts.push(`${turns.canceled.toLocaleString("en-US")} stopped`);
  return `${plural(turns.finished, "reply", "replies")}: ${parts.join(", ")}`;
}
