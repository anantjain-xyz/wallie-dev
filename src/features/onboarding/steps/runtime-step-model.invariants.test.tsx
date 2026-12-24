// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData } from "@/features/onboarding/fixtures";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingDataUpdate, OnboardingStepProps } from "@/features/onboarding/steps/types";
import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { AGENT_MODEL_RECOMMENDATIONS } from "@/lib/agent-config/model-recommendations";

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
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

function stubFetch() {
  const saves: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/agent-config" || init?.method !== "POST") {
        return Response.json({ error: "Not available in this test." }, { status: 503 });
      }
      const { config } = JSON.parse(String(init.body)) as { config: Record<string, unknown> };
      saves.push(config);
      return Response.json({
        entries: Object.entries(config).map(([key, value]) => ({ key, value })),
      });
    }),
  );
  return saves;
}

const provider = fc.constantFrom(...AGENT_PROVIDERS);

describe("runtime step", () => {
  // Fix: 59078752 (#1248), bcd766c8 (#107)
  it("follows the recommendation through every provider change and never saves it when no model was saved", async () => {
    await fc.assert(
      fc.asyncProperty(
        provider,
        fc.array(provider, { minLength: 1, maxLength: 4 }),
        async (stored, changes) => {
          cleanup();
          footer = null;
          const saves = stubFetch();
          await act(async () => {
            render(
              <Harness initialData={onboardingData({ agentConfig: { agent_provider: stored } })} />,
            );
          });
          let current = stored;
          for (const next of changes) {
            const name = new RegExp(`^${AGENT_PROVIDER_LABELS[next]}(?: Recommended)?$`);
            await act(async () => fireEvent.click(screen.getByRole("radio", { name })));
            current = next;
            expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent(
              `Recommended (currently ${AGENT_MODEL_RECOMMENDATIONS[current].id})`,
            );
          }
          await act(async () => {
            await footer?.onBeforeContinue?.();
          });
          expect(saves).toEqual(current === stored ? [] : [{ agent_provider: current }]);
        },
      ),
      { examples: [["codex", ["claude-code"]]], numRuns: 12 },
    );
  });

  // Fix: 42064fe5 (#373)
  it("shows Codex when no provider is stored, and writes it with the next save of any other setting", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constantFrom(undefined, null, "", 0), provider),
        fc.integer({ min: 0, max: 10 }).filter((retries) => retries !== 3),
        async (stored, retries) => {
          cleanup();
          footer = null;
          const saves = stubFetch();
          await act(async () => {
            render(
              <Harness initialData={onboardingData({ agentConfig: { agent_provider: stored } })} />,
            );
          });
          const shown = AGENT_PROVIDERS.find((known) => known === stored) ?? "codex";
          const name = new RegExp(`^${AGENT_PROVIDER_LABELS[shown]}(?: Recommended)?$`);
          expect(screen.getByRole("radio", { name })).toBeChecked();
          await act(async () =>
            fireEvent.change(screen.getByLabelText("Max retries"), {
              target: { value: String(retries) },
            }),
          );
          await act(async () => {
            await footer?.onBeforeContinue?.();
          });
          expect(saves).toEqual([
            { max_retries: retries, ...(shown === stored ? {} : { agent_provider: shown }) },
          ]);
        },
      ),
      { examples: [[undefined, 4]], numRuns: 12 },
    );
  });
});
