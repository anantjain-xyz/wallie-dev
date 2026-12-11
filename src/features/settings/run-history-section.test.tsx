import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

vi.mock("@/features/settings/islands/advanced-islands", () => ({
  RunHistoryIsland: function RunHistoryIsland() {
    return null;
  },
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: vi.fn(),
}));

import { RunHistoryPanel } from "./run-history-section";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const product = {
  id: "00000000-0000-4000-8000-000000000003",
  name: "Product development",
  isDefault: true,
  status: "active",
} satisfies FactorySelectionOption;
const feedback = {
  id: "00000000-0000-4000-8000-000000000004",
  name: "Customer feedback",
  isDefault: false,
  status: "active",
} satisfies FactorySelectionOption;
const archived = {
  id: "00000000-0000-4000-8000-000000000005",
  name: "Old intake",
  isDefault: false,
  status: "archived",
} satisfies FactorySelectionOption;
const options = [product, feedback, archived];

function islandProps(
  requestedFactory?: string | string[],
  list = options as typeof options | null,
) {
  const element = RunHistoryPanel({ options: list, requestedFactory, workspaceId });
  expect(isValidElement(element)).toBe(true);
  return (element as ReactElement<Record<string, unknown>>).props;
}

describe("retention factory selection", () => {
  it("edits the default factory when no factory is requested", () => {
    expect(islandProps()).toEqual({
      factories: [product, feedback],
      selectedFactoryId: product.id,
      workspaceId,
    });
  });

  it("selects the requested active factory, case-insensitively", () => {
    expect(islandProps(feedback.id.toUpperCase()).selectedFactoryId).toBe(feedback.id);
  });

  it("selects nothing for archived, unknown, combined or repeated requests", () => {
    expect(islandProps(archived.id).selectedFactoryId).toBeNull();
    expect(islandProps("00000000-0000-4000-8000-000000000099").selectedFactoryId).toBeNull();
    expect(islandProps("all").selectedFactoryId).toBeNull();
    expect(islandProps([product.id, feedback.id]).selectedFactoryId).toBeNull();
  });

  it("passes a factory load failure through", () => {
    expect(islandProps(undefined, null)).toEqual({
      factories: null,
      selectedFactoryId: null,
      workspaceId,
    });
  });
});
