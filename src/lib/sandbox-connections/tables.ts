import type { SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

/** The table that stores each provider's workspace connection. */
export const sandboxConnectionTables = {
  daytona: "workspace_daytona_sandbox_connections",
  e2b: "workspace_e2b_sandbox_connections",
  vercel: "workspace_vercel_sandbox_connections",
} as const satisfies Record<SandboxProvider, keyof Database["public"]["Tables"]>;
