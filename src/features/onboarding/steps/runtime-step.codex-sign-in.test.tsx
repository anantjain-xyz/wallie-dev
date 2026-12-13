// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { sandboxStepData } from "@/features/onboarding/fixtures";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// The Agent step code-splits the Codex panel with next/dynamic, so the sign-in
// button appears only after that import resolves and the panel first renders.
// Import the module up front so the first test does not pay for transforming
// its module graph while waiting for the button, and give the remaining wait
// (the panel's first render) a timeout well above the 1 s default, which a
// loaded machine exceeded.
beforeAll(async () => {
  await import("@/features/settings/codex-connection-panel");
});

const PANEL_TIMEOUT_MS = 10_000;

function findSignInButton() {
  return screen.findByRole(
    "button",
    { name: "Sign in with ChatGPT" },
    { timeout: PANEL_TIMEOUT_MS },
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderRuntimeStep(
  connected: "e2b" | null,
  adjust?: (data: ReturnType<typeof sandboxStepData>) => void,
) {
  const data = sandboxStepData(connected);
  adjust?.(data);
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
    onCompleteStep: vi.fn(async () => true),
    onDataChange: vi.fn(),
    onRefresh: vi.fn(async () => true),
    onRepositoryOnboardingChange: vi.fn(),
    onRepositorySetupMessage: vi.fn(),
    onSelectGithubRepository: vi.fn(async () => true),
    onSelectStep: vi.fn(),
  };
  vi.stubGlobal("fetch", vi.fn());
  render(<RuntimeStep {...props} />);
  return data;
}

describe("Agent step ChatGPT sign-in gating", { timeout: 2 * PANEL_TIMEOUT_MS }, () => {
  it("enables ChatGPT sign-in when a sandbox other than the workspace default is connected", async () => {
    const data = renderRuntimeStep("e2b");
    expect(data.setupHealth.sandboxConnection.provider).toBe("vercel");
    expect(data.setupHealth.sandboxConnection.connected).toBe(false);

    expect(await findSignInButton()).toBeEnabled();
    expect(
      screen.queryByText(/before signing in with ChatGPT/, { exact: false }),
    ).not.toBeInTheDocument();
  });

  it("keeps ChatGPT sign-in blocked when the only connection is one the server would reject", async () => {
    renderRuntimeStep(null, (data) => {
      // Previews mark a Daytona URL outside the deployment allowlist as an errored connection.
      data.sandboxSettings.connections.daytona = {
        apiKeyPreview: "dtn_…1234",
        apiUrl: "https://daytona.internal.test/api",
        connectionRevision: "revision-daytona-1",
        lastValidatedAt: null,
        lastValidationError: "Daytona API URL is not allowed by this Wallie deployment.",
        status: "error",
        target: null,
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: data.workspace.id,
      };
      data.sandboxSettings.connections.e2b = {
        apiKeyPreview: "e2b_…9f3a",
        connectionRevision: "revision-e2b-1",
        lastValidatedAt: null,
        lastValidationError: null,
        status: "connected",
        template: null,
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: data.workspace.id,
      };
      data.sandboxSettings.enabledProviders = ["vercel", "daytona"];
    });

    expect(await findSignInButton()).toBeDisabled();
  });

  it("asks for any sandbox provider when none is connected", async () => {
    renderRuntimeStep(null);

    expect(await findSignInButton()).toBeDisabled();
    expect(screen.getByRole("link", { name: "a sandbox provider" })).toHaveAttribute(
      "href",
      "#sandbox",
    );
    expect(screen.queryByText(/Vercel/)).not.toBeInTheDocument();
  });
});
