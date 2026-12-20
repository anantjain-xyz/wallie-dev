import { z } from "zod";

import {
  BOT_MANAGEMENT_ERROR_STATUS,
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorFromDatabase,
  botManagementInputFailure,
  parseBotSummaryRows,
  type BotManagementErrorCode,
  type BotListEntry,
} from "@/features/bots/bot-management-contracts";
import { BOT_INSTRUCTIONS_MAX_CHARACTERS } from "@/features/bots/bot-settings-contracts";
import {
  BOT_COLORS,
  BOT_JOB_MAX_CHARACTERS,
  BOT_LOOKS,
  isBotColor,
  isBotLook,
} from "@/lib/bots/appearance";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

const headers = { "Cache-Control": "private, no-store" };
// Room for a name with edge white space the RPC trims; it enforces the exact limits.
const NAME_MAX_INPUT = BOT_NAME_MAX_CHARACTERS * 4;
// The same room for a job's edge white space.
const JOB_MAX_INPUT = BOT_JOB_MAX_CHARACTERS * 4;
const MAX_BODY_BYTES =
  BOT_INSTRUCTIONS_MAX_CHARACTERS * 6 + NAME_MAX_INPUT * 6 + JOB_MAX_INPUT * 6 + 4096;
const workspaceIdSchema = z.string().uuid();
const postSchema = z
  .object({
    workspaceId: z.string().uuid(),
    name: z.string().max(NAME_MAX_INPUT),
    instructions: z.string().optional(),
    job: z.string().max(JOB_MAX_INPUT).optional(),
    look: z.enum(BOT_LOOKS).optional(),
    color: z.enum(BOT_COLORS).optional(),
    requestId: z.string().uuid(),
  })
  .strict();

const MESSAGES = {
  not_found: "Workspace not found.",
  invalid_name: "Invalid bot name.",
  invalid_instructions:
    "Instructions can have at most 20,000 characters and no control characters.",
  invalid_job: "Invalid job.",
  invalid_look: "Unknown look.",
  invalid_color: "Unknown colour.",
  name_taken: "You already have a bot with this name.",
  limit_reached: "Too many active bots.",
  total_limit_reached: "Too many bots.",
  default_bot: "The default bot cannot be changed this way.",
  archived: "This bot is archived.",
  request_conflict: "This request id was already used for different input.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not complete the request.",
} as const satisfies Record<BotManagementErrorCode, string>;

function failure(code: BotManagementErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_MANAGEMENT_ERROR_STATUS[code], headers },
  );
}

async function authorize() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return { ok: false, response: failure("unauthenticated") } as const;
  const gated = await enforceRateLimit("botManagement", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return { ok: false, response: gated.response } as const;
  }
  return { ok: true, supabase } as const;
}

/** `GET /api/bots?workspaceId=<id>`: the viewer's own bots there, with unread counts. */
export async function GET(request: Request): Promise<Response> {
  const values = new URL(request.url).searchParams.getAll("workspaceId");
  const workspaceId = workspaceIdSchema.safeParse(values.length === 1 ? values[0] : undefined);
  if (!workspaceId.success) return failure("invalid_request");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;
  const { data, error } = await authorized.supabase.rpc("list_my_bots", {
    p_workspace_id: workspaceId.data,
  });
  if (error) return failure("server");
  const bots = parseBotSummaryRows(data);
  if (!bots) return failure("server");
  return Response.json({ bots }, { headers });
}

/**
 * Creates a bot for the viewer. Repeating a request id with the same input
 * answers the bot it created; different input is 409 `request_conflict`.
 */
export async function POST(request: Request): Promise<Response> {
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) {
    return raw.code === "request_too_large"
      ? failure("invalid_instructions")
      : failure("invalid_request");
  }
  const input = postSchema.safeParse(raw.body);
  if (!input.success) return failure(botManagementInputFailure(input.error.issues));
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("create_bot", {
    p_workspace_id: input.data.workspaceId,
    p_name: input.data.name,
    p_instructions_md: input.data.instructions ?? "",
    p_request_id: input.data.requestId,
    // Absent fields are left out, so the database applies its defaults.
    ...(input.data.job === undefined ? {} : { p_job: input.data.job }),
    ...(input.data.look === undefined ? {} : { p_look: input.data.look }),
    ...(input.data.color === undefined ? {} : { p_color: input.data.color }),
  });
  if (error) return failure(botManagementErrorFromDatabase(error, "invalid_instructions"));
  if (
    !data ||
    data.workspace_id !== input.data.workspaceId ||
    data.is_default ||
    !isBotLook(data.look) ||
    !isBotColor(data.color)
  ) {
    return failure("server");
  }
  // A replay may answer a bot that has talked since; the list read has its
  // preview and activity, so a new entry starts without them.
  const bot: BotListEntry = {
    id: data.id,
    name: data.name,
    isDefault: false,
    status: data.status,
    unread: 0,
    lastActivityAt: null,
    job: data.job,
    look: data.look,
    color: data.color,
    preview: null,
    hasActiveTurn: false,
  };
  return Response.json({ bot }, { headers });
}
