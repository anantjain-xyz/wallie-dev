import { z } from "zod";

import {
  BOT_SETTINGS_ERROR_STATUS,
  type BotInstructionsSaved,
  type BotSettingsErrorCode,
} from "@/features/bots/bot-settings-contracts";
import { readBotSettings } from "@/features/bots/bot-settings.server";
import { BOT_INSTRUCTIONS_MAX_CHARACTERS } from "@/lib/bots/contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const paramsSchema = z.object({ botId: z.string().uuid() });
// Up to four UTF-8 bytes per code point plus JSON escaping, and room for line
// ending and edge whitespace the RPC trims; the RPC enforces the exact limit.
const MAX_BODY_BYTES = BOT_INSTRUCTIONS_MAX_CHARACTERS * 6 + 4096;
const putSchema = z
  .object({
    instructions: z.string(),
    expectedRevision: z.number().int().min(0).max(2_147_483_647),
  })
  .strict();
const savedSchema = z.object({
  instructions_md: z.string(),
  instructions_revision: z.number().int().nonnegative(),
});

/** `set_bot_instructions` SQLSTATEs. A bot the viewer does not own reads as missing. */
const DATABASE_CODES: Record<string, BotSettingsErrorCode> = {
  "42501": "not_found",
  PT409: "stale",
  "22023": "invalid_instructions",
  P0003: "archived",
  P0010: "workspace_deleting",
};

const MESSAGES = {
  not_found: "Bot not found.",
  stale: "The instructions changed since they were read.",
  invalid_instructions:
    "Instructions can have at most 20,000 characters and no control characters.",
  archived: "This bot is archived.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not save the instructions.",
} as const satisfies Record<BotSettingsErrorCode, string>;

function failure(code: BotSettingsErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_SETTINGS_ERROR_STATUS[code], headers },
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

/** The viewer's bot instructions with their revision, and what the bot used. */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;
  try {
    const settings = await readBotSettings(authorized.supabase, ids.data.botId);
    if (!settings) return failure("not_found");
    return Response.json(settings, { headers });
  } catch {
    return Response.json(
      { code: "server", error: "Could not load the settings." },
      { status: 500, headers },
    );
  }
}

/**
 * Replaces the viewer's bot instructions. `expectedRevision` is the revision
 * the viewer last read; `set_bot_instructions` refuses a save over a newer one
 * (409 `stale`) and treats saving the stored text again as success.
 */
export async function PUT(request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) {
    return raw.code === "request_too_large"
      ? failure("invalid_instructions")
      : failure("invalid_request");
  }
  const input = putSchema.safeParse(raw.body);
  if (!input.success) return failure("invalid_request");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("set_bot_instructions", {
    p_bot_id: ids.data.botId,
    p_instructions_md: input.data.instructions,
    p_expected_revision: input.data.expectedRevision,
  });
  if (error) return failure((error.code && DATABASE_CODES[error.code]) || "server");
  const saved = savedSchema.safeParse(data);
  if (!saved.success) return failure("server");
  const body: BotInstructionsSaved = {
    instructions: saved.data.instructions_md,
    instructionsRevision: saved.data.instructions_revision,
  };
  return Response.json(body, { headers });
}
