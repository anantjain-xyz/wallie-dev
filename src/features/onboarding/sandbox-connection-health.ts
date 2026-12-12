import type { OnboardingSetupHealth } from "@/lib/onboarding/contracts";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import type { SandboxProvider } from "@/lib/sandbox/types";

const providerLabels = { daytona: "Daytona", e2b: "E2B", vercel: "Vercel Sandbox" };
const providerOrder: SandboxProvider[] = ["vercel", "e2b", "daytona"];

type SandboxConnectionHealth = OnboardingSetupHealth["sandboxConnection"];

export function deriveActiveSandboxConnectionHealth(
  settings: SandboxSettingsResponse,
): SandboxConnectionHealth {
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
  const connectedProviders = providerOrder.filter(
    (candidate) =>
      settings.enabledProviders.includes(candidate) &&
      settings.connections[candidate]?.status === "connected",
  );

  return {
    anyConnected: connectedProviders.length > 0,
    connected: enabled && connection?.status === "connected",
    connectedProviders,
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

/** Connected providers that aren't the workspace default, so copy can point at "Set as workspace default". */
function otherConnectedProviderLabels(connection: SandboxConnectionHealth) {
  return connection.connectedProviders
    .filter((provider) => provider !== connection.provider)
    .map((provider) => providerLabels[provider]);
}

function joinLabels(labels: string[], conjunction: "and" | "or") {
  return labels.length <= 1
    ? (labels[0] ?? "")
    : `${labels.slice(0, -1).join(", ")} ${conjunction} ${labels[labels.length - 1]}`;
}

/** Provider-neutral readiness copy for the workspace's sandbox connection. */
export function sandboxConnectionDetail(connection: SandboxConnectionHealth): string {
  if (connection.connected) {
    return connection.displayName
      ? `Connected to ${connection.providerLabel} (${connection.displayName}).`
      : `Connected to ${connection.providerLabel}.`;
  }
  const others = otherConnectedProviderLabels(connection);
  if (connection.status === "error") {
    const problem = connection.lastValidationError?.includes("disabled in this Wallie deployment")
      ? connection.lastValidationError
      : `Wallie couldn’t validate the saved ${connection.providerLabel} connection. Review or replace it.`;
    return others.length
      ? `${problem} Or set ${joinLabels(others, "or")} as the workspace default.`
      : problem;
  }
  if (others.length) {
    return others.length > 1
      ? `${joinLabels(others, "and")} are connected but aren’t the workspace default. Set one as the workspace default before running Wallie sessions.`
      : `${others[0]} is connected but isn’t the workspace default. Set it as the workspace default before running Wallie sessions.`;
  }
  return "Connect a sandbox provider before running Wallie sessions.";
}
