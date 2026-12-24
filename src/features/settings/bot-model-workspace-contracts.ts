import { z } from "zod";

import { BOT_MODEL_ID_MAX_LENGTH, BOT_MODEL_ID_PATTERN } from "@/lib/bots/contracts";
import type { WorkspaceBotModel } from "@/lib/bots/workspace-model-contracts";

/**
 * Workspace → General → Bot model (docs/architecture/bots.md, "Model"):
 * `GET`/`PUT /api/workspaces/<id>/bot-model`. Client-safe: the endpoint's
 * shapes, its error codes and their copy.
 */

/** `GET` and `PUT` answer the workspace's default bot model. */
export type WorkspaceBotModelPayload = { botModel: WorkspaceBotModel };

/** `PUT` body. `model` null clears the default, so bots follow Wallie's default. */
export type WorkspaceBotModelUpdate = { model: string | null; expectedRevision: number };

export function workspaceBotModelApiPath(workspaceId: string) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/bot-model`;
}

export type WorkspaceBotModelErrorCode =
  | "not_found"
  | "forbidden"
  | "stale"
  | "invalid_model"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const WORKSPACE_BOT_MODEL_ERROR_STATUS = {
  not_found: 404,
  forbidden: 403,
  stale: 409,
  invalid_model: 422,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<WorkspaceBotModelErrorCode, number>;

/** Reads a failure on the client; anything unrecognised is a server error. */
export function workspaceBotModelErrorFromResponse(
  status: number,
  body: unknown,
): WorkspaceBotModelErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && code in WORKSPACE_BOT_MODEL_ERROR_STATUS) return code as WorkspaceBotModelErrorCode;
  if (status === 401) return "unauthenticated";
  // `enforceRateLimit` answers 429 without a code.
  if (status === 429) return "rate_limited";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  return "server";
}

export function workspaceBotModelErrorCopy(
  code: WorkspaceBotModelErrorCode,
  action: "load" | "save",
) {
  const verb = action === "load" ? "Couldn’t load the bot model." : "Not saved.";
  switch (code) {
    case "stale":
      return "Not saved: someone else changed the bot model. It now shows the saved model.";
    case "forbidden":
      return `${verb} Only workspace owners and admins can change the bot model.`;
    case "invalid_model":
      return `${verb} That model can’t run a bot. Choose one from the list: it must be on OpenRouter and support tool calling.`;
    case "workspace_deleting":
      return `${verb} This workspace is being deleted.`;
    case "unauthenticated":
      return `${verb} Your sign-in expired. Reload the page to sign in again.`;
    case "rate_limited":
      return `${verb} You’re going quickly. Wait a moment, then try again.`;
    case "network":
      return `${verb} Check your connection and try again.`;
    case "not_found":
      return `${verb} This workspace isn’t available.`;
    case "invalid_request":
    case "server":
      return `${verb} Something went wrong on our side. Try again.`;
  }
}

const botModelViewSchema = z
  .object({
    model: z.string().max(BOT_MODEL_ID_MAX_LENGTH).regex(BOT_MODEL_ID_PATTERN).nullable(),
    revision: z.number().int().nonnegative(),
    updatedAt: z.string().nullable(),
    canManage: z.boolean(),
  })
  .strict();

/** The default as the route answers it (`{ botModel }`), checked on the client; null when malformed. */
export function readWorkspaceBotModel(body: unknown): WorkspaceBotModel | null {
  const value =
    body && typeof body === "object" && "botModel" in body ? (body.botModel as unknown) : null;
  const parsed = botModelViewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
