import { BOT_MODEL_ID_MAX_LENGTH, BOT_MODEL_ID_PATTERN } from "@/lib/bots/contracts";

/**
 * The Model section of a bot's settings (docs/architecture/bots.md, "Model"):
 * `GET`/`PUT /api/bots/<botId>/model`. Client-safe.
 */

export { BOT_MODEL_ID_MAX_LENGTH, BOT_MODEL_ID_PATTERN };

/**
 * `GET` answers the owner's choice and its revision. `model` is an exact
 * OpenRouter model id (`<author>/<model>`), or null when the bot follows the
 * default. `workspaceDefault` is that default when the workspace chose one
 * (`set_workspace_bot_model`); null means the default of this Wallie
 * deployment (the worker's `WALLIE_BOT_MODEL`), or that it could not be read.
 */
export type BotModelPayload = {
  model: string | null;
  revision: number;
  workspaceDefault: string | null;
};

/** `PUT` answers the stored choice. */
export type BotModelSaved = { model: string | null; revision: number };

/** What a bot without its own model runs on, as the Model section names it. */
export function botModelDefaultLabel(workspaceDefault: string | null) {
  return workspaceDefault === null ? "Wallie’s default" : `Workspace default · ${workspaceDefault}`;
}

export type BotModelErrorCode =
  | "not_found"
  | "stale"
  | "invalid_model"
  | "archived"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_MODEL_ERROR_STATUS = {
  not_found: 404,
  stale: 409,
  invalid_model: 422,
  archived: 409,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotModelErrorCode, number>;

export function botModelApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/model`;
}

const CATALOG_PREFIX = "openrouter/";

/** The model catalog's id for a bot model: `openrouter/<author>/<model>`. */
export function botModelCatalogId(model: string) {
  return `${CATALOG_PREFIX}${model}`;
}

/** The bot model a catalog entry names, or null when its id is not an OpenRouter model id. */
export function botModelOfCatalogId(catalogId: string) {
  if (!catalogId.startsWith(CATALOG_PREFIX)) return null;
  const model = catalogId.slice(CATALOG_PREFIX.length);
  return model.length <= BOT_MODEL_ID_MAX_LENGTH && BOT_MODEL_ID_PATTERN.test(model) ? model : null;
}

/** Reads a failure on the client; anything unrecognised is a server error. */
export function botModelErrorFromResponse(status: number, body: unknown): BotModelErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && code in BOT_MODEL_ERROR_STATUS) return code as BotModelErrorCode;
  if (status === 401) return "unauthenticated";
  // `enforceRateLimit` answers 429 without a code.
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "not_found";
  return "server";
}

export function botModelErrorCopy(code: BotModelErrorCode) {
  switch (code) {
    case "not_found":
      return "This bot isn’t available.";
    case "stale":
      return "The model changed in another tab. It now shows the saved model.";
    case "invalid_model":
      return "That model can’t run a bot. Choose one from the list: it must be on OpenRouter and support tool calling.";
    case "archived":
      return "This bot is archived. Unarchive it to change its model.";
    case "workspace_deleting":
      return "This workspace is being deleted.";
    case "unauthenticated":
      return "Sign in again to change this.";
    case "rate_limited":
      return "Too many changes. Wait a minute and try again.";
    case "network":
      return "Couldn’t reach Wallie. Check your connection and try again.";
    case "invalid_request":
    case "server":
      return "Something went wrong. Try again.";
  }
}
