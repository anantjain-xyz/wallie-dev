// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import {
  buildComparison,
  buildFrontier,
  fixtureId,
} from "@/features/factory-benchmarks/benchmark-comparison.fixtures";

import BenchmarkComparisonPage from "./page";

const { awaitingScores } = vi.hoisted(() => ({ awaitingScores: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/app-shell/workspace-factory-page.server", () => ({
  WorkspaceResourceScope: () => null,
}));
vi.mock("@/features/factory-benchmarks/suites-data", () => {
  const query: Record<string, unknown> = {
    maybeSingle: async () => ({ data: null, error: null }),
  };
  query.select = query.eq = () => query;
  return {
    loadBenchmarkScope: async () => ({
      canEdit: false,
      factory: { canManage: true, id: fixtureId(6), name: "Paper", status: "active" },
      supabase: { from: () => query },
      workspaceId: fixtureId(7),
    }),
  };
});
vi.mock("@/features/factory-benchmarks/benchmark-model-prices-data", () => ({
  loadBenchmarkModelPrices: async () => null,
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({ currentMember: {}, user: { id: "viewer" } }),
}));
vi.mock("@/lib/factory-benchmarks/experiment-axes", () => ({
  loadBenchmarkDefinitionChoices: async () => [],
}));
vi.mock("@/lib/factory-benchmarks/comparison", async (original) => ({
  ...(await original<typeof import("@/lib/factory-benchmarks/comparison")>()),
  listBenchmarkComparisonExports: async () => ({ items: [], nextCursor: null }),
  listBenchmarkComparisonsAwaitingScores: awaitingScores,
  readBenchmarkComparison: async () => buildComparison(),
  readBenchmarkFrontier: async () => buildFrontier(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));

afterEach(cleanup);

const open = async () =>
  render(
    await BenchmarkComparisonPage({
      params: Promise.resolve({
        experimentId: fixtureId(1),
        suiteId: fixtureId(2),
        workspaceSlug: "paper",
      }),
      searchParams: Promise.resolve({}),
    }),
  );

// The frontier covers one scorer, so its result can be ready while another
// scorer still works. The suite list calls that comparison Scoring.
it("keeps offering a refresh until every scorer has finished, like the suite list", async () => {
  awaitingScores.mockResolvedValue(new Set([fixtureId(1)]));
  await open();
  expect(screen.getByRole("button", { name: /refresh/i })).toBeVisible();
  expect(screen.getByText(/trials finished, waiting for scores/)).toBeVisible();
  expect(screen.getByText("Active · waiting for scores")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Export results" })).toBeNull();
});

it("offers the export once every score is in", async () => {
  awaitingScores.mockResolvedValue(new Set());
  await open();
  expect(screen.getByRole("link", { name: "Export results" })).toBeVisible();
  expect(screen.queryByText(/waiting for scores/)).toBeNull();
});
