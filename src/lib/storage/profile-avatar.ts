import "server-only";

import { randomUUID } from "node:crypto";

import { extensionForContentType } from "@/lib/storage/image-upload";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const profileAvatarBucket = "profile-avatars";

export function buildProfileAvatarPath(userId: string, file: File) {
  return `${userId}/${randomUUID()}.${extensionForContentType(file.type)}`;
}

export function getProfileAvatarUrl(path: string) {
  const supabase = createSupabaseAdminClient();
  const {
    data: { publicUrl },
  } = supabase.storage.from(profileAvatarBucket).getPublicUrl(path);

  return publicUrl;
}
