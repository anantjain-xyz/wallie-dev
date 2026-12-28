// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { onboardingData } from "@/features/onboarding/fixtures";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

setUpOverlayDom();

describe("Runtime step model selection", () => {
  it("keeps a saved model that left the catalog as a named option", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 503 }));
    const onStepActionStateChange = vi.fn();
    const props = {
      data: onboardingData({
        agentConfig: { agent_model: "gpt-5.6-sol", agent_provider: "codex" },
      }),
      isSaving: false,
      onStepActionStateChange,
    } as unknown as OnboardingStepProps;
    render(
      <OverlayProvider>
        <RuntimeStep {...props} />
      </OverlayProvider>,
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
    expect(onStepActionStateChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ continueLabel: expect.anything() }),
    );
  });
});
