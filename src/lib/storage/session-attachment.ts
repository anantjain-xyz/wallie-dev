import "server-only";

import { randomUUID } from "node:crypto";

import { maxSessionAttachmentBytes } from "@/lib/storage/contracts";
import {
  extensionForContentType,
  normalizeImageFileName,
  validateImageFile,
} from "@/lib/storage/image-upload";

export const sessionAttachmentBucket = "session-attachments";
export { sessionAttachmentExpiryMs } from "@/lib/storage/contracts";

export function createSessionAttachmentIdentity(workspaceId: string, contentType: string) {
  const id = randomUUID();
  return {
    id,
    storagePath: `${workspaceId}/${id}.${extensionForContentType(contentType)}`,
  };
}

export function normalizeSessionAttachmentFileName(fileName: string, contentType: string) {
  return normalizeImageFileName(fileName, contentType);
}

export function validateSessionAttachmentFile(file: File, bytes: Buffer) {
  validateImageFile(file, bytes, maxSessionAttachmentBytes, {
    tooLarge: "Session images must stay under 4 MB each.",
  });
}

export { extensionForContentType };
