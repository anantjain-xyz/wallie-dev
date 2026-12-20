import { z } from "zod";

import {
  BOT_MANAGEMENT_ERROR_STATUS,
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorFromDatabase,
  botManagementInputFailure,
  type BotManagementErrorCode,
  type BotProfile,
} from "@/features/bots/bot-management-contracts";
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

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const NAME_MAX_INPUT = BOT_NAME_MAX_CHARACTERS * 4;
const JOB_MAX_INPUT = BOT_JOB_MAX_CHARACTERS * 4;
const MAX_BODY_BYTES = NAME_MAX_INPUT * 6 + JOB_MAX_INPUT * 6 + 1024;
const botIdSchema = z.string().uuid();
const patchSchema = z
  .object({
    name: z.string().max(NAME_MAX_INPUT).optional(),
    job: z.string().max(JOB_MAX_INPUT).optional(),
    look: z.enum(BOT_LOOKS).optional(),
    color: z.enum(BOT_COLORS).optional(),
  })
  .strict()
  .refine((input) => Object.values(input).some((value) => value !== undefined));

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
  default_bot: "The default bot keeps its name, look and colour.",
  archived: "This bot is archived.",
  request_conflict: "This request id was already used for different input.",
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

/**
 * Changes one of the viewer's bots. `{name}` alone renames it (`rename_bot`)
 * and answers `{bot: {id, name}}`, as before; any of `job`, `look` and
 * `color` (with or without `name`) goes through `set_bot_profile` in one
 * statement and answers `{bot: {id, name, job, look, color}}`. A bot they do
 * not own is 404.
 */
export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const botId = botIdSchema.safeParse((await params).botId);
  if (!botId.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) {
    return raw.code === "request_too_large" ? failure("invalid_name") : failure("invalid_request");
  }
  const input = patchSchema.safeParse(raw.body);
  if (!input.success) return failure(botManagementInputFailure(input.error.issues));
  const { name, job, look, color } = input.data;

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("unauthenticated");
  const gated = await enforceRateLimit("botManagement", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  if (name !== undefined && job === undefined && look === undefined && color === undefined) {
    const { data, error } = await supabase.rpc("rename_bot", {
      p_bot_id: botId.data,
      p_name: name,
    });
    if (error) return failure(botManagementErrorFromDatabase(error, "invalid_name"));
    if (!data || data.id !== botId.data) return failure("server");
    return Response.json({ bot: { id: data.id, name: data.name } }, { headers });
  }

  const { data, error } = await supabase.rpc("set_bot_profile", {
    p_bot_id: botId.data,
    // Absent fields are left out, so the database leaves them as they are.
    ...(name === undefined ? {} : { p_name: name }),
    ...(job === undefined ? {} : { p_job: job }),
    ...(look === undefined ? {} : { p_look: look }),
    ...(color === undefined ? {} : { p_color: color }),
  });
  if (error) return failure(botManagementErrorFromDatabase(error, "invalid_request"));
  if (!data || data.id !== botId.data || !isBotLook(data.look) || !isBotColor(data.color)) {
    return failure("server");
  }
  const bot: BotProfile = {
    id: data.id,
    name: data.name,
    job: data.job,
    look: data.look,
    color: data.color,
  };
  return Response.json({ bot }, { headers });
}
