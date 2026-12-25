// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData, repository } from "@/features/onboarding/fixtures";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingDataUpdate, OnboardingStepProps } from "@/features/onboarding/steps/types";
import {
  AGENT_PROVIDERS,
  agentProviderSupportsEffort,
  getRecommendedAgentModel,
} from "@/lib/agent-config/contracts";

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
let answerSave: ((answer: Response | Error) => void) | null = null;

/** Holds each save open until the test answers it; every other request stays unanswered. */
function stubFetch() {
  vi.stubGlobal("fetch", (url: string) => {
    return new Promise<Response>((resolve, reject) => {
      if (url !== "/api/agent-config") return;
      answerSave = (answer) => (answer instanceof Error ? reject(answer) : resolve(answer));
    });
  });
}

function Step({
  data,
  isSaving = false,
  onDataChange = () => undefined,
}: {
  data: WorkspaceOnboardingData;
  isSaving?: boolean;
  onDataChange?: (update: OnboardingDataUpdate) => void;
}) {
  const props = {
    data,
    isSaving,
    onDataChange,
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

function startSave() {
  const save = footer?.onBeforeContinue;
  if (!save) throw new Error("The step did not offer to save its edits.");
  return save();
}

const LIMITS = ["Concurrency", "Stall timeout (minutes)", "Max retries"];

/** The provider cards, the model fields and the three limits, by the name a person sees. */
function settingControls(expected: string[]) {
  const providers = [...document.querySelectorAll<HTMLElement>('input[name="agent-provider"]')];
  expect(providers).toHaveLength(AGENT_PROVIDERS.length);
  return [
    ...providers.map((element) => ({ element, name: element.getAttribute("value")! })),
    ...expected.map((name) => ({ element: screen.getByLabelText(name), name })),
  ];
}

describe("RuntimeStep", () => {
  // Fix: fad7b389 (#872)
  it("enables the provider, model, effort and limit controls only for managers while nothing is saving", async () => {
    stubFetch();
    const wrong: unknown[] = [];
    for (const provider of AGENT_PROVIDERS) {
      for (const custom of [false, true]) {
        const data = onboardingData();
        data.agentConfig = {
          agent_model: getRecommendedAgentModel(provider),
          agent_provider: provider,
        };
        const view = render(<Step data={data} />);
        if (custom) {
          fireEvent.click(screen.getByRole("combobox", { name: /^Model/ }));
          fireEvent.click(screen.getByRole("option", { name: "Custom model" }));
        }
        fireEvent.click(screen.getByText("Concurrency, stall timeout and retries"));
        const names = [
          "Model",
          ...(agentProviderSupportsEffort(provider) ? ["Effort"] : []),
          ...(custom ? ["Custom model"] : []),
          ...LIMITS,
        ];
        for (const stepSaving of [false, true]) {
          if (stepSaving) {
            view.rerender(<Step data={data} />);
            fireEvent.change(screen.getByLabelText("Concurrency"), { target: { value: "7" } });
            answerSave = null;
            await act(async () => void startSave());
            expect(answerSave).not.toBeNull();
          }
          for (const canManage of [true, false]) {
            for (const isSaving of [false, true]) {
              view.rerender(<Step data={{ ...data, canManage }} isSaving={isSaving} />);
              const editable = canManage && !isSaving && !stepSaving;
              for (const { element, name } of settingControls(names)) {
                if (element.matches(":disabled") === editable) {
                  wrong.push({ canManage, custom, isSaving, name, provider, stepSaving });
                }
              }
            }
          }
        }
        cleanup();
      }
    }
    expect(wrong).toEqual([]);
  });

  // Fix: 50b65470 (#929)
  it("adds exactly the settings the server confirmed to whatever the page data became during the save", async () => {
    const edits = [
      { draft: "7", key: "concurrency_limit", label: LIMITS[0]!, value: 7 },
      { draft: "20", key: "stall_timeout_ms", label: LIMITS[1]!, value: 1_200_000 },
      { draft: "8", key: "max_retries", label: LIMITS[2]!, value: 8 },
    ];
    const changes: Record<string, (data: WorkspaceOnboardingData) => WorkspaceOnboardingData> = {
      effort: (data) => ({ ...data, agentConfig: { ...data.agentConfig, agent_effort: "high" } }),
      linear: (data) => ({
        ...data,
        setupHealth: {
          ...data.setupHealth,
          linearKey: { configured: true, status: "present", updatedAt: "2026-12-01T00:00:00Z" },
        },
      }),
      repositories: (data) => ({
        ...data,
        github: {
          ...data.github,
          repositories: [
            ...data.github.repositories,
            repository(`repo-${data.github.repositories.length}`),
          ],
        },
      }),
      skipped: (data) => ({
        ...data,
        onboarding: { ...data.onboarding, skippedSteps: ["linear"] },
      }),
    };
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(edits, { minLength: 1 }),
        fc.array(fc.constantFrom(...Object.keys(changes)), { maxLength: 4 }),
        fc.constantFrom<"confirmed" | "lost" | "refused">(
          "confirmed",
          "confirmed",
          "lost",
          "refused",
        ),
        // The server may store another value than the one sent.
        fc.integer({ max: 2, min: 0 }),
        async (edited, during, outcome, adjustment) => {
          stubFetch();
          const initial = onboardingData();
          let page = initial;
          let update: (change: OnboardingDataUpdate) => void = () => undefined;
          function Page() {
            const [data, setData] = useState(initial);
            page = data;
            update = setData;
            return <Step data={data} onDataChange={setData} />;
          }
          render(<Page />);
          try {
            fireEvent.click(screen.getByText("Concurrency, stall timeout and retries"));
            for (const { draft, label } of edited) {
              fireEvent.change(screen.getByLabelText(label), { target: { value: draft } });
            }
            let saved: Promise<boolean> | undefined;
            await act(async () => {
              saved = startSave();
            });
            for (const name of during) act(() => update(changes[name]!));
            const entries = edited.map(({ key, value }) => ({ key, value: value + adjustment }));
            await act(async () => {
              answerSave?.(
                outcome === "confirmed"
                  ? Response.json({ entries })
                  : outcome === "refused"
                    ? Response.json({ error: "Invalid." }, { status: 400 })
                    : new Error("offline"),
              );
              await saved;
            });

            const latest = during.reduce((data, name) => changes[name]!(data), initial);
            const confirmed = outcome === "confirmed" ? entries : [];
            const summary = (data: WorkspaceOnboardingData) => ({
              ...data,
              setupHealth: { ...data.setupHealth, agentConfig: null },
            });
            expect(summary(page)).toEqual({
              ...summary(latest),
              agentConfig: {
                ...latest.agentConfig,
                ...Object.fromEntries(confirmed.map(({ key, value }) => [key, value])),
              },
            });
            expect(page.setupHealth.agentConfig.values).toEqual(
              outcome === "confirmed" ? page.agentConfig : initial.setupHealth.agentConfig.values,
            );
          } finally {
            cleanup();
          }
        },
      ),
      // The first case always changes the page data during a save that succeeds.
      { examples: [[[edits[0]!], ["effort"], "confirmed", 1]], numRuns: 20 },
    );
  });
});
