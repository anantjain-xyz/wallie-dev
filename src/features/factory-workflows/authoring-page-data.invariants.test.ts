import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

type FactoryOption = { id: string; canManage: boolean; status: string; isDefault: boolean };

const loaded = vi.hoisted(() => ({ factories: [] as unknown[] }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: async () => ({ workspace: { id: "workspace" } }),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => loaded.factories,
}));

import { loadWorkflowAuthoringScope } from "./authoring-page-data";

const factories: fc.Arbitrary<FactoryOption[]> = fc
  .uniqueArray(
    fc.record({
      id: fc.uuid(),
      canManage: fc.boolean(),
      status: fc.constantFrom("active", "archived"),
      isDefault: fc.constant(false),
    }),
    { maxLength: 4, selector: ({ id }) => id },
  )
  .chain((options) =>
    fc
      .nat(4)
      .map((chosen) =>
        options.map((option, index) => ({ ...option, isDefault: index === chosen })),
      ),
  );

describe("workflow authoring scope invariants", () => {
  // Fix: 093398cf (#821)
  it("resolves every factory query to the manageable factory it names, or to none, and never to a 404", async () => {
    const request = factories.chain((options) =>
      fc.record({
        options: fc.constant(options),
        query: fc.oneof(
          fc.constant(undefined),
          fc.constantFrom<unknown>("not-a-factory", ...options.map(({ id }) => id)),
          fc.uuid(),
          fc.string(),
          fc.array(fc.uuid(), { maxLength: 2 }),
        ),
      }),
    );
    await fc.assert(
      fc.asyncProperty(request, async ({ options, query }) => {
        loaded.factories = options;
        const manageable = options.filter(
          (option) => option.canManage && option.status === "active",
        );
        const outcome = await loadWorkflowAuthoringScope("acme", query).then(
          (scope) => ({ factory: scope.factory, factories: scope.factories }),
          (error: unknown) => `threw ${String(error)}`,
        );

        expect(outcome).toEqual({
          factories: manageable,
          factory:
            query === undefined
              ? (manageable.find(({ isDefault }) => isDefault) ?? manageable[0])
              : manageable.find(({ id }) => id === query),
        });
      }),
      { numRuns: 200 },
    );
  });
});
