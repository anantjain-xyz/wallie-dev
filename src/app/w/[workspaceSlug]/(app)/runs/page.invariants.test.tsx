import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

import RunsPage from "./page";

const mocks = vi.hoisted(() => ({ factories: vi.fn(), operator: vi.fn(), readRuns: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/features/factories/browse-scope-revalidation", () => ({
  BrowseScopeRevalidation: () => null,
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => mocks.factories(),
}));
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => mocks.operator(),
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "paper" },
  }),
}));
vi.mock("@/features/wallie/runs-list-data", () => ({ loadRunsListData: mocks.readRuns }));
vi.mock("@/features/wallie/runs-list", () => ({ RunsList: () => <p>Run list</p> }));

const catalog = fc
  .uniqueArray(
    fc.record({
      canManage: fc.boolean(),
      id: fc.uuid(),
      status: fc.oneof(
        { arbitrary: fc.constant("archived" as const), weight: 3 },
        { arbitrary: fc.constant("active" as const), weight: 1 },
      ),
    }),
    { maxLength: 3, selector: ({ id }) => id },
  )
  .map((factories) =>
    factories.map(
      (factory, index): FactorySelectionOption => ({
        ...factory,
        isDefault: index === 0,
        name: `Factory ${index}`,
      }),
    ),
  );
const search = (factories: FactorySelectionOption[]) =>
  fc.record(
    {
      agentId: fc.uuid(),
      factory: fc.oneof(
        fc.constant("all"),
        factories.length ? fc.constantFrom(...factories.map(({ id }) => id)) : fc.uuid(),
        fc.uuid(),
        fc.string(),
      ),
      status: fc.constantFrom("error", "running", "nonsense"),
    },
    { requiredKeys: [] },
  );

describe("Runs page", () => {
  // Fix: 1c52a740 (#928)
  it("reads runs of active accessible factories only, and none when there is no such factory", async () => {
    await fc.assert(
      fc.asyncProperty(
        catalog.chain((factories) => fc.tuple(fc.constant(factories), search(factories))),
        fc.boolean(),
        async ([factories, query], operator) => {
          vi.clearAllMocks();
          mocks.factories.mockReturnValue(factories);
          mocks.operator.mockReturnValue(operator);
          mocks.readRuns.mockResolvedValue({});
          const page = await RunsPage({
            params: Promise.resolve({ workspaceSlug: "paper" }),
            searchParams: Promise.resolve(query),
          });
          const html = await new Response(await renderToReadableStream(page)).text();
          const active = factories.filter(({ status }) => status === "active").map(({ id }) => id);
          if (active.length === 0) {
            expect(mocks.readRuns, "run catalog read with no active factory").not.toBeCalled();
            expect(html).not.toContain("Run list");
            expect(html).toContain("No active factories available to you");
          }
          for (const [, , scope] of mocks.readRuns.mock.calls) {
            const ids = (scope as FactorySelectionOption[]).map(({ id }) => id);
            expect(ids.length).toBeGreaterThan(0);
            expect(active).toEqual(expect.arrayContaining(ids));
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
