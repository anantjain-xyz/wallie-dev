import "server-only";

import { parseSupabaseAdminEnv } from "@/env/server";

export type SupabaseAdminConfig = Readonly<{
  secretKey: string;
  url: string;
}>;

export function resolveSupabaseAdminConfig(
  input: Record<string, string | undefined> = process.env,
): SupabaseAdminConfig {
  const env = parseSupabaseAdminEnv(input);

  return {
    secretKey: env.SUPABASE_SECRET_KEY,
    url: env.NEXT_PUBLIC_SUPABASE_URL,
  };
}
