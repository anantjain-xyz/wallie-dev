import { describe, expect, it } from "vitest";

import {
  deriveActiveSandboxConnectionHealth,
  sandboxConnectionDetail,
} from "@/features/onboarding/sandbox-connection-health";
import { executionStepBlocker } from "@/features/onboarding/verification-presentation";
import { buildVerifyChecklist } from "@/features/onboarding/runtime-readiness";
import { sandboxStepData } from "@/features/onboarding/fixtures";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";

const timestamp = "2026-07-22T00:00:00.000Z";
const e2b = {
  apiKeyPreview: "e2b_…1234",
  connectionRevision: "revision-e2b",
  lastValidatedAt: timestamp,
  lastValidationError: null,
  status: "connected" as const,
  template: null,
  updatedAt: timestamp,
  workspaceId: "workspace-1",
};
const daytona = {
  ...e2b,
  apiKeyPreview: "daytona_…1234",
  apiUrl: "https://app.daytona.io/api",
  connectionRevision: "revision-daytona",
  target: "us",
};
const vercel = {
  connectionRevision: "revision-vercel",
  lastValidatedAt: timestamp,
  lastValidationError: null,
  projectId: "prj_123",
  projectName: "wallie-sandboxes",
  status: "connected" as const,
  teamId: "team_123",
  tokenPreview: "vca_…1234",
  updatedAt: timestamp,
  workspaceId: "workspace-1",
};

function settings(overrides: Partial<SandboxSettingsResponse> = {}): SandboxSettingsResponse {
  return {
    activeProvider: "vercel",
    connections: { daytona: null, e2b: null, vercel: null },
    enabledProviders: ["vercel", "e2b", "daytona"],
    revision: 1,
    updatedAt: null,
    ...overrides,
  };
}

const runtime = {
  hasInvalidDrafts: false,
  hasUnsavedDrafts: false,
  readiness: { canComplete: true, requirements: [] } as never,
};

describe("deriveActiveSandboxConnectionHealth", () => {
  it("lists every connected, enabled provider in display order", () => {
    const health = deriveActiveSandboxConnectionHealth(
      settings({
        connections: { daytona, e2b, vercel: { ...vercel, status: "error" } },
        enabledProviders: ["vercel", "e2b"],
      }),
    );

    expect(health.connected).toBe(false);
    expect(health.anyConnected).toBe(true);
    expect(health.connectedProviders).toEqual(["e2b"]);
  });

  it("reports nothing connected for a fresh workspace", () => {
    const health = deriveActiveSandboxConnectionHealth(settings());

    expect(health).toMatchObject({
      anyConnected: false,
      connectedProviders: [],
      status: "missing",
    });
  });
});

describe("sandboxConnectionDetail", () => {
  it("asks for any provider when nothing is connected", () => {
    expect(sandboxConnectionDetail(deriveActiveSandboxConnectionHealth(settings()))).toBe(
      "Connect a sandbox provider before running Wallie sessions.",
    );
  });

  it("names the connected provider and its target", () => {
    expect(
      sandboxConnectionDetail(
        deriveActiveSandboxConnectionHealth(
          settings({ activeProvider: "e2b", connections: { daytona: null, e2b, vercel: null } }),
        ),
      ),
    ).toBe("Connected to E2B (e2b_…1234).");
  });

  it("points at connected providers that aren't the default", () => {
    expect(
      sandboxConnectionDetail(
        deriveActiveSandboxConnectionHealth(
          settings({ connections: { daytona, e2b, vercel: null } }),
        ),
      ),
    ).toBe(
      "E2B and Daytona are connected but aren’t the workspace default. Set one as the workspace default before running Wallie sessions.",
    );
  });

  it("keeps provider-specific copy for a failing default", () => {
    expect(
      sandboxConnectionDetail(
        deriveActiveSandboxConnectionHealth(
          settings({ connections: { daytona: null, e2b, vercel: { ...vercel, status: "error" } } }),
        ),
      ),
    ).toBe(
      "Wallie couldn’t validate the saved Vercel Sandbox connection. Review or replace it. Or set E2B as the workspace default.",
    );
  });
});

describe("executionStepBlocker", () => {
  function blocker(step: "runtime" | "sandbox", sandboxSettings: SandboxSettingsResponse) {
    const data = sandboxStepData();
    data.sandboxSettings = sandboxSettings;
    data.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(sandboxSettings);
    const checklist = buildVerifyChecklist({
      agentConfig: data.agentConfig,
      health: data.setupHealth,
      onboarding: data.onboarding,
    });
    return executionStepBlocker(step, runtime, checklist, data.setupHealth.sandboxConnection);
  }

  it("stays quiet on the Sandbox step until something is saved", () => {
    expect(blocker("sandbox", settings())).toBeNull();
    expect(blocker("runtime", settings())).toBe(
      "Connect a sandbox provider before running Wallie sessions.",
    );
  });

  it("explains a failing default or a connected non-default on the Sandbox step", () => {
    expect(
      blocker(
        "sandbox",
        settings({
          connections: { daytona: null, e2b: null, vercel: { ...vercel, status: "error" } },
        }),
      ),
    ).toBe("Wallie couldn’t validate the saved Vercel Sandbox connection. Review or replace it.");
    expect(
      blocker("sandbox", settings({ connections: { daytona: null, e2b, vercel: null } })),
    ).toBe(
      "E2B is connected but isn’t the workspace default. Set it as the workspace default before running Wallie sessions.",
    );
  });

  it("uses the provider-neutral checklist id and label", () => {
    const data = sandboxStepData();
    const item = buildVerifyChecklist({
      agentConfig: data.agentConfig,
      health: data.setupHealth,
      onboarding: data.onboarding,
    }).find((entry) => entry.id === "sandbox-connection");

    expect(item).toMatchObject({ label: "Sandbox connected", passed: false, step: "sandbox" });
  });
});
