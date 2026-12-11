// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FactoryPoliciesPointer } from "@/features/settings/factory-policies-pointer";
import { FactorySettingsProvider } from "@/features/settings/factory-settings";
import type { FactorySettingsSnapshot } from "@/lib/factory-definitions/settings-contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const defaultFactoryId = "00000000-0000-4000-8000-000000000009";
const snapshot: FactorySettingsSnapshot = {
  activationNumber: 1,
  published: { id: "00000000-0000-4000-8000-000000000005", digest: "d".repeat(64) },
  draft: null,
  repositoryId: "00000000-0000-4000-8000-000000000006",
  publishedStages: [],
  pipeline: {
    id: "00000000-0000-4000-8000-000000000007",
    name: "Pipeline",
    isDefault: true,
    operatingRulesMd: "",
    stages: [],
    archivedStages: [],
  },
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    concurrencyLimit: 1,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
  },
  executionPolicy: null,
  deliveryPolicy: null,
  sandboxProvider: "vercel",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPointer(canManage: boolean, value: FactorySettingsSnapshot | null) {
  const fetch = vi.fn(async () => Response.json({ snapshot: value }));
  vi.stubGlobal("fetch", fetch);
  render(
    <FactorySettingsProvider canManage={canManage} workspaceId={workspaceId}>
      <p>Loaded</p>
      <FactoryPoliciesPointer
        defaultFactoryId={defaultFactoryId}
        factoryName="Product factory"
        workspaceSlug="acme"
      />
    </FactorySettingsProvider>,
  );
  return fetch;
}

describe("FactoryPoliciesPointer", () => {
  it("points owners and admins at the default factory's Policies page", async () => {
    const fetch = renderPointer(true, snapshot);
    expect(
      await screen.findByRole("link", { name: "Open Product factory policies" }),
    ).toHaveAttribute("href", `/w/acme/policies?factory=${defaultFactoryId}`);
    expect(screen.getByText(/apply only to Product factory, the default factory/u)).toBeVisible();
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/factory-definition/settings`,
      expect.anything(),
    );
  });

  it.each([
    ["members", false, snapshot],
    ["legacy workspaces without a definition", true, null],
  ] as const)("adds nothing for %s", async (_label, canManage, value) => {
    const fetch = renderPointer(canManage, value);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await screen.findByText("Loaded");
    await waitFor(() => expect(screen.queryByText(/Policies page/u)).toBeNull());
    expect(screen.queryByRole("link")).toBeNull();
  });
});
