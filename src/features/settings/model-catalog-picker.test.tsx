// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { ProviderModelCatalogEntry } from "@/lib/agent-config/provider-model-catalog";

import {
  ModelCatalogPicker,
  ModelCatalogWarning,
  primeProviderModelCatalogFixture,
} from "./model-catalog-picker";

const entry = (id: string, overrides: Partial<ProviderModelCatalogEntry> = {}) => ({
  id: `openrouter/${id}`,
  name: id,
  contextLength: 200_000,
  inputPerMillion: 3,
  outputPerMillion: 15,
  foremanCapable: true,
  toolCalling: true,
  delisted: false,
  ...overrides,
});

beforeEach(() => {
  primeProviderModelCatalogFixture([
    entry("anthropic/claude-opus-5.5", { inputPerMillion: 5, outputPerMillion: 25 }),
    entry("moonshotai/kimi-k2.5", { name: "MoonshotAI: Kimi K2.5", contextLength: 262_144 }),
    entry("acme/no-cap", { foremanCapable: false, inputPerMillion: null, outputPerMillion: null }),
    entry("acme/retired", { delisted: true }),
  ]);
});
afterEach(cleanup);

function Picker({ initial, curated = true }: { initial: string; curated?: boolean }) {
  const [model, setModel] = useState(initial);
  return (
    <>
      <output aria-label="saved model">{model}</output>
      <ModelCatalogPicker
        provider="opencode"
        value={model}
        onChange={setModel}
        showCurated={curated}
      />
    </>
  );
}

it("lists curated models first, then searchable OpenRouter models with prices and foreman marks", async () => {
  render(<Picker initial="openrouter/anthropic/claude-opus-5.5" />);
  const headings = ["Recommended", "Reviewed alternatives", "All OpenRouter models"];
  const positions = headings.map((text) => document.body.innerHTML.indexOf(`>${text}<`));
  expect(positions.every((position) => position > 0)).toBe(true);
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  expect(
    screen.getByText(/stops following Wallie's recommended-model updates/),
  ).toBeInTheDocument();

  const list = within(await screen.findByRole("list", { name: "OpenRouter models" }));
  const kimi = list.getByRole("button", { name: /openrouter\/moonshotai\/kimi-k2\.5/ });
  expect(kimi).toHaveTextContent("Foreman-capable");
  expect(kimi).toHaveTextContent("$3 in / $15 out per M");
  expect(kimi).toHaveTextContent("262K context");
  expect(list.getByRole("button", { name: /acme\/no-cap/ })).not.toHaveTextContent(
    "Foreman-capable",
  );
  // Delisted models are not offered.
  expect(list.queryByRole("button", { name: /acme\/retired/ })).toBeNull();

  fireEvent.change(screen.getByLabelText("All OpenRouter models"), {
    target: { value: "kimi" },
  });
  expect(list.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(list.getByRole("button", { name: /kimi-k2\.5/ }));
  expect(screen.getByLabelText("saved model")).toHaveTextContent("openrouter/moonshotai/kimi-k2.5");
  expect(list.getByRole("button", { name: /kimi-k2\.5/ })).toHaveAttribute("aria-pressed", "true");
});

it("warns softly about a model the catalog does not list or dropped", async () => {
  const { rerender } = render(
    <ModelCatalogWarning provider="opencode" value="openrouter/acme/typo" />,
  );
  expect(await screen.findByRole("status")).toHaveTextContent(
    "openrouter/acme/typo is not in OpenRouter's model list. Check the id; Wallie still saves it.",
  );
  rerender(<ModelCatalogWarning provider="pi" value="openrouter/acme/retired" />);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "OpenRouter no longer lists openrouter/acme/retired.",
  );
  rerender(<ModelCatalogWarning provider="opencode" value="openrouter/moonshotai/kimi-k2.5" />);
  expect(screen.queryByRole("status")).toBeNull();
  // Other OpenCode providers and other agent providers are not checked.
  rerender(<ModelCatalogWarning provider="opencode" value="anthropic/claude-opus-5.5" />);
  expect(screen.queryByRole("status")).toBeNull();
  rerender(<ModelCatalogWarning provider="codex" value="gpt-unknown" />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("renders nothing for providers that do not use OpenRouter ids", () => {
  const { container } = render(
    <ModelCatalogPicker provider="codex" value="gpt-6.3-astra" onChange={() => undefined} />,
  );
  expect(container).toBeEmptyDOMElement();
});
