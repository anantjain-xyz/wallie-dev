import { parseSupabasePublicEnv } from "@/env/client";

export type SupabasePublicConfig = Readonly<{
  publishableKey: string;
  url: string;
}>;

export function resolveSupabasePublicConfig(
  input: Record<string, string | undefined> = process.env,
): SupabasePublicConfig {
  const env = parseSupabasePublicEnv(input);

  return {
    publishableKey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    url: env.NEXT_PUBLIC_SUPABASE_URL,
  };
}

/**
 * Session cookies are `Secure` when the app's own URL is https. Neither the
 * request's scheme (a proxy may end TLS) nor NODE_ENV (a self-hosted production
 * build can run over http) says that. Without an app URL they are not `Secure`,
 * because a browser drops such a cookie on http.
 */
export function supabaseCookieOptions(input: Record<string, string | undefined> = process.env) {
  return { secure: URL.parse(input.NEXT_PUBLIC_APP_URL ?? "")?.protocol === "https:" };
}
