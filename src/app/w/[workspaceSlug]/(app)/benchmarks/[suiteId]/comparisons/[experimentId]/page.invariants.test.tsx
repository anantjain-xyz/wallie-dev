import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
  buildComparison,
  buildFrontier,
  fixtureId,
} from "@/features/factory-benchmarks/benchmark-comparison.fixtures";
import type { Database } from "@/lib/supabase/database.types";

import BenchmarkComparisonPage from "./page";

const mocks = vi.hoisted(() => ({
  candidates: [] as string[],
  comparison: vi.fn(),
  frontier: vi.fn(),
}));

vi.mock("@/features/factory-benchmarks/suites-data", () => ({
  loadBenchmarkScope: async () => ({
    canEdit: true,
    factory: { canManage: true, id: fixtureId(6), name: "Paper", status: "active" },
    supabase: {},
    workspaceId: fixtureId(7),
  }),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({ currentMember: {}, user: { id: "viewer" } }),
}));
vi.mock("@/lib/factory-benchmarks/comparison", async (original) => ({
  ...(await original<typeof import("@/lib/factory-benchmarks/comparison")>()),
  listBenchmarkComparisonExports: async () => ({ exports: [], nextCursor: null }),
  readBenchmarkComparison: mocks.comparison,
  readBenchmarkFrontier: mocks.frontier,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () =>
    createClient<Database>("https://db.wallie.test", "service", {
      auth: { persistSession: false },
      global: {
        fetch: async () =>
          Response.json(mocks.candidates.map((candidate_key) => ({ candidate_key }))),
      },
    }),
}));

const key = fc
  .array(fc.constantFrom(..."0123456789abcdef"), { minLength: 64, maxLength: 64 })
  .map((digits) => digits.join(""));
const PAGE = 16;

describe("Benchmark comparison page", () => {
  // Fix: 86fbaf5d (#992)
  it("pages the configuration table and the frontier together, and to the linked candidate", async () => {
    const scenario = fc.uniqueArray(key, { minLength: 1, maxLength: 40 }).chain((candidates) => {
      const cursor = fc.option(fc.constantFrom(...candidates), { nil: undefined });
      return fc.record({
        candidates: fc.constant(candidates),
        query: fc.record({
          afterCandidateKey: cursor,
          afterFrontierCandidateKey: cursor,
          routingCandidateKey: cursor,
        }),
      });
    });
    await fc.assert(
      fc.asyncProperty(scenario, async ({ candidates, query }) => {
        vi.clearAllMocks();
        mocks.candidates = candidates;
        // Another suite's result: the page stops after the reads this property is about.
        mocks.comparison.mockResolvedValue(buildComparison());
        mocks.frontier.mockResolvedValue(buildFrontier());
        await expect(
          BenchmarkComparisonPage({
            params: Promise.resolve({
              experimentId: fixtureId(1),
              suiteId: fixtureId(9),
              workspaceSlug: "paper",
            }),
            searchParams: Promise.resolve(query),
          }),
        ).rejects.toThrow("404");

        const shown = [mocks.comparison, mocks.frontier].map((read) => {
          const after: string | undefined = read.mock.calls[0][1].afterCandidateKey;
          const start = after === undefined ? 0 : candidates.indexOf(after) + 1;
          return candidates.slice(start, start + PAGE);
        });
        expect(shown[0], "table page equals frontier page").toEqual(shown[1]);
        if (query.routingCandidateKey) expect(shown[0][0]).toBe(query.routingCandidateKey);
      }),
      { numRuns: 60 },
    );
  });

  it("continues after a trial from `trialsAfter` only, so an old `afterTrialId` link opens the first page", async () => {
    mocks.candidates = [];
    const trialsAfter = fixtureId(20);
    for (const [query, expected] of [
      [{ trialsAfter }, trialsAfter],
      [{ afterTrialId: trialsAfter }, undefined],
    ] as const) {
      vi.clearAllMocks();
      mocks.comparison.mockResolvedValue(buildComparison());
      mocks.frontier.mockResolvedValue(buildFrontier());
      await expect(
        BenchmarkComparisonPage({
          params: Promise.resolve({
            experimentId: fixtureId(1),
            suiteId: fixtureId(9),
            workspaceSlug: "paper",
          }),
          searchParams: Promise.resolve(query),
        }),
      ).rejects.toThrow("404");
      expect(mocks.comparison.mock.calls[0][1].trialsAfter).toBe(expected);
    }
  });
});
