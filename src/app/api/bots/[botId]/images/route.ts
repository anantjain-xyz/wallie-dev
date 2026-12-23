import { z } from "zod";

import type { BotMessageImage, BotMessageImageType } from "@/lib/bots/image-contracts";
import {
  BOT_MESSAGE_IMAGE_EXPIRY_MS,
  BOT_MESSAGE_IMAGE_MAX_BYTES,
} from "@/lib/bots/image-contracts";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  botMessageImageBucket,
  createBotMessageImageIdentity,
  validateBotMessageImageFile,
} from "@/lib/storage/bot-message-image";
import { normalizeImageFileName } from "@/lib/storage/image-upload";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const botIdSchema = z.string().uuid();
// The image plus multipart framing and the file name.
const MAX_REQUEST_BYTES = BOT_MESSAGE_IMAGE_MAX_BYTES + 64 * 1024;

function failure(status: number, code: string, error: string) {
  return Response.json({ code, error }, { status, headers });
}

/**
 * Uploads one image (multipart `file`) for the viewer's next message to their
 * bot. The bytes are checked here, stored with the service role, and the
 * `ready` row is what `post_bot_message` later attaches. Unsent images expire
 * after a day.
 */
export async function POST(request: Request, { params }: Params) {
  const botId = botIdSchema.safeParse((await params).botId);
  if (!botId.success) return failure(404, "not_found", "Bot not found.");

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure(401, "unauthenticated", "Unauthorized.");

  // Row level security shows a bot to its owner only.
  const { data: bot, error: botError } = await supabase
    .from("bots")
    .select("id, workspace_id, owner_member_id, status")
    .eq("id", botId.data)
    .maybeSingle();
  if (botError) return failure(500, "server", "Could not upload the image.");
  if (!bot) return failure(404, "not_found", "Bot not found.");
  if (bot.status === "archived") return failure(409, "archived", "This bot is archived.");

  const gated = await enforceRateLimit("botImages", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_REQUEST_BYTES) {
    return failure(413, "too_large", "Images can be up to 4 MB each.");
  }
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return failure(400, "invalid_request", "Invalid request.");
  }
  if (!(file instanceof File)) return failure(400, "invalid_request", "Choose an image to attach.");

  const bytes = Buffer.from(await file.arrayBuffer());
  try {
    validateBotMessageImageFile(file, bytes);
  } catch (error) {
    return failure(
      400,
      "invalid_image",
      error instanceof Error ? error.message : "That image cannot be attached.",
    );
  }

  const contentType = file.type as BotMessageImageType;
  const identity = createBotMessageImageIdentity(bot.workspace_id, bot.id, contentType);
  const fileName = normalizeImageFileName(file.name, contentType);
  const admin = createSupabaseAdminClient();
  const { error: uploadError } = await admin.storage
    .from(botMessageImageBucket)
    .upload(identity.storagePath, bytes, { contentType, upsert: false });
  if (uploadError) return failure(500, "server", "Wallie could not store that image.");

  const { error: insertError } = await admin.from("bot_message_images").insert({
    bot_id: bot.id,
    content_type: contentType,
    expires_at: new Date(Date.now() + BOT_MESSAGE_IMAGE_EXPIRY_MS).toISOString(),
    id: identity.id,
    original_filename: fileName,
    owner_member_id: bot.owner_member_id,
    size_bytes: bytes.length,
    status: "ready",
    storage_path: identity.storagePath,
    workspace_id: bot.workspace_id,
  });
  if (insertError) {
    // best-effort: no row references this object; the insert error is reported either way.
    await admin.storage.from(botMessageImageBucket).remove([identity.storagePath]);
    return failure(500, "server", "Wallie could not prepare that image.");
  }

  return Response.json(
    {
      image: { id: identity.id, fileName, contentType, sizeBytes: bytes.length },
    } satisfies { image: BotMessageImage },
    { status: 201, headers },
  );
}
