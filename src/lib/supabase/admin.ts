import "server-only";

import { createClient } from "@supabase/supabase-js";

import { resolveSupabaseAdminConfig } from "@/lib/supabase/admin-config";
import type { Database } from "@/lib/supabase/database.types";
import { fetchWithStorageUploadSignal } from "./storage-upload-signal";

export function createSupabaseAdminClient(input: Record<string, string | undefined> = process.env) {
  const { secretKey, url } = resolveSupabaseAdminConfig(input);

  return createClient<Database>(url, secretKey, {
    global: { fetch: fetchWithStorageUploadSignal },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
