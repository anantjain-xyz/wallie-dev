import { describe, expect, it } from "vitest";

import { onboardingData, verificationData } from "@/features/onboarding/fixtures";
import { buildVerifyChecklist } from "@/features/onboarding/runtime-readiness";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import type { SandboxProvider } from "@/lib/sandbox/types";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";

const names = { daytona: "Daytona", e2b: "E2B", vercel: "Vercel Sandbox" };
const providers = ["vercel", "e2b", "daytona"] as const satisfies readonly SandboxProvider[];
type Connection = "connected" | "error" | "none";
type Workspace = {
  connections: Record<SandboxProvider, Connection>;
  defaultProvider: SandboxProvider;
  enabled: SandboxProvider[];
};

/** Every default provider, saved connection state and deployment-enabled set: 648 workspaces. */
const workspaces: Workspace[] = [];
const states = ["none", "connected", "error"] as const;
for (const defaultProvider of providers)
  for (const vercel of states)
    for (const e2b of states)
      for (const daytona of states)
        for (let mask = 0; mask < 8; mask += 1)
          workspaces.push({
            connections: { daytona, e2b, vercel },
            defaultProvider,
            enabled: providers.filter((_, index) => mask & (1 << index)),
          });

function settingsOf({ connections, defaultProvider, enabled }: Workspace) {
  const base = onboardingData().sandboxSettings;
  const saved = (status: "connected" | "error") => ({
    connectionRevision: "revision-1",
    lastValidatedAt: null,
    lastValidationError: status === "error" ? "Provider said no." : null,
    status,
    updatedAt: "2026-05-16T18:00:00.000Z",
    workspaceId: "workspace-1",
  });
  const { daytona, e2b, vercel } = connections;
  return {
    ...base,
    activeProvider: defaultProvider,
    connections: {
      daytona:
        daytona === "none"
          ? null
          : { ...saved(daytona), apiKeyPreview: null, apiUrl: "https://example.com", target: null },
      e2b: e2b === "none" ? null : { ...saved(e2b), apiKeyPreview: "key_1", template: null },
      vercel: vercel === "none" ? null : { ...base.connections.vercel!, ...saved(vercel) },
    },
    enabledProviders: enabled,
  } satisfies SandboxSettingsResponse;
}

describe("sandbox connection health", () => {
  // Fix: a3308726 (#919)
  it("is connected exactly when the default provider is enabled and its saved connection is connected", () => {
    for (const workspace of workspaces) {
      const { connections, defaultProvider, enabled } = workspace;
      expect(
        deriveActiveSandboxConnectionHealth(settingsOf(workspace)).connected,
        JSON.stringify(workspace),
      ).toBe(enabled.includes(defaultProvider) && connections[defaultProvider] === "connected");
    }
  });

  // Fix: 83c53d0d (#1243)
  it("names only providers with a saved connection or a disabled default, and says to set a default exactly when only another provider is connected", () => {
    for (const workspace of workspaces) {
      const { connections, defaultProvider, enabled } = workspace;
      const data = verificationData();
      const { detail } = buildVerifyChecklist({
        agentConfig: data.agentConfig,
        health: {
          ...data.setupHealth,
          sandboxConnection: deriveActiveSandboxConnectionHealth(settingsOf(workspace)),
        },
        onboarding: data.onboarding,
      }).find((item) => item.id === "sandbox-connection")!;
      const usable = providers.filter(
        (provider) => enabled.includes(provider) && connections[provider] === "connected",
      );
      const input = `${JSON.stringify(workspace)}: ${detail}`;
      for (const provider of providers) {
        const known =
          connections[provider] !== "none" ||
          (provider === defaultProvider && !enabled.includes(provider));
        if (!known) expect(detail, input).not.toContain(names[provider]);
      }
      const onlyOthers = usable.length > 0 && !usable.includes(defaultProvider);
      expect(/\bset .* as the workspace default/iu.test(detail), input).toBe(onlyOthers);
    }
  });
});
