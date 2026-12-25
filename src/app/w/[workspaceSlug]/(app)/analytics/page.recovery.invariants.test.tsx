// @vitest-environment jsdom
import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

import AnalyticsPage from "./page";

const mocks = vi.hoisted(() => ({ factories: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: async () => mocks.factories(),
  loadWorkspaceFactoryOptions: async () => mocks.factories(),
}));
vi.mock("@/features/factories/factory-selector", () => ({
  FactorySelector: ({ selectedValue }: { selectedValue: string }) => (
    <output>{selectedValue}</output>
  ),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "paper" },
  }),
}));
vi.mock("@/features/factory-analytics/analytics-data", () => ({
  loadAnalyticsEvidence: async () => ({}),
  loadAnalyticsPeriods: async () => ({}),
  loadDeploymentEnvironments: async () => ["production"],
}));

const catalog = fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 4 }).map((ids) =>
  ids.map(
    (id, index): FactorySelectionOption => ({
      canManage: true,
      id,
      isDefault: index === 0,
      name: `Factory ${index}`,
      status: "active",
    }),
  ),
);
/** At least one of these is in every request. */
const invalid = fc.constantFrom<Record<string, string | string[]>>(
  { from: "yesterday", to: "2026-11-08" },
  { from: "2026-11-08", to: "2026-11-01" },
  { from: "2020-01-01", to: "2026-01-01" },
  { from: "2026-13-45" },
  { environment: "Production!" },
  { environment: "x".repeat(400) },
  { environment: ["production", "staging"] },
  { dimension: "colour" },
  { compare: "always" },
  { metric: "vibes" },
);
const valid = fc.constantFrom<Record<string, string>>(
  {},
  { dimension: "person" },
  { environment: "production" },
  { compare: "previous" },
);

describe("Analytics with an invalid reporting filter", () => {
  // Fix: e8bc8140 (#812)
  it("keeps the factory the request names in its picker, its form and every link that repairs the filters", async () => {
    await fc.assert(
      fc.asyncProperty(catalog, fc.nat(), valid, invalid, async (factories, pick, kept, broken) => {
        mocks.factories.mockReturnValue(factories);
        const opened = factories[pick % factories.length]!;
        const page = await AnalyticsPage({
          params: Promise.resolve({ workspaceSlug: "paper" }),
          searchParams: Promise.resolve({ ...kept, ...broken, factory: opened.id }),
        });
        document.body.innerHTML = await new Response(await renderToReadableStream(page)).text();

        expect(document.querySelector("output")?.textContent).toBe(opened.id);
        const field = document.querySelector<HTMLInputElement>("form input[name='factory']");
        const links = [...document.querySelectorAll("a")].map(
          (link) => new URL(link.getAttribute("href")!, "https://wallie.test"),
        );
        expect(links.length, "a way to reset the filters").toBeGreaterThan(0);
        expect(links.map(({ searchParams }) => searchParams.get("factory"))).toEqual(
          links.map(() => opened.id),
        );
        expect(field?.value).toBe(opened.id);
      }),
      { numRuns: 80 },
    );
  });
});
