import { describe, expect, it } from "vitest";

import { forwardedFactoryManagementHref } from "@/features/factories/factory-management-links";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const id = "11111111-1111-4111-8111-111111111111";
const factory: FactorySelectionOption = {
  canManage: true,
  id,
  isDefault: false,
  name: "Payments",
  slug: "payments",
  status: "active",
};

describe("forwardedFactoryManagementHref", () => {
  it("forwards an old ?manageFactory= link for a manageable active factory, in any case", () => {
    expect(forwardedFactoryManagementHref("acme", [factory], id.toUpperCase())).toBe(
      `/w/acme/governance?factory=${id}#factory-members`,
    );
  });

  it.each([
    ["no requested factory", [factory], undefined],
    [
      "an archived factory, whose restore panel stays in Settings",
      [{ ...factory, status: "archived" as const }],
      id,
    ],
    ["a factory the viewer cannot manage", [{ ...factory, canManage: false }], id],
    ["a factory the viewer cannot see", [], id],
  ])("stays in Settings for %s", (_case, factories, requested) => {
    expect(forwardedFactoryManagementHref("acme", factories, requested)).toBeNull();
  });
});
