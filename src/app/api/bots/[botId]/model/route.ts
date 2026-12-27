import { z } from "zod";

import {
  BOT_MODEL_ERROR_STATUS,
  type BotModelErrorCode,
  type BotModelPayload,
  type BotModelSaved,
} from "@/features/bots/bot-model-contracts";
import { BOT_MODEL_ID_MAX_LENGTH, BOT_MODEL_ID_PATTERN } from "@/lib/bots/contracts";
import { workspaceBotModelSchema } from "@/lib/bots/workspace-model-contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const paramsSchema = z.object({ botId: z.string().uuid() });
const MAX_BODY_BYTES = 1024;
const putSchema = z
  .object({
    // Any string reaches the model check below, so a malformed id is `invalid_model`.
    model: z.string().nullable(),
    expectedRevision: z.number().int().min(0).max(2_147_483_647),
  })
  .strict();
const storedModel = z.string().max(BOT_MODEL_ID_MAX_LENGTH).regex(BOT_MODEL_ID_PATTERN).nullable();
const botSchema = z.object({ model: storedModel, model_revision: z.number().int().nonnegative() });
const botReadSchema = botSchema.extend({ workspace_id: z.string().uuid() });

/** `set_bot_model` SQLSTATEs. A bot the viewer does not own reads as missing. */
const DATABASE_CODES: Record<string, BotModelErrorCode> = {
  "42501": "not_found",
  PT409: "stale",
  "22023": "invalid_model",
  P0003: "archived",
  P0010: "workspace_deleting",
};

const MESSAGES = {
  not_found: "Bot not found.",
  stale: "The model changed since it was read.",
  invalid_model: "Choose an OpenRouter model that supports tool calling.",
  archived: "This bot is archived.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not save the model.",
} as const satisfies Record<BotModelErrorCode, string>;

function failure(code: BotModelErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_MODEL_ERROR_STATUS[code], headers },
  );
}

async function authorize() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return { ok: false, response: failure("unauthenticated") } as const;
  const gated = await enforceRateLimit("botSettings", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return { ok: false, response: gated.response } as const;
  }
  return { ok: true, supabase } as const;
}

/**
 * The model the viewer chose for their bot (null: the default) and its
 * revision, with the workspace's default bot model (null: this deployment's
 * default). Through RLS: only the owner reads the bot; another member's bot
 * reads as missing. The workspace default only names the default, so a
 * failure to read it answers null rather than failing the section.
 */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;
  const bot = await authorized.supabase
    .from("bots")
    .select("model, model_revision, workspace_id")
    .eq("id", ids.data.botId)
    .maybeSingle();
  if (bot.error) return failure("server");
  if (!bot.data) return failure("not_found");
  const parsed = botReadSchema.safeParse(bot.data);
  if (!parsed.success) return failure("server");
  const workspace = await authorized.supabase.rpc("get_workspace_bot_model", {
    p_workspace_id: parsed.data.workspace_id,
  });
  const workspaceDefault = workspace.error
    ? null
    : (workspaceBotModelSchema.safeParse(workspace.data).data?.model ?? null);
  const body: BotModelPayload = {
    model: parsed.data.model,
    revision: parsed.data.model_revision,
    workspaceDefault,
  };
  return Response.json(body, { headers });
}

/**
 * Sets the model the viewer's bot answers with; `model: null` follows this
 * deployment's default again. `expectedRevision` is the revision the viewer
 * last read; `set_bot_model` refuses a change over a newer one (409 `stale`),
 * treats storing the stored model again as success, and accepts only a model
 * the OpenRouter catalog lists with tool calling (422 `invalid_model`).
 */
export async function PUT(request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) return failure("invalid_request");
  const input = putSchema.safeParse(raw.body);
  if (!input.success) return failure("invalid_request");
  if (!storedModel.safeParse(input.data.model).success) return failure("invalid_model");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("set_bot_model", {
    p_bot_id: ids.data.botId,
    // The generated argument type is non-null; the RPC takes null to clear the choice.
    p_model: input.data.model as string,
    p_expected_revision: input.data.expectedRevision,
  });
  if (error) return failure((error.code && DATABASE_CODES[error.code]) || "server");
  const saved = botSchema.safeParse(data);
  if (!saved.success) return failure("server");
  const body: BotModelSaved = { model: saved.data.model, revision: saved.data.model_revision };
  return Response.json(body, { headers });
}
