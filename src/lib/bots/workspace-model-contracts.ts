import { z } from "zod";

import { BOT_MODEL_ID_MAX_LENGTH, BOT_MODEL_ID_PATTERN } from "./contracts";

/**
 * The workspace's default bot model (docs/architecture/bots.md, "Model"): the
 * model a bot answers with when its owner chose none. Owners and admins set
 * it with `set_workspace_bot_model`; every active member reads it with
 * `get_workspace_bot_model`.
 */
export type WorkspaceBotModel = {
  /** An exact OpenRouter model id, or null for the deployment's `WALLIE_BOT_MODEL`. */
  model: string | null;
  /** Saves that changed it; 0 when never saved. */
  revision: number;
  updatedAt: string | null;
  /** The viewer is an owner or admin, so may change it. */
  canManage: boolean;
};

export const storedBotModelSchema = z
  .string()
  .max(BOT_MODEL_ID_MAX_LENGTH)
  .regex(BOT_MODEL_ID_PATTERN)
  .nullable();

/** A bot's or the workspace's model save. */
export const botModelPutSchema = z
  .object({
    // Any string reaches the routes' model check, so a malformed id is `invalid_model`.
    model: z.string().nullable(),
    expectedRevision: z.number().int().min(0).max(2_147_483_647),
  })
  .strict();

/** What `get_workspace_bot_model` and `set_workspace_bot_model` answer. */
export const workspaceBotModelSchema = z
  .object({
    model: storedBotModelSchema,
    revision: z.number().int().nonnegative(),
    updated_at: z.string().datetime({ offset: true }).nullable(),
    can_manage: z.boolean(),
  })
  .transform(
    (stored): WorkspaceBotModel => ({
      model: stored.model,
      revision: stored.revision,
      updatedAt: stored.updated_at,
      canManage: stored.can_manage,
    }),
  );
