// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fc from "fast-check";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AgentConfigSection } from "@/features/settings/agent-config-section";
import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { AGENT_MODEL_RECOMMENDATIONS } from "@/lib/agent-config/model-recommendations";

beforeAll(() => {
  for (const name of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: () => false });
  }
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const workspaceId = "00000000-0000-4000-8000-000000000001";
const provider = fc.constantFrom(...AGENT_PROVIDERS);

function renderSection(agentConfig: Record<string, unknown>) {
  cleanup();
  const saves: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      const { config } = JSON.parse(String(request?.body)) as { config: Record<string, unknown> };
      saves.push(config);
      return Response.json({
        entries: Object.entries(config).map(([key, value]) => ({ key, value })),
      });
    }),
  );
  render(
    <OverlayProvider>
      <AgentConfigSection
        canManage
        initialAgentConfig={agentConfig}
        setFlashMessage={vi.fn()}
        workspaceId={workspaceId}
        workspaceSlug="northwind"
      />
    </OverlayProvider>,
  );
  return saves;
}

async function chooseProvider(next: (typeof AGENT_PROVIDERS)[number]) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(screen.getByRole("option", { name: AGENT_PROVIDER_LABELS[next] }));
}

const modelInput = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Model" });

describe("agent settings model field", () => {
  // Fix: bcd766c8 (#107)
  it("shows the chosen provider's recommended model after every provider change, whatever was saved", async () => {
    await fc.assert(
      fc.asyncProperty(
        provider,
        fc.constantFrom(undefined, "gpt-5.5", "claude-opus-4-8", "openrouter/acme/model"),
        fc.array(provider, { minLength: 1, maxLength: 3 }),
        async (stored, savedModel, changes) => {
          renderSection({ agent_provider: stored, agent_model: savedModel });
          let current = stored;
          for (const next of changes.filter(
            (change, index) => change !== [stored, ...changes][index],
          )) {
            await chooseProvider(next);
            current = next;
            expect(modelInput()).toHaveValue(AGENT_MODEL_RECOMMENDATIONS[current].id);
          }
        },
      ),
      { examples: [["codex", "gpt-5.5", ["claude-code"]]], numRuns: 12 },
    );
  });

  // Fix: 42064fe5 (#373)
  it("shows Codex when no provider is stored, and writes it with the next save of any other setting", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constantFrom(undefined, null, "", 0), provider),
        fc.integer({ min: 0, max: 10 }),
        async (stored, retries) => {
          const saves = renderSection({ agent_provider: stored });
          const shown = AGENT_PROVIDERS.find((known) => known === stored) ?? "codex";
          expect(screen.getByRole("combobox", { name: "Provider" })).toHaveTextContent(
            AGENT_PROVIDER_LABELS[shown],
          );
          fireEvent.change(screen.getByLabelText("Max retries"), {
            target: { value: String(retries) },
          });
          const save = screen.getByRole("button", { name: "Save runtime settings" });
          await act(async () => fireEvent.click(save));
          expect(saves).toEqual([
            { max_retries: retries, ...(shown === stored ? {} : { agent_provider: shown }) },
          ]);
        },
      ),
      { examples: [[undefined, 3]], numRuns: 20 },
    );
  });

  // Fix: 59078752 (#1248)
  it("saves a model only when it differs from the chosen provider's recommendation, if none was saved", async () => {
    await fc.assert(
      fc.asyncProperty(
        provider,
        provider,
        fc.option(fc.constantFrom("custom", "recommended"), { nil: undefined }),
        async (stored, chosen, typed) => {
          const saves = renderSection({ agent_provider: stored });
          if (chosen !== stored) await chooseProvider(chosen);
          const recommended = AGENT_MODEL_RECOMMENDATIONS[chosen].id;
          const custom = `${recommended}-next`;
          if (typed) {
            fireEvent.change(modelInput(), { target: { value: custom } });
            if (typed === "recommended") {
              fireEvent.change(modelInput(), { target: { value: recommended } });
            }
          }
          const expected = {
            ...(chosen !== stored ? { agent_provider: chosen } : {}),
            ...(typed === "custom" ? { agent_model: custom } : {}),
          };
          const save = screen.getByRole("button", { name: "Save runtime settings" });
          await act(async () => fireEvent.click(save));
          expect(saves).toEqual(Object.keys(expected).length ? [expected] : []);
        },
      ),
      { examples: [["codex", "claude-code", undefined]], numRuns: 20 },
    );
  });
});
