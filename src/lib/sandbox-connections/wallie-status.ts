import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import { loadWorkspaceSandboxOverview } from "@/lib/sandbox-connections/server";
import { providerLabel } from "@/lib/sandbox/provider-contract";
import type { SandboxProvider } from "@/lib/sandbox/types";

export function mapWallieSandboxConnectionStatus(
  overview: SandboxSettingsResponse,
  provider: SandboxProvider = overview.activeProvider,
) {
  const connection = overview.connections[provider];

  if (!overview.enabledProviders.includes(provider)) {
    return {
      connected: false,
      connectionRevision: connection ? String(connection.connectionRevision) : null,
      lastValidationError: `${providerLabel(provider)} is disabled in this Wallie deployment. Switch to an enabled sandbox provider.`,
      provider,
      providerLabel: providerLabel(provider),
      status: "error" as const,
    };
  }

  if (!connection) {
    return {
      connected: false,
      connectionRevision: null,
      lastValidationError: null,
      provider,
      providerLabel: providerLabel(provider),
      status: "missing" as const,
    };
  }

  return {
    connected: connection.status === "connected",
    connectionRevision: String(connection.connectionRevision),
    lastValidationError: connection.lastValidationError,
    provider,
    providerLabel: providerLabel(provider),
    status: connection.status,
  };
}

export async function loadWallieSandboxConnectionStatus(
  admin: Parameters<typeof loadWorkspaceSandboxOverview>[0],
  workspaceId: string,
  requestedProvider?: SandboxProvider,
) {
  return mapWallieSandboxConnectionStatus(
    await loadWorkspaceSandboxOverview(admin, workspaceId),
    requestedProvider,
  );
}
