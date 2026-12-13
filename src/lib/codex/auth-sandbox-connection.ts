import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  getEnabledSandboxProviders,
  loadWorkspaceSandboxConnection,
  loadWorkspaceSandboxSettings,
  SandboxConnectionInvalidError,
} from "@/lib/sandbox-connections/server";
import type { SandboxConnection, SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

export class CodexAuthSandboxUnavailableError extends Error {
  constructor() {
    super(
      "Connect a sandbox provider for this workspace before signing in with ChatGPT. A Codex access token or OpenAI API key doesn't need a sandbox.",
    );
    this.name = "CodexAuthSandboxUnavailableError";
  }
}

/**
 * Providers to try for ChatGPT device sign-in: the workspace's active provider
 * first, then every other enabled provider in the deployment's fixed order.
 */
export function codexAuthSandboxProviderOrder(
  activeProvider: SandboxProvider,
  enabledProviders: readonly SandboxProvider[],
): SandboxProvider[] {
  return [
    ...enabledProviders.filter((provider) => provider === activeProvider),
    ...enabledProviders.filter((provider) => provider !== activeProvider),
  ];
}

/**
 * Device sign-in only needs a short-lived sandbox to run `codex login`, so any
 * connected provider works. Prefer the active provider when it is connected,
 * otherwise use the first connected, enabled provider.
 */
export async function loadCodexAuthSandboxConnection(
  admin: SupabaseClient<Database>,
  workspaceId: string,
): Promise<{ connection: SandboxConnection; provider: SandboxProvider }> {
  const { activeProvider } = await loadWorkspaceSandboxSettings(admin, workspaceId);
  for (const provider of codexAuthSandboxProviderOrder(
    activeProvider,
    getEnabledSandboxProviders(),
  )) {
    let record: Awaited<ReturnType<typeof loadWorkspaceSandboxConnection>>;
    try {
      record = await loadWorkspaceSandboxConnection(admin, workspaceId, provider);
    } catch (error) {
      // A saved connection the deployment no longer accepts is skipped, not fatal.
      if (error instanceof SandboxConnectionInvalidError) continue;
      throw error;
    }
    if (record?.preview?.status === "connected") {
      return { connection: record.connection, provider };
    }
  }
  throw new CodexAuthSandboxUnavailableError();
}
