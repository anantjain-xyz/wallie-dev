import {
  DEFAULT_BOT_COLOR,
  DEFAULT_BOT_LOOK,
  isBotColor,
  isBotLook,
  BOT_JOB_MAX_CHARACTERS,
  type BotColor,
  type BotLook,
} from "@/lib/bots/appearance";
import { workspaceBotPath } from "@/lib/routes";

/**
 * Several bots per member (docs/architecture/bots.md, "Several bots"): the
 * bot list's entries, the routes' paths and error codes, and the name
 * rules `create_bot`, `rename_bot` and `set_bot_profile` apply. The job, look
 * and colour rules are in `src/lib/bots/appearance.ts`. Client-safe.
 */

/**
 * The caps per member and workspace (`internal.bot_limits()`); pgTAP pins the
 * SQL side and bot-management-contracts.test.ts this one.
 */
export const BOT_LIMITS = { activePerMember: 10, totalPerMember: 50 } as const;

/** The longest bot name, in code points (the `bots.name` check). */
export const BOT_NAME_MAX_CHARACTERS = 80;

export type BotStatus = "active" | "archived";

/** Who wrote the message a preview shows: the member or the bot. */
export type BotPreviewAuthor = "user" | "bot";

/**
 * The newest member message or bot reply (never a tool step, card or
 * notice), as one line of plain text the database cut to at most
 * `BOT_PREVIEW_MAX_CHARACTERS`. Render as text, never as Markdown or HTML.
 */
export type BotPreview = { text: string; author: BotPreviewAuthor };

/** One of the viewer's bots, as the sidebar's bot list, its unread badge and Archived bots read it. */
export type BotListEntry = {
  id: string;
  name: string;
  isDefault: boolean;
  status: BotStatus;
  /** Unread messages, capped at 100 by the database. */
  unread: number;
  /** When the newest message was written; null for an empty conversation. */
  lastActivityAt: string | null;
  /** What the owner set the bot up for; empty when they said nothing. May span lines. */
  job: string;
  look: BotLook;
  color: BotColor;
  /** Null until the member or the bot has written a message. */
  preview: BotPreview | null;
  /** A turn is queued or running: the bot is working. */
  hasActiveTurn: boolean;
};

/** A bot's profile as `PATCH /api/bots/<botId>` answers it after changing the job, look or colour. */
export type BotProfile = {
  id: string;
  name: string;
  job: string;
  look: BotLook;
  color: BotColor;
};

/** What `PATCH /api/bots/<botId>` may change; at least one field. */
export type BotProfilePatch = {
  name?: string;
  job?: string;
  look?: BotLook;
  color?: BotColor;
};

/**
 * A bot's page: the default bot stays at `/wallie`, another bot is
 * `/wallie/<botId>`. Here rather than in `src/lib/routes.ts`, which the
 * shared shell loads on every page.
 */
export function workspaceBotDetailPath(workspaceSlug: string, botId: string | null) {
  const base = workspaceBotPath(workspaceSlug);
  return botId ? `${base}/${encodeURIComponent(botId)}` : base;
}

export function botsApiPath(workspaceId?: string) {
  return workspaceId ? `/api/bots?${new URLSearchParams({ workspaceId })}` : "/api/bots";
}

export function botApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}`;
}

export function botArchiveApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/archive`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isBotId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function isIsoTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/**
 * A row's preview: both columns null is no preview, a string by `user` or
 * `bot` is one, anything else is unreadable (undefined).
 */
function parsePreview(text: unknown, author: unknown): BotPreview | null | undefined {
  if ((text === null || text === undefined) && (author === null || author === undefined)) {
    return null;
  }
  if (typeof text !== "string" || (author !== "user" && author !== "bot")) return undefined;
  return { text, author };
}

/**
 * The rows of `list_my_bots`, in order, or null when any row is not one; a
 * caller treats null as a failed read rather than showing part of the list.
 * The profile columns may be absent (a database before the profile
 * migration): no job, the default look and colour, no preview, not working.
 * A look or colour this build does not know shows as the default.
 */
export function parseBotSummaryRows(data: unknown): BotListEntry[] | null {
  if (!Array.isArray(data)) return null;
  const bots: BotListEntry[] = [];
  for (const row of data as unknown[]) {
    if (!row || typeof row !== "object") return null;
    const value = row as Record<string, unknown>;
    const preview = parsePreview(value.preview_text, value.preview_author);
    if (
      !isBotId(value.bot_id) ||
      typeof value.name !== "string" ||
      !value.name ||
      typeof value.is_default !== "boolean" ||
      (value.status !== "active" && value.status !== "archived") ||
      !Number.isSafeInteger(value.unread) ||
      (value.unread as number) < 0 ||
      (value.last_activity_at !== null && !isIsoTime(value.last_activity_at)) ||
      (value.job !== undefined && typeof value.job !== "string") ||
      (value.has_active_turn !== undefined && typeof value.has_active_turn !== "boolean") ||
      preview === undefined
    ) {
      return null;
    }
    bots.push({
      id: value.bot_id,
      name: value.name,
      isDefault: value.is_default,
      status: value.status,
      unread: value.unread as number,
      lastActivityAt: value.last_activity_at as string | null,
      job: (value.job as string | undefined) ?? "",
      look: isBotLook(value.look) ? value.look : DEFAULT_BOT_LOOK,
      color: isBotColor(value.color) ? value.color : DEFAULT_BOT_COLOR,
      preview,
      hasActiveTurn: (value.has_active_turn as boolean | undefined) ?? false,
    });
  }
  return bots;
}

/** What the nav badge shows: unread across the member's active bots. */
export function botUnreadTotal(bots: readonly Pick<BotListEntry, "status" | "unread">[]) {
  return bots.reduce((total, bot) => (bot.status === "active" ? total + bot.unread : total), 0);
}

// White space `internal.normalize_bot_name` trims: JavaScript's \s covers the
// same set (ASCII and Unicode spaces, line and paragraph separators, BOM).
const EDGE_SPACE = /^\s+|\s+$/gu;
const CONTROL = /\p{Cc}/u;
// Soft hyphen, zero-width and bidirectional formatting characters, word joiners, BOM.
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;

/** The name as `create_bot` and `rename_bot` store it: trimmed at both ends. */
export function normalizeBotName(text: string) {
  return text.replace(EDGE_SPACE, "");
}

export type BotNameProblem = "empty" | "too_long" | "control_characters" | "invisible_characters";

/** Why the RPCs would refuse this name, judged after trimming; null when it is fine. */
export function botNameProblem(text: string): BotNameProblem | null {
  const name = normalizeBotName(text);
  if (!name) return "empty";
  if (Array.from(name).length > BOT_NAME_MAX_CHARACTERS) return "too_long";
  if (CONTROL.test(name)) return "control_characters";
  if (INVISIBLE.test(name)) return "invisible_characters";
  return null;
}

export function botNameProblemCopy(problem: BotNameProblem) {
  switch (problem) {
    case "empty":
      return "Give the bot a name.";
    case "too_long":
      return `Use at most ${BOT_NAME_MAX_CHARACTERS} characters.`;
    case "control_characters":
      return "Use one line without tabs or control characters.";
    case "invisible_characters":
      return "Remove invisible formatting characters (such as zero-width spaces).";
  }
}

/** Why a management request failed, as the routes report it. */
export type BotManagementErrorCode =
  | "not_found"
  | "invalid_name"
  | "invalid_instructions"
  | "invalid_job"
  | "invalid_look"
  | "invalid_color"
  | "name_taken"
  | "limit_reached"
  | "total_limit_reached"
  | "default_bot"
  | "archived"
  | "request_conflict"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_MANAGEMENT_ERROR_STATUS = {
  not_found: 404,
  invalid_name: 422,
  invalid_instructions: 422,
  invalid_job: 422,
  invalid_look: 422,
  invalid_color: 422,
  name_taken: 409,
  limit_reached: 409,
  total_limit_reached: 409,
  default_bot: 409,
  archived: 409,
  request_conflict: 409,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotManagementErrorCode, number>;

/**
 * Maps a management RPC's SQLSTATE (and, for 22023 and PT429, its detail and
 * hint) to the route's code. `invalidInput` says what a bare 22023 means for
 * this RPC. A bot or workspace the viewer cannot use reads as missing.
 */
export function botManagementErrorFromDatabase(
  error: { code?: string | null; details?: string | null; hint?: string | null } | null | undefined,
  invalidInput: "invalid_name" | "invalid_instructions" | "invalid_request",
): BotManagementErrorCode {
  switch (error?.code) {
    case "42501":
      return "not_found";
    case "22023":
      // A job, look or colour problem names its field in the hint, a name
      // problem only itself in the detail; anything else is the input's.
      if (error.hint === "job") return "invalid_job";
      if (error.hint === "look") return "invalid_look";
      if (error.hint === "color") return "invalid_color";
      return error.details ? "invalid_name" : invalidInput;
    case "23505":
      return "name_taken";
    case "PT429":
      return error.details === "total_limit" ? "total_limit_reached" : "limit_reached";
    case "PT403":
      return "default_bot";
    case "P0003":
      return "archived";
    case "P0005":
      return "request_conflict";
    case "P0010":
      return "workspace_deleting";
    default:
      return "server";
  }
}

/**
 * The code for a request body that failed a route's schema (zod issues): the
 * field's own code for an overlong name or job or an unknown look or colour,
 * otherwise `invalid_request`.
 */
export function botManagementInputFailure(
  issues: readonly { path: readonly PropertyKey[]; code: string }[],
): BotManagementErrorCode {
  for (const { path, code } of issues) {
    if (path[0] === "name" && code === "too_big") return "invalid_name";
    if (path[0] === "job" && code === "too_big") return "invalid_job";
    if (path[0] === "look" && code === "invalid_enum_value") return "invalid_look";
    if (path[0] === "color" && code === "invalid_enum_value") return "invalid_color";
  }
  return "invalid_request";
}

const KNOWN = new Set<string>(Object.keys(BOT_MANAGEMENT_ERROR_STATUS));

/** Reads a route failure on the client; anything unrecognised is a server error. */
export function botManagementErrorFromResponse(
  status: number,
  body: unknown,
): BotManagementErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && KNOWN.has(code)) return code as BotManagementErrorCode;
  if (status === 401) return "unauthenticated";
  // `enforceRateLimit` answers 429 without a code.
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "not_found";
  return "server";
}

/** What went wrong, in the member's terms. */
export function botManagementErrorCopy(code: BotManagementErrorCode) {
  switch (code) {
    case "not_found":
      return "This bot isn’t available any more. Reload the page.";
    case "invalid_name":
      return `Use a name of 1 to ${BOT_NAME_MAX_CHARACTERS} characters on one line, without control or invisible characters.`;
    case "invalid_instructions":
      return "Instructions can have at most 20,000 characters and no control characters.";
    case "invalid_job":
      return `Describe the job in at most ${BOT_JOB_MAX_CHARACTERS} characters, without control or invisible characters.`;
    case "invalid_look":
      return "Choose one of the looks shown.";
    case "invalid_color":
      return "Choose one of the colours shown.";
    case "name_taken":
      return "You already have a bot with this name (it may be archived). Choose another name.";
    case "limit_reached":
      return `You can have at most ${BOT_LIMITS.activePerMember} active bots in a workspace. Archive one first.`;
    case "total_limit_reached":
      return `You can have at most ${BOT_LIMITS.totalPerMember} bots in a workspace, archived ones included.`;
    case "default_bot":
      return "Wallie, your default bot, keeps its name, look and colour and can’t be archived.";
    case "archived":
      return "This bot is archived. Unarchive it first.";
    case "request_conflict":
      return "This request was already used for something else. Try again.";
    case "workspace_deleting":
      return "This workspace is being deleted.";
    case "unauthenticated":
      return "Your session ended. Sign in again.";
    case "invalid_request":
      return "Something in the request was not valid. Reload the page and try again.";
    case "rate_limited":
      return "Too many changes in a short time. Wait a minute and try again.";
    case "network":
      return "Couldn’t reach the server. Check your connection and try again.";
    case "server":
      return "Something went wrong. Try again.";
  }
}
