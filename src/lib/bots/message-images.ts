import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";
import { botMessageImageBucket } from "@/lib/storage/bot-message-image";
import { hasExpectedImageSignature } from "@/lib/storage/image-upload";

import type { BotLogMessage } from "./contracts";
import { BOT_MESSAGE_IMAGE_MAX_BYTES, parseBotMessageImages } from "./image-contracts";
import type { BotUserContentPart } from "./openrouter";

type Admin = SupabaseClient<Database>;

/** Image bytes one model call may carry: the four images of one message at their largest. */
export const BOT_MODEL_CALL_MAX_IMAGE_BYTES = 4 * BOT_MESSAGE_IMAGE_MAX_BYTES;

/**
 * The member messages a turn answers: those after the newest bot message of
 * the window (the turn's own member messages, or the failed turn's on a retry).
 */
export function answeredMemberMessages(rows: readonly BotLogMessage[]) {
  const lastBot = Math.max(
    0,
    ...rows.filter((row) => row.author === "bot").map((row) => row.sequence),
  );
  return rows.filter((row) => row.author === "user" && row.sequence > lastBot);
}

/**
 * Image parts for the member messages this turn answers, by sequence, as
 * `data:` URLs read from the bot's own stored images. Only rows attached to
 * that message of this bot are read; the bytes are checked against their type
 * again. An image that cannot be read, or that would pass the per-call byte
 * cap, is left out and the model sees its placeholder instead: a missing
 * image never fails the turn.
 */
export async function loadAnsweredImageParts(
  admin: Admin,
  botId: string,
  rows: readonly BotLogMessage[],
  signal: AbortSignal,
): Promise<Map<number, BotUserContentPart[]>> {
  const parts = new Map<number, BotUserContentPart[]>();
  const wanted = answeredMemberMessages(rows).flatMap((row) =>
    row.id ? parseBotMessageImages(row.payload).map((image) => ({ row, image })) : [],
  );
  if (wanted.length === 0) return parts;

  const { data, error } = await admin
    .from("bot_message_images")
    .select("id, message_id, content_type, storage_path")
    .eq("bot_id", botId)
    .eq("status", "attached")
    .in(
      "id",
      wanted.map(({ image }) => image.id),
    )
    .abortSignal(signal);
  if (error || !data) return parts;
  const stored = new Map(data.map((row) => [row.id, row]));

  // A message whose images cannot all be read keeps its placeholders, so the
  // model never sees part of what the member attached as if it were all.
  let budget = BOT_MODEL_CALL_MAX_IMAGE_BYTES;
  for (const row of answeredMemberMessages(rows)) {
    const images = wanted.filter((item) => item.row === row).map(({ image }) => image);
    if (images.length === 0) continue;
    const list: BotUserContentPart[] = [];
    let spent = 0;
    for (const image of images) {
      const found = stored.get(image.id);
      if (!found || found.message_id !== row.id || found.content_type !== image.contentType) break;
      if (spent + image.sizeBytes > budget) break;
      const downloaded = await admin.storage
        .from(botMessageImageBucket)
        .download(found.storage_path);
      signal.throwIfAborted();
      if (downloaded.error || !downloaded.data) break;
      const bytes = new Uint8Array(await downloaded.data.arrayBuffer());
      if (
        bytes.length < 1 ||
        spent + bytes.length > budget ||
        !hasExpectedImageSignature(bytes, image.contentType)
      ) {
        break;
      }
      spent += bytes.length;
      list.push({
        type: "image_url",
        image_url: {
          url: `data:${image.contentType};base64,${Buffer.from(bytes).toString("base64")}`,
        },
      });
    }
    if (list.length !== images.length) continue;
    budget -= spent;
    parts.set(row.sequence, list);
  }
  return parts;
}
