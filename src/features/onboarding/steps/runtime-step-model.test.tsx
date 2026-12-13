// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData } from "@/features/onboarding/fixtures";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import type { OnboardingDataUpdate, OnboardingStepProps } from "@/features/onboarding/steps/types";

const fetchMock = vi.fn<typeof fetch>();

beforeAll(() => {
  for (const name of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      value: () => false,
    });
  }
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

beforeEach(() => {
  footer = null;
  fetchMock.mockReset();
  fetchMock.mockImplementation((input, init) => {
    if (String(input) === "/api/agent-config" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { config: Record<string, unknown> };
      const entries = Object.entries(body.config).map(([key, value]) => ({ key, value }));
      return Promise.resolve(Response.json({ entries }));
    }
    return Promise.resolve(
      Response.json({ error: "Not available in this test." }, { status: 503 }),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("PointerEvent", MouseEvent);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let footer: OnboardingStepActionState | null = null;

function Harness({ initialData }: { initialData: WorkspaceOnboardingData }) {
  const [data, setData] = useState(initialData);
  const props = {
    data,
    isSaving: false,
    onDataChange: (update: OnboardingDataUpdate) =>
      setData((current) => (typeof update === "function" ? update(current) : update)),
    onSelectStep: () => undefined,
    onStepActionStateChange: (state: OnboardingStepActionState | null) => {
      footer = state;
    },
  } as unknown as OnboardingStepProps;
  return (
    <OverlayProvider>
      <RuntimeStep {...props} />
    </OverlayProvider>
  );
}

function agentConfigPosts() {
  return fetchMock.mock.calls
    .filter(([input, init]) => String(input) === "/api/agent-config" && init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)) as { config: Record<string, unknown> });
}

describe("Runtime step model selection", () => {
  it("switches provider without pinning the recommended model or leaving edits behind", async () => {
    const user = userEvent.setup();
    render(
      <Harness initialData={onboardingData({ agentConfig: { agent_provider: "opencode" } })} />,
    );

    expect(screen.getByRole("radio", { name: "OpenCode Recommended" })).toBeChecked();
    expect(footer?.continueLabel).toBeUndefined();
    await user.click(screen.getByRole("radio", { name: "Claude Code" }));
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent(
      "Recommended (currently claude-opus-5-5)",
    );
    expect(screen.getByRole("heading", { name: "Connect Claude Code" })).toBeInTheDocument();
    expect(footer?.continueLabel).toBe("Save and continue");
    await act(async () => expect(await footer?.onBeforeContinue?.()).toBe(true));

    expect(agentConfigPosts()).toHaveLength(1);
    expect(agentConfigPosts()[0]?.config).toEqual({ agent_provider: "claude-code" });
    await waitFor(() => expect(footer?.continueLabel).toBeUndefined());
    expect(footer?.onBeforeContinue).toBeUndefined();
  });

  it("keeps a saved model that left the catalog as a named option", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialData={onboardingData({
          agentConfig: { agent_model: "gpt-5.6-sol", agent_provider: "codex" },
        })}
      />,
    );

    const model = screen.getByRole("combobox", { name: "Model" });
    expect(model).toHaveTextContent("Saved · gpt-5.6-sol");
    expect(screen.queryByRole("textbox", { name: "Custom model" })).not.toBeInTheDocument();
    await user.click(model);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Recommended (currently gpt-6.3-astra)",
      "GPT-6.2 Sol · gpt-6.2-sol",
      "GPT-5.3 Codex · gpt-5.3-codex",
      "Saved · gpt-5.6-sol",
      "Custom model",
    ]);
    expect(footer?.continueLabel).toBeUndefined();
  });
});
