import { z } from "zod";

import {
  BOT_MANAGEMENT_ERROR_STATUS,
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorFromDatabase,
  type BotManagementErrorCode,
} from "@/features/bots/bot-management-contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const NAME_MAX_INPUT = BOT_NAME_MAX_CHARACTERS * 4;
const MAX_BODY_BYTES = NAME_MAX_INPUT * 6 + 1024;
const botIdSchema = z.string().uuid();
const patchSchema = z.object({ name: z.string().max(NAME_MAX_INPUT) }).strict();

const MESSAGES = {
  not_found: "Bot not found.",
  invalid_name: "Invalid bot name.",
  invalid_instructions: "Invalid instructions.",
  name_taken: "You already have a bot with this name.",
  limit_reached: "Too many active bots.",
  total_limit_reached: "Too many bots.",
  default_bot: "The default bot keeps its name.",
  archived: "This bot is archived.",
  request_conflict: "This request id was already used for different input.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not rename the bot.",
} as const satisfies Record<BotManagementErrorCode, string>;

function failure(code: BotManagementErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_MANAGEMENT_ERROR_STATUS[code], headers },
  );
}

/** Renames one of the viewer's bots (`rename_bot`). A bot they do not own is 404. */
export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const botId = botIdSchema.safeParse((await params).botId);
  if (!botId.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) {
    return raw.code === "request_too_large" ? failure("invalid_name") : failure("invalid_request");
  }
  const input = patchSchema.safeParse(raw.body);
  if (!input.success) {
    return input.error.issues.some(({ path, code }) => path[0] === "name" && code === "too_big")
      ? failure("invalid_name")
      : failure("invalid_request");
  }

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("unauthenticated");
  const gated = await enforceRateLimit("botManagement", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  const { data, error } = await supabase.rpc("rename_bot", {
    p_bot_id: botId.data,
    p_name: input.data.name,
  });
  if (error) return failure(botManagementErrorFromDatabase(error, "invalid_name"));
  if (!data || data.id !== botId.data) return failure("server");
  return Response.json({ bot: { id: data.id, name: data.name } }, { headers });
}
