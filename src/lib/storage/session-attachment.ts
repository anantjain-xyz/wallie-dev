import "server-only";

import { randomUUID } from "node:crypto";

import { maxSessionAttachmentBytes } from "@/lib/storage/contracts";
import { extensionForContentType, validateImageFile } from "@/lib/storage/image-upload";

export const sessionAttachmentBucket = "session-attachments";

export function createSessionAttachmentIdentity(workspaceId: string, contentType: string) {
  const id = randomUUID();
  return {
    id,
    storagePath: `${workspaceId}/${id}.${extensionForContentType(contentType)}`,
  };
}

export function validateSessionAttachmentFile(file: File, bytes: Buffer) {
  validateImageFile(
    file,
    bytes,
    maxSessionAttachmentBytes,
    "Session images must stay under 4 MB each.",
  );
}
