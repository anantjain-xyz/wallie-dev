import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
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
      displayName: null,
      lastValidationError: `${providerLabel(provider)} is disabled in this Wallie deployment. Switch to an enabled sandbox provider.`,
      provider,
      providerLabel: providerLabel(provider),
      projectId: null,
      projectName: null,
      status: "error" as const,
      teamId: null,
    };
  }

  if (!connection) {
    return {
      connected: false,
      connectionRevision: null,
      displayName: null,
      lastValidationError: null,
      provider,
      providerLabel: providerLabel(provider),
      projectId: null,
      projectName: null,
      status: "missing" as const,
      teamId: null,
    };
  }

  const vercel = provider === "vercel" ? overview.connections.vercel : null;
  return {
    connected: connection.status === "connected",
    connectionRevision: String(connection.connectionRevision),
    displayName:
      provider === "vercel"
        ? (vercel?.projectName ?? vercel?.projectId ?? null)
        : provider === "e2b"
          ? (overview.connections.e2b?.apiKeyPreview ?? null)
          : (overview.connections.daytona?.target ?? overview.connections.daytona?.apiUrl ?? null),
    lastValidationError: connection.lastValidationError,
    provider,
    providerLabel: providerLabel(provider),
    projectId: vercel?.projectId ?? null,
    projectName: vercel?.projectName ?? null,
    status: connection.status,
    teamId: vercel?.teamId ?? null,
  };
}
