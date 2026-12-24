import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

import AnalyticsPage from "./page";

const mocks = vi.hoisted(() => ({ factories: vi.fn(), read: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: async () =>
    (mocks.factories() as FactorySelectionOption[]).filter(({ status }) => status === "active"),
  loadWorkspaceFactoryOptions: async () => mocks.factories(),
}));
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "paper" },
  }),
}));
vi.mock("@/features/factory-analytics/analytics-data", () => {
  const read = async ({ factoryId }: { factoryId: string }) => {
    mocks.read(factoryId);
    return {};
  };
  return {
    loadAnalyticsEvidence: read,
    loadAnalyticsPeriods: read,
    loadDeploymentEnvironments: read,
  };
});
vi.mock("@/features/factory-analytics/analytics-labels", () => ({
  loadAnalyticsLabels: async () => ({}),
}));
vi.mock("@/features/factory-analytics/routing-canary-data", () => ({
  loadRoutingCanaryComparison: async () => null,
}));
vi.mock("@/features/factory-analytics/analytics-view", () => ({
  ANALYTICS_DESCRIPTION: "",
  AnalyticsEvidenceView: () => null,
  AnalyticsView: ({ factory }: { factory: FactorySelectionOption }) => (
    <p>Metrics for {factory.id}</p>
  ),
}));

const catalog = fc
  .uniqueArray(
    fc.record({
      canManage: fc.boolean(),
      id: fc.uuid(),
      status: fc.constantFrom("active" as const, "active" as const, "archived" as const),
    }),
    { maxLength: 4, selector: ({ id }) => id },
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
const request = (factories: FactorySelectionOption[]) => {
  const ids = factories.map(({ id }) => id);
  const known = ids.length ? fc.constantFrom(...ids) : fc.uuid();
  return fc.oneof(
    known,
    known.map((id) => id.toUpperCase()),
    known.map((id) => ` ${id}`),
    known.map((id) => id.slice(0, -1)),
    fc.array(known, { maxLength: 3 }),
    fc.uuid(),
    fc.constantFrom("", "all", "default"),
    fc.string(),
  );
};

beforeEach(() => vi.clearAllMocks());

describe("Analytics factory selection", () => {
  // Fix: a2034958 (#876)
  it("shows metrics only for the active factory the request names, never another one instead", async () => {
    await fc.assert(
      fc.asyncProperty(
        catalog.chain((factories) => fc.tuple(fc.constant(factories), request(factories))),
        async ([factories, factory]) => {
          vi.clearAllMocks();
          mocks.factories.mockReturnValue(factories);
          const page = await AnalyticsPage({
            params: Promise.resolve({ workspaceSlug: "paper" }),
            searchParams: Promise.resolve({ factory, from: "2026-11-01", to: "2026-11-08" }),
          });
          const html = await new Response(await renderToReadableStream(page)).text();
          const text = html.replace(/<[^>]*>/g, "");
          const named = factories.find(
            ({ id, status }) =>
              status === "active" && typeof factory === "string" && id === factory.toLowerCase(),
          );
          const shown = /Metrics for ([0-9a-f-]{36})/.exec(text)?.[1];
          expect(shown, `metrics shown for ?factory=${JSON.stringify(factory)}`).toBe(named?.id);
          expect(new Set(mocks.read.mock.calls.flat())).toEqual(new Set(named ? [named.id] : []));
          if (!named) expect(text).toMatch(/[Uu]navailable|Choose a factory|No factor/);
        },
      ),
      { numRuns: 150 },
    );
  });
});
