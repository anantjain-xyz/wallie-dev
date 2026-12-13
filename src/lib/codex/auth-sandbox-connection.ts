import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  CodexAuthSandboxUnavailableError,
  codexAuthSandboxUnavailableMessage,
  selectCodexAuthSandboxProvider,
} from "@/lib/codex/auth-sandbox-selection";
import {
  loadWorkspaceSandboxConnection,
  loadWorkspaceSandboxOverview,
  SandboxConnectionInvalidError,
} from "@/lib/sandbox-connections/server";
import type { SandboxConnection, SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

/**
 * Device sign-in only needs a short-lived sandbox to run `codex login`, so any
 * connected provider works. The provider is chosen from the connection
 * previews, which hold no secrets; only the chosen provider's credentials are
 * decrypted.
 */
export async function loadCodexAuthSandboxConnection(
  admin: SupabaseClient<Database>,
  workspaceId: string,
): Promise<{ connection: SandboxConnection; provider: SandboxProvider }> {
  const overview = await loadWorkspaceSandboxOverview(admin, workspaceId);
  const provider = selectCodexAuthSandboxProvider(overview);
  if (!provider) {
    throw new CodexAuthSandboxUnavailableError(codexAuthSandboxUnavailableMessage(overview));
  }

  let record: Awaited<ReturnType<typeof loadWorkspaceSandboxConnection>>;
  try {
    record = await loadWorkspaceSandboxConnection(admin, workspaceId, provider);
  } catch (error) {
    if (error instanceof SandboxConnectionInvalidError) {
      throw new CodexAuthSandboxUnavailableError(error.message);
    }
    throw error;
  }
  // The connection changed between the preview and this read.
  if (record?.preview?.status !== "connected") throw new CodexAuthSandboxUnavailableError();
  return { connection: record.connection, provider };
}
