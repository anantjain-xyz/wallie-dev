// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { onboardingData } from "@/features/onboarding/fixtures";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

const EDITS = [
  { draft: "7", key: "concurrency_limit", label: "Concurrency", value: 7 },
  { draft: "20", key: "stall_timeout_ms", label: "Stall timeout (minutes)", value: 1_200_000 },
  { draft: "8", key: "max_retries", label: "Max retries", value: 8 },
] as const;

/** Every non-empty set of edited fields, saved with no refusal or with one field refused. */
const CASES = Array.from({ length: 2 ** EDITS.length - 1 }, (_, index) =>
  EDITS.filter((_edit, bit) => ((index + 1) >> bit) & 1),
).flatMap((edits) => [null, ...edits.map(({ key }) => key)].map((refused) => ({ edits, refused })));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RuntimeStep", () => {
  // Fix: a4ca016a (#264)
  it("saves all edited agent settings, or none when the server refuses one", async () => {
    for (const { edits, refused } of CASES) {
      const stored: Record<string, unknown> = {};
      // Like the route: each request is applied whole or refused whole.
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (url !== "/api/agent-config") return new Promise<Response>(() => undefined);
        const { config } = JSON.parse(String(init?.body)) as { config: Record<string, unknown> };
        if (refused && refused in config) {
          return Response.json(
            { error: "Invalid.", fieldErrors: { [refused]: "Refused." } },
            { status: 400 },
          );
        }
        Object.assign(stored, config);
        return Response.json({
          entries: Object.entries(config).map(([key, value]) => ({ key, value })),
        });
      });
      let footer: OnboardingStepActionState | null = null;
      const data = onboardingData();
      // An explicit provider leaves nothing but the edits below to save.
      data.agentConfig = { ...data.agentConfig, agent_provider: "codex" };
      const props = {
        data,
        isSaving: false,
        onDataChange: () => undefined,
        onSelectStep: () => undefined,
        onStepActionStateChange: (state: OnboardingStepActionState | null) => {
          footer = state;
        },
      } as unknown as OnboardingStepProps;
      render(
        <OverlayProvider>
          <RuntimeStep {...props} />
        </OverlayProvider>,
      );

      fireEvent.click(screen.getByText("Concurrency, stall timeout and retries"));
      for (const { draft, label } of edits) {
        fireEvent.change(screen.getByLabelText(label), { target: { value: draft } });
      }
      const save = (footer as OnboardingStepActionState | null)?.onBeforeContinue;
      if (!save) throw new Error("The step did not offer to save its edits.");
      let mayAdvance: boolean | undefined;
      await act(async () => {
        mayAdvance = await save();
      });

      expect(mayAdvance).toBe(refused === null);
      expect(stored).toEqual(
        refused ? {} : Object.fromEntries(edits.map(({ key, value }) => [key, value])),
      );
      cleanup();
    }
  });
});
