import { z } from "zod";

import {
  BOT_MANAGEMENT_ERROR_STATUS,
  botManagementErrorFromDatabase,
  type BotManagementErrorCode,
} from "@/features/bots/bot-management-contracts";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const botIdSchema = z.string().uuid();
const resultSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["active", "archived"]),
  canceled_turns: z.number().int().nonnegative().optional(),
});

const MESSAGES = {
  not_found: "Bot not found.",
  invalid_name: "Invalid bot name.",
  invalid_instructions: "Invalid instructions.",
  invalid_job: "Invalid job.",
  invalid_look: "Unknown look.",
  invalid_color: "Unknown colour.",
  name_taken: "You already have a bot with this name.",
  limit_reached: "Too many active bots.",
  total_limit_reached: "Too many bots.",
  default_bot: "The default bot cannot be archived.",
  archived: "This bot is archived.",
  request_conflict: "Request conflict.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not change the bot.",
} as const satisfies Record<BotManagementErrorCode, string>;

function failure(code: BotManagementErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_MANAGEMENT_ERROR_STATUS[code], headers },
  );
}

async function setArchived(params: Params["params"], archived: boolean): Promise<Response> {
  const botId = botIdSchema.safeParse((await params).botId);
  if (!botId.success) return failure("not_found");
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("unauthenticated");
  const gated = await enforceRateLimit("botManagement", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }
  const { data, error } = archived
    ? await supabase.rpc("archive_bot", { p_bot_id: botId.data })
    : await supabase.rpc("unarchive_bot", { p_bot_id: botId.data });
  if (error) return failure(botManagementErrorFromDatabase(error, "invalid_name"));
  const result = resultSchema.safeParse(data);
  if (
    !result.success ||
    result.data.id !== botId.data ||
    result.data.status !== (archived ? "archived" : "active")
  ) {
    return failure("server");
  }
  return Response.json(
    {
      bot: { id: result.data.id, status: result.data.status },
      ...(archived ? { canceledTurns: result.data.canceled_turns ?? 0 } : {}),
    },
    { headers },
  );
}

/**
 * Archives one of the viewer's bots (`archive_bot`): its queued and running
 * replies stop, and its conversation becomes read-only. The default bot is
 * 409 `default_bot`. Archiving an archived bot succeeds.
 */
export async function POST(_request: Request, { params }: Params): Promise<Response> {
  return setArchived(params, true);
}

/** Unarchives one of the viewer's bots (`unarchive_bot`); 409 `limit_reached` at the cap. */
export async function DELETE(_request: Request, { params }: Params): Promise<Response> {
  return setArchived(params, false);
}
