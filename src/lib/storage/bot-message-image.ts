import "server-only";

import { randomUUID } from "node:crypto";

import { BOT_MESSAGE_IMAGE_MAX_BYTES } from "@/lib/bots/image-contracts";
import { extensionForContentType, validateImageFile } from "@/lib/storage/image-upload";

export const botMessageImageBucket = "bot-message-images";

/** A new image id and its object path, `<workspace id>/<bot id>/<image id>.<ext>`. */
export function createBotMessageImageIdentity(
  workspaceId: string,
  botId: string,
  contentType: string,
) {
  const id = randomUUID();
  return {
    id,
    storagePath: `${workspaceId}/${botId}/${id}.${extensionForContentType(contentType)}`,
  };
}

export function validateBotMessageImageFile(file: File, bytes: Buffer) {
  validateImageFile(file, bytes, BOT_MESSAGE_IMAGE_MAX_BYTES, {
    tooLarge: "Images can be up to 4 MB each.",
  });
}
