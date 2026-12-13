import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import { SANDBOX_PROVIDER_IDS, type SandboxProvider } from "@/lib/sandbox/types";

// Kept local so client bundles don't pull in the provider contracts.
const providerLabels: Record<SandboxProvider, string> = {
  daytona: "Daytona",
  e2b: "E2B",
  vercel: "Vercel Sandbox",
};

const NO_SANDBOX_MESSAGE =
  "Connect a sandbox provider for this workspace before signing in with ChatGPT. A Codex access token or OpenAI API key doesn’t need a sandbox.";

type CodexAuthSandboxSettings = Pick<
  SandboxSettingsResponse,
  "activeProvider" | "connections" | "enabledProviders"
>;

export class CodexAuthSandboxUnavailableError extends Error {
  constructor(message = NO_SANDBOX_MESSAGE) {
    super(message);
    this.name = "CodexAuthSandboxUnavailableError";
  }
}

/**
 * The sandbox provider ChatGPT (Codex device) sign-in runs on, or null when
 * none qualifies. The server and the UI both decide readiness with this, from
 * the connection previews: the active provider when it is connected, otherwise
 * the first connected, enabled provider in the fixed provider order. Previews
 * already apply the deployment policy (a Daytona API URL outside the allowlist
 * reads as an `error` connection), so policy-rejected connections never qualify.
 */
export function selectCodexAuthSandboxProvider(
  settings: CodexAuthSandboxSettings,
): SandboxProvider | null {
  const enabled = SANDBOX_PROVIDER_IDS.filter((provider) =>
    settings.enabledProviders.includes(provider),
  );
  const ordered = [
    ...enabled.filter((provider) => provider === settings.activeProvider),
    ...enabled.filter((provider) => provider !== settings.activeProvider),
  ];
  return ordered.find((provider) => settings.connections[provider]?.status === "connected") ?? null;
}

/** Why no sandbox qualifies, naming what is wrong with the saved default connection. */
export function codexAuthSandboxUnavailableMessage(settings: CodexAuthSandboxSettings): string {
  const provider = settings.activeProvider;
  const connection = settings.connections[provider];
  if (!connection) return NO_SANDBOX_MESSAGE;
  const label = providerLabels[provider];
  const detail = !settings.enabledProviders.includes(provider)
    ? `${label} is disabled in this Wallie deployment.`
    : connection.status !== "connected"
      ? (connection.lastValidationError ??
        `The saved ${label} connection is invalid. Reconnect it.`)
      : null;
  if (!detail) return NO_SANDBOX_MESSAGE;
  return `${/[.!?]$/.test(detail.trim()) ? detail.trim() : `${detail.trim()}.`} ${NO_SANDBOX_MESSAGE}`;
}
