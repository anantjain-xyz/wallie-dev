import { z } from "zod";

import {
  BOT_BRIEF_LIMITS,
  BOT_BRIEFS_ERROR_STATUS,
  type BotBriefsErrorCode,
  type BotBriefsPayload,
  type BotBriefsSaved,
} from "@/features/bots/bot-briefs-contracts";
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
    enabled: z.boolean(),
    expectedRevision: z.number().int().min(0).max(2_147_483_647),
  })
  .strict();
const botSchema = z.object({
  is_default: z.boolean(),
  briefs_enabled: z.boolean(),
  briefs_revision: z.number().int().nonnegative(),
});
const savedSchema = z.object({
  briefs_enabled: z.boolean(),
  briefs_revision: z.number().int().nonnegative(),
  canceled_turns: z.number().int().nonnegative(),
});

/** `set_bot_briefs` SQLSTATEs. A bot the viewer does not own reads as missing. */
const DATABASE_CODES: Record<string, BotBriefsErrorCode> = {
  "42501": "not_found",
  PT403: "not_default_bot",
  PT409: "stale",
  "22023": "invalid_request",
  P0010: "workspace_deleting",
};

const MESSAGES = {
  not_found: "Bot not found.",
  not_default_bot: "Only the default bot writes briefs.",
  stale: "The setting changed since it was read.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not save the setting.",
} as const satisfies Record<BotBriefsErrorCode, string>;

function failure(code: BotBriefsErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_BRIEFS_ERROR_STATUS[code], headers },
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
 * The viewer's Briefs switch on their default bot, its revision, and how many
 * brief turns were queued in the last 24 hours. Through RLS: only the owner
 * reads the bot; another member's bot reads as missing.
 */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;
  const { supabase } = authorized;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [bot, turns] = await Promise.all([
    supabase
      .from("bots")
      .select("is_default, briefs_enabled, briefs_revision")
      .eq("id", ids.data.botId)
      .maybeSingle(),
    supabase
      .from("bot_turns")
      .select("id", { count: "exact", head: true })
      .eq("bot_id", ids.data.botId)
      .not("brief_of_message_id", "is", null)
      .gt("created_at", since),
  ]);
  if (bot.error || turns.error) return failure("server");
  if (!bot.data) return failure("not_found");
  const parsed = botSchema.safeParse(bot.data);
  if (!parsed.success) return failure("server");
  if (!parsed.data.is_default) return failure("not_default_bot");
  const body: BotBriefsPayload = {
    enabled: parsed.data.briefs_enabled,
    revision: parsed.data.briefs_revision,
    lastDay: { queued: turns.count ?? 0, cap: BOT_BRIEF_LIMITS.perBotRollingDay },
  };
  return Response.json(body, { headers });
}

/**
 * Turns briefs on or off. `expectedRevision` is the revision the viewer last
 * read; `set_bot_briefs` refuses a change over a newer one (409 `stale`) and
 * treats setting the stored value again as success.
 */
export async function PUT(request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) return failure("invalid_request");
  const input = putSchema.safeParse(raw.body);
  if (!input.success) return failure("invalid_request");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("set_bot_briefs", {
    p_bot_id: ids.data.botId,
    p_enabled: input.data.enabled,
    p_expected_revision: input.data.expectedRevision,
  });
  if (error) return failure((error.code && DATABASE_CODES[error.code]) || "server");
  const saved = savedSchema.safeParse(data);
  if (!saved.success) return failure("server");
  const body: BotBriefsSaved = {
    enabled: saved.data.briefs_enabled,
    revision: saved.data.briefs_revision,
    canceledTurns: saved.data.canceled_turns,
  };
  return Response.json(body, { headers });
}
