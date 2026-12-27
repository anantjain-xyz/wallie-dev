import "server-only";

import { randomUUID } from "node:crypto";

import { extensionForContentType, isUploadableImageMimeType } from "@/lib/storage/image-upload";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const workspaceAvatarBucket = "workspace-avatars";
export const maxWorkspaceAvatarBytes = 2 * 1024 * 1024;

/** Uses the checked type only: the file name is user input and must not reach the object path. */
export function buildWorkspaceAvatarPath(workspaceId: string, file: File) {
  return `${workspaceId}/${randomUUID()}.${extensionForContentType(file.type)}`;
}

export function validateWorkspaceAvatarFile(file: File) {
  if (!isUploadableImageMimeType(file.type)) {
    throw new Error("Upload a PNG, JPEG, or WebP image.");
  }

  if (file.size > maxWorkspaceAvatarBytes) {
    throw new Error("Workspace avatars must stay under 2 MB.");
  }
}

export function getWorkspaceAvatarUrl(path: string | null) {
  if (!path) {
    return null;
  }

  const supabase = createSupabaseAdminClient();
  const {
    data: { publicUrl },
  } = supabase.storage.from(workspaceAvatarBucket).getPublicUrl(path);

  return publicUrl;
}
