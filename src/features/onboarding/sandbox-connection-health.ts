import type { OnboardingSetupHealth } from "@/lib/onboarding/contracts";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";

const providerLabels = { daytona: "Daytona", e2b: "E2B", vercel: "Vercel Sandbox" };

export function deriveActiveSandboxConnectionHealth(
  settings: SandboxSettingsResponse,
): OnboardingSetupHealth["sandboxConnection"] {
  const provider = settings.activeProvider;
  const connection = settings.connections[provider];
  const providerLabel = providerLabels[provider];
  const enabled = settings.enabledProviders.includes(provider);
  const { daytona, e2b, vercel } = settings.connections;
  const displayName =
    provider === "vercel"
      ? (vercel?.projectName ?? (vercel ? "Connected project · name unavailable" : null))
      : provider === "e2b"
        ? (e2b?.apiKeyPreview ?? null)
        : (daytona?.target ?? daytona?.apiUrl ?? null);

  return {
    connected: enabled && connection?.status === "connected",
    connectionRevision: connection?.connectionRevision ?? null,
    displayName,
    lastValidationError: enabled
      ? (connection?.lastValidationError ?? null)
      : `${providerLabel} is disabled in this Wallie deployment. Switch to an enabled sandbox provider.`,
    provider,
    providerLabel,
    status: enabled ? (connection?.status ?? "missing") : "error",
    updatedAt: connection?.updatedAt ?? null,
  };
}
