import type { AgentConfigEntry } from "@/app/api/agent-config/route";
import { applyGitHubSetupHealth } from "@/features/onboarding/repository-health";
import { withSavedAgentConfigKeys } from "@/features/onboarding/runtime-readiness";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import type { SettingsPageData } from "@/features/settings/data";
import type { CursorConnectionStatus } from "@/lib/cursor/contracts";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";

// Settings and onboarding keep these fields in the same shape, so the generic updaters serve both.
type SetupData = Pick<SettingsPageData, "agentConfig" | "sandboxSettings" | "setupHealth">;

export function applySandboxSettingsToData<Data extends SetupData>(
  current: Data,
  settings: SandboxSettingsResponse,
): Data {
  return {
    ...current,
    sandboxSettings: settings,
    setupHealth: {
      ...current.setupHealth,
      sandboxConnection: deriveActiveSandboxConnectionHealth(settings),
    },
  };
}

export function updateGithubInSettingsData(
  currentData: SettingsPageData,
  github: SettingsPageData["github"],
): SettingsPageData {
  return {
    ...currentData,
    github,
    setupHealth: applyGitHubSetupHealth(
      currentData.setupHealth,
      github,
      currentData.onboarding.selectedGithubRepositoryId,
    ),
  };
}

/** Every save stores a new version of the key, and `updatedAt` moves with it. */
function isNewerSecret(
  next: SettingsPageData["linearSecret"],
  current: SettingsPageData["linearSecret"],
) {
  if (!next || !current) return Boolean(next);
  return Date.parse(next.updatedAt) > Date.parse(current.updatedAt);
}

/** Only owners and admins save or delete secrets, so `secrets` is always the full list. */
export function updateSecretsInSettingsData(
  currentData: SettingsPageData,
  secrets: SettingsPageData["workspaceSecrets"],
): SettingsPageData {
  const linearSecret = secrets.find((secret) => secret.key === "LINEAR_API_KEY") ?? null;

  return {
    ...currentData,
    linearSecret,
    setupHealth: {
      ...currentData.setupHealth,
      // A connector is set up with one version of the key, so a new version leaves it behind.
      linearConnector:
        currentData.setupHealth.linearConnector &&
        isNewerSecret(linearSecret, currentData.linearSecret)
          ? "needs_reconnect"
          : currentData.setupHealth.linearConnector,
      linearKey: {
        configured: Boolean(linearSecret),
        status: linearSecret ? "present" : "missing",
        updatedAt: linearSecret?.updatedAt ?? null,
      },
      workspaceSecrets: {
        configuredKeys: [...new Set(secrets.map((secret) => secret.key))].sort(),
      },
    },
    workspaceSecrets: secrets,
  };
}

export function updateAgentConfigInSettingsData<Data extends SetupData>(
  currentData: Data,
  entries: AgentConfigEntry[],
): Data {
  const agentConfig = { ...currentData.agentConfig };
  for (const entry of entries) agentConfig[entry.key] = entry.value;
  const configuredKeys = withSavedAgentConfigKeys(
    currentData.setupHealth.agentConfig.configuredKeys,
    entries,
  );

  return {
    ...currentData,
    agentConfig,
    setupHealth: {
      ...currentData.setupHealth,
      agentConfig: {
        configured: configuredKeys.length > 0,
        configuredKeys,
        status: configuredKeys.length > 0 ? "present" : "missing",
        values: agentConfig,
      },
    },
  };
}

export function updateCursorConnectionInSettingsData<Data extends SetupData>(
  currentData: Data,
  status: CursorConnectionStatus,
): Data {
  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      cursorConnection: {
        accountEmail: status.accountEmail ?? null,
        checkedAt: status.checkedAt,
        connected: status.connected,
        expiresAt: status.expiresAt ?? null,
        reconnectRequired: status.reconnectRequired ?? false,
        status: status.connected
          ? "connected"
          : status.expired || status.reconnectRequired
            ? "expired"
            : "missing",
        updatedAt: status.updatedAt ?? null,
      },
    },
  };
}
