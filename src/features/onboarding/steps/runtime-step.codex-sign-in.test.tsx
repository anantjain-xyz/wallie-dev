// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sandboxStepData } from "@/features/onboarding/fixtures";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderRuntimeStep(connected: "e2b" | null) {
  const data = sandboxStepData(connected);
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
    onPipelineCompleted: vi.fn(async () => true),
    onRefresh: vi.fn(async () => true),
    onRepositoryOnboardingChange: vi.fn(),
    onRepositorySetupMessage: vi.fn(),
    onRuntimeStateChange: vi.fn(),
    onSelectGithubRepository: vi.fn(async () => true),
    onSelectStep: vi.fn(),
  };
  vi.stubGlobal("fetch", vi.fn());
  render(<RuntimeStep {...props} />);
  return data;
}

describe("Agent step ChatGPT sign-in gating", () => {
  it("enables ChatGPT sign-in when a sandbox other than the workspace default is connected", async () => {
    const data = renderRuntimeStep("e2b");
    expect(data.setupHealth.sandboxConnection.provider).toBe("vercel");
    expect(data.setupHealth.sandboxConnection.connected).toBe(false);

    expect(await screen.findByRole("button", { name: "Sign in with ChatGPT" })).toBeEnabled();
    expect(
      screen.queryByText(/before signing in with ChatGPT/, { exact: false }),
    ).not.toBeInTheDocument();
  });

  it("asks for any sandbox provider when none is connected", async () => {
    renderRuntimeStep(null);

    expect(await screen.findByRole("button", { name: "Sign in with ChatGPT" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "a sandbox provider" })).toHaveAttribute(
      "href",
      "#sandbox",
    );
    expect(screen.queryByText(/Vercel/)).not.toBeInTheDocument();
  });
});
