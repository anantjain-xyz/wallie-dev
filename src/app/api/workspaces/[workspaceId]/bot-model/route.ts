import { z } from "zod";

import {
  WORKSPACE_BOT_MODEL_ERROR_STATUS,
  type WorkspaceBotModelErrorCode,
  type WorkspaceBotModelPayload,
} from "@/features/settings/bot-model-workspace-contracts";
import { BOT_MODEL_ID_MAX_LENGTH, BOT_MODEL_ID_PATTERN } from "@/lib/bots/contracts";
import { workspaceBotModelSchema } from "@/lib/bots/workspace-model-contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ workspaceId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const paramsSchema = z.object({ workspaceId: z.string().uuid() });
const MAX_BODY_BYTES = 1024;
const putSchema = z
  .object({
    // Any string reaches the model check below, so a malformed id is `invalid_model`.
    model: z.string().nullable(),
    expectedRevision: z.number().int().min(0).max(2_147_483_647),
  })
  .strict();
const storedModel = z.string().max(BOT_MODEL_ID_MAX_LENGTH).regex(BOT_MODEL_ID_PATTERN).nullable();

/** SQLSTATEs of the bot model RPCs. A workspace the viewer is not an active member of reads as missing. */
function databaseCode(
  code: string | undefined,
  action: "read" | "write",
): WorkspaceBotModelErrorCode {
  switch (code) {
    case "42501":
      return action === "read" ? "not_found" : "forbidden";
    case "PT409":
      return "stale";
    case "22023":
      return "invalid_model";
    case "P0010":
      return "workspace_deleting";
    default:
      return "server";
  }
}

const MESSAGES = {
  not_found: "Workspace not found.",
  forbidden: "Workspace owner or admin required.",
  stale: "The bot model changed since it was read.",
  invalid_model: "Choose an OpenRouter model that supports tool calling.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not load or save the bot model.",
} as const satisfies Record<WorkspaceBotModelErrorCode, string>;

function failure(code: WorkspaceBotModelErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: WORKSPACE_BOT_MODEL_ERROR_STATUS[code], headers },
  );
}

async function authorize() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return { ok: false, response: failure("unauthenticated") } as const;
  const gated = await enforceRateLimit("workspaceBotModel", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return { ok: false, response: gated.response } as const;
  }
  return { ok: true, supabase } as const;
}

/**
 * The workspace's default bot model, for any active member, through the
 * viewer's RLS client: `get_workspace_bot_model` checks membership in SQL.
 */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("get_workspace_bot_model", {
    p_workspace_id: ids.data.workspaceId,
  });
  if (error) return failure(databaseCode(error.code, "read"));
  const parsed = workspaceBotModelSchema.safeParse(data);
  if (!parsed.success) return failure("server");
  const body: WorkspaceBotModelPayload = { botModel: parsed.data };
  return Response.json(body, { headers });
}

/**
 * Owners and admins set the default model of bots whose owner chose none;
 * `model: null` clears it. `expectedRevision` is the revision the viewer
 * read; a save over a newer one is 409 `stale`, and saving the stored model
 * again succeeds. Only a model the OpenRouter catalog lists with tool calling
 * is accepted (422 `invalid_model`). Applies from every such bot's next
 * attempt.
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

  const { data, error } = await authorized.supabase.rpc("set_workspace_bot_model", {
    p_workspace_id: ids.data.workspaceId,
    // The generated argument type is non-null; the RPC takes null to clear the default.
    p_model: input.data.model as string,
    p_expected_revision: input.data.expectedRevision,
  });
  if (error) return failure(databaseCode(error.code, "write"));
  const parsed = workspaceBotModelSchema.safeParse(data);
  if (!parsed.success) return failure("server");
  const body: WorkspaceBotModelPayload = { botModel: parsed.data };
  return Response.json(body, { headers });
}
