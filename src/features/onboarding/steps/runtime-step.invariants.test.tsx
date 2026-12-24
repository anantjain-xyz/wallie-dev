// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { sandboxStepData } from "@/features/onboarding/fixtures";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import type { SandboxProvider } from "@/lib/sandbox/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// The Agent step loads this panel with next/dynamic; import it before the first render waits on it.
beforeAll(async () => {
  await import("@/features/settings/codex-connection-panel");
});

const PROVIDERS: SandboxProvider[] = ["vercel", "e2b", "daytona"];
const CONNECTED_SETS = Array.from({ length: 2 ** PROVIDERS.length }, (_, mask) =>
  PROVIDERS.filter((_provider, index) => mask & (1 << index)),
);

function stepProps(activeProvider: SandboxProvider, connected: SandboxProvider[]) {
  const data = sandboxStepData();
  const preview = {
    connectionRevision: "revision",
    lastValidatedAt: null,
    lastValidationError: null,
    status: "connected" as const,
    updatedAt: "2026-12-01T00:00:00.000Z",
    workspaceId: data.workspace.id,
  };
  data.sandboxSettings.activeProvider = activeProvider;
  data.sandboxSettings.enabledProviders = PROVIDERS;
  data.sandboxSettings.connections = {
    daytona: connected.includes("daytona")
      ? { ...preview, apiKeyPreview: null, apiUrl: "https://app.daytona.io/api", target: null }
      : null,
    e2b: connected.includes("e2b") ? { ...preview, apiKeyPreview: null, template: null } : null,
    vercel: connected.includes("vercel")
      ? { ...preview, projectId: "p", projectName: null, teamId: "t", tokenPreview: null }
      : null,
  };
  data.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(data.sandboxSettings);
  data.onboarding.currentStep = "runtime";
  data.setupHealth.codexConnection = {
    ...data.setupHealth.codexConnection,
    checkedAt: new Date().toISOString(),
    connected: false,
    credentialType: null,
    status: "missing",
  };
  const props: OnboardingStepProps = {
    data,
    isSaving: false,
    onCompleteStep: async () => true,
    onDataChange: vi.fn(),
    onRefresh: async () => true,
    onRepositoryOnboardingChange: vi.fn(),
    onRepositorySetupMessage: vi.fn(),
    onSelectGithubRepository: async () => true,
    onSelectStep: vi.fn(),
  };
  return props;
}

describe("the onboarding Agent step", { timeout: 30_000 }, () => {
  // Fix: 709a7ddf (#1256)
  it("offers ChatGPT sign-in exactly when some provider is connected, whichever is the default", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const wrong = [];
    for (const activeProvider of PROVIDERS) {
      for (const connected of CONNECTED_SETS) {
        render(<RuntimeStep {...stepProps(activeProvider, connected)} />);
        const button = await screen.findByRole(
          "button",
          { name: "Sign in with ChatGPT" },
          { timeout: 10_000 },
        );
        const offered = !button.hasAttribute("disabled");
        if (offered !== connected.length > 0) wrong.push({ activeProvider, connected, offered });
        cleanup();
      }
    }
    vi.unstubAllGlobals();
    expect(wrong).toEqual([]);
  });
});
