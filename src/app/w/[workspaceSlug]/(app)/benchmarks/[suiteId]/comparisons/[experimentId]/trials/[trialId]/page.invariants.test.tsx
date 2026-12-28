import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { BenchmarkComparisonTrials } from "@/features/factory-benchmarks/benchmark-comparison-results";
import {
  buildComparison,
  buildFrontier,
  fixtureId,
  fixtureKey,
} from "@/features/factory-benchmarks/benchmark-comparison.fixtures";
import { BenchmarkTrialEvidenceView } from "@/features/factory-benchmarks/benchmark-trial-evidence-view";
import type { Database } from "@/lib/supabase/database.types";

import BenchmarkComparisonPage from "../../page";
import BenchmarkTrialPage from "./page";

const mocks = vi.hoisted(() => ({ comparison: vi.fn(), frontier: vi.fn() }));

vi.mock("@/features/factory-benchmarks/suites-data", () => ({
  loadBenchmarkScope: async (_slug: string, factory: string) => ({
    canEdit: false,
    factory: { canManage: true, id: factory, name: "Paper", status: "active" },
    supabase: createClient<Database>("https://db.wallie.test", "anon", {
      auth: { persistSession: false },
      global: { fetch: async () => Response.json([]) },
    }),
    workspaceId: fixtureId(7),
  }),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: async () => ({ currentMember: {}, user: { id: "viewer" } }),
}));
vi.mock("@/lib/factory-benchmarks/comparison", async (original) => ({
  ...(await original<typeof import("@/lib/factory-benchmarks/comparison")>()),
  listBenchmarkComparisonExports: async () => ({ exports: [], nextCursor: null }),
  listBenchmarkComparisonsAwaitingScores: async () => new Set(),
  readBenchmarkComparison: mocks.comparison,
  readBenchmarkFrontier: mocks.frontier,
}));
vi.mock("@/lib/factory-benchmarks/experiment-axes", () => ({
  loadBenchmarkDefinitionChoices: async () => [],
}));
vi.mock("@/features/factory-benchmarks/benchmark-model-prices-data", () => ({
  loadBenchmarkModelPrices: async () => null,
}));
vi.mock("@/lib/factory-benchmarks/trial-evidence", () => ({
  readBenchmarkTrialPageEvidence: async () => ({ detail: {}, transcript: null }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));

/** The props a page passes to one of its sections, found without rendering the rest. */
function sectionProps<P>(node: ReactNode, section: (props: P) => ReactNode): P | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = sectionProps(child, section);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<P & { children?: ReactNode }>(node)) return undefined;
  if (node.type === section) return node.props;
  return sectionProps(node.props.children, section);
}

type Query = Record<string, string | undefined>;
const path = { experimentId: fixtureId(1), suiteId: fixtureId(2), workspaceSlug: "paper" };
const trialId = fixtureId(50);

async function openComparison(query: Query) {
  vi.clearAllMocks();
  mocks.comparison.mockResolvedValue(buildComparison());
  mocks.frontier.mockResolvedValue(buildFrontier());
  const page = await BenchmarkComparisonPage({
    params: Promise.resolve(path),
    searchParams: Promise.resolve(query),
  });
  return {
    reads: [mocks.comparison, mocks.frontier].map((read) => read.mock.calls[0][1]),
    trialHref: sectionProps(page, BenchmarkComparisonTrials)!.trialHref(trialId),
  };
}
const queryOf = (href: string): Query =>
  Object.fromEntries(new URL(href, "https://wallie.test").searchParams);

/** Ten times a whole number, written the ways the comparison reads it: `5e1`, `5E+1`, `500e-1`. */
const exponent = (range: { max: number; min: number }) =>
  fc
    .tuple(fc.integer(range), fc.constantFrom("e1", "E1", "e+1", "00e-1"))
    .map(([value, suffix]) => `${value}${suffix}`);
const percent = fc.oneof(
  fc.integer({ min: 0, max: 10_000 }).map((basisPoints) => String(basisPoints / 100)),
  fc.integer({ min: 0, max: 100 }).map((value) => `${value}.`),
  fc.integer({ min: 0, max: 99 }).map((value) => `.${String(value).padStart(2, "0")}`),
  exponent({ max: 10, min: 0 }),
);
const optional = <T,>(value: fc.Arbitrary<T>) =>
  fc.oneof({ arbitrary: value, weight: 3 }, { arbitrary: fc.constant(undefined), weight: 1 });
const comparisonQuery = fc.record({
  afterFrontierCandidateKey: optional(fc.integer({ min: 1, max: 9 }).map(fixtureKey)),
  trialsAfter: optional(fc.uuid()),
  minResolvedTrials: optional(
    fc.oneof(fc.integer({ min: 2, max: 40 }).map(String), exponent({ max: 4, min: 1 })),
  ),
  qualityFloorPercent: optional(percent),
  scorerRevisionId: optional(fc.uuid()),
});

describe("Benchmark trial page", () => {
  // Fix: 86fbaf5d (#992)
  it("returns to the comparison it was opened from: same scorer, floor, minimum, cursors", async () => {
    await fc.assert(
      fc.asyncProperty(comparisonQuery, fc.uuid(), async (settings, factory) => {
        const opened = await openComparison({ ...settings, factory });
        const trialPage = await BenchmarkTrialPage({
          params: Promise.resolve({ ...path, trialId }),
          searchParams: Promise.resolve(queryOf(opened.trialHref)),
        });
        const back = sectionProps(trialPage, BenchmarkTrialEvidenceView)!.comparisonHref;
        const kept = Object.fromEntries(
          Object.entries({ ...settings, factory }).filter(([, value]) => value !== undefined),
        );
        expect(queryOf(back), "query of the back link").toEqual(kept);
        const reopened = await openComparison(queryOf(back));
        expect(reopened.reads).toEqual(opened.reads);
      }),
      { numRuns: 60 },
    );
  });
});
