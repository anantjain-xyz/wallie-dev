import fc from "fast-check";
import type { ReactElement } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { workspaceFactorySwitchHref } from "@/components/app-shell/workspace-location";
import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import {
  analyticsCostFacetSchema,
  analyticsDeliveryStatusSchema,
  analyticsDimensionSchema,
  analyticsFlowPhaseSchema,
  analyticsRevertStatusSchema,
  parseAnalyticsQuery,
} from "@/features/factory-analytics/analytics-query";

import AnalyticsPage from "./analytics/page";
import BenchmarksPage from "./benchmarks/page";
import GovernancePage from "./governance/page";
import ScorersPage from "./scorers/page";

const { NEXT, PREVIOUS } = vi.hoisted(() => ({
  NEXT: "0b0e8c1c-7a3e-4b62-9d0a-6f1f6c9f1a02",
  PREVIOUS: "0b0e8c1c-7a3e-4b62-9d0a-6f1f6c9f1a01",
}));

vi.mock("@/features/factories/factory-options-data", () => {
  const options = [PREVIOUS, NEXT].map((id) => ({
    canManage: true,
    id,
    isDefault: false,
    name: id,
    status: "active",
  }));
  return {
    loadActiveWorkspaceFactoryOptions: async () => options,
    loadWorkspaceFactoryOptions: async () => options,
  };
});
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: { is_active: true, kind: "human" },
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "paper" },
  }),
}));

/** The filters a page tells the app shell to drop when the member switches factory. */
async function declaredResetParams(Page: typeof AnalyticsPage) {
  const element = (await Page({
    params: Promise.resolve({ workspaceSlug: "paper" }),
    searchParams: Promise.resolve({}),
  })) as ReactElement<{ snapshot: WorkspaceScopeSnapshot }>;
  return element.props.snapshot.resetParams;
}

const uuid = fc.uuid();
const cursor = fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/);
const optional = <T,>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });
const absent = fc.constant(undefined);

/** Per page: parameters that name one factory's records or list positions, and ones that do not. */
const pages = {
  benchmarks: {
    load: BenchmarksPage as typeof AnalyticsPage,
    scoped: { after: uuid, newSuite: fc.constant("1") },
    shared: { purpose: fc.constantFrom("holdout", "regression"), q: fc.string() },
  },
  governance: {
    load: GovernancePage as typeof AnalyticsPage,
    scoped: {
      actor: uuid,
      afterBinding: uuid,
      afterGrant: uuid,
      afterOAuthClient: uuid,
      afterOAuthGrant: uuid,
      afterPrincipal: uuid,
      afterToken: uuid,
      beforeAudit: cursor,
      binding: uuid,
      event: uuid,
      grant: uuid,
      mcpBinding: uuid,
      principal: uuid,
    },
    shared: {},
  },
  scorers: {
    load: ScorersPage as typeof AnalyticsPage,
    scoped: {
      after: uuid,
      preset: fc.constantFrom("blank", "tests"),
      q: fc.string(),
      revision: uuid,
    },
    shared: {},
  },
};

type Query = Record<string, string | undefined>;
const present = (query: Query) =>
  Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);

/** Switches factory from a page as the header does and reads the query of the resulting link. */
function switchFactory(page: string, query: Query, resetParams?: readonly string[]) {
  const search = new URLSearchParams(present(query)).toString();
  const href = workspaceFactorySwitchHref(`/w/paper/${page}`, search, NEXT, resetParams);
  return Object.fromEntries(new URL(href, "http://localhost").searchParams);
}

describe("switching factory", () => {
  let resetParams: Record<string, readonly string[] | undefined>;
  beforeAll(async () => {
    resetParams = {
      analytics: await declaredResetParams(AnalyticsPage),
      benchmarks: await declaredResetParams(pages.benchmarks.load),
      governance: await declaredResetParams(pages.governance.load),
      scorers: await declaredResetParams(pages.scorers.load),
    };
  });

  // Fix: 7cefcd34 (#763)
  it.each(["benchmarks", "governance", "scorers"] as const)(
    "drops every filter and cursor of the previous factory and keeps the rest on %s",
    (page) => {
      const optionalEach = (values: Record<string, fc.Arbitrary<string>>) =>
        fc.record(
          Object.fromEntries(Object.entries(values).map(([key, value]) => [key, optional(value)])),
        );
      fc.assert(
        fc.property(
          optionalEach(pages[page].scoped),
          optionalEach(pages[page].shared),
          (scoped, shared) => {
            const query = { factory: PREVIOUS, ...scoped, ...shared };
            expect(switchFactory(page, query, resetParams[page])).toEqual({
              ...Object.fromEntries(present(shared)),
              factory: NEXT,
            });
          },
        ),
      );
    },
  );

  // Fix: 7cefcd34 (#763)
  it("turns every valid Analytics link into a valid one that keeps the report filters and nothing that names the previous factory's records", () => {
    /** What each figure's evidence can be narrowed by. */
    const facets: Record<string, readonly string[]> = {
      "cost-merges": [],
      "delivery-cost": analyticsCostFacetSchema.options,
      deployment: analyticsDeliveryStatusSchema.options,
      flow: analyticsFlowPhaseSchema.options,
      merge: analyticsDeliveryStatusSchema.options,
      "operating-cost": analyticsCostFacetSchema.options,
      revert: analyticsRevertStatusSchema.options,
      throughput: [],
    };
    const evidence = fc.oneof(
      fc.constant({}),
      fc.constantFrom(...Object.keys(facets)).chain((metric) =>
        fc.record({
          bucket: metric === "throughput" ? optional(fc.string({ minLength: 1 })) : absent,
          cursor: optional(cursor),
          facet: facets[metric]!.length ? optional(fc.constantFrom(...facets[metric]!)) : absent,
          metric: fc.constant(metric),
          period: optional(fc.constantFrom("primary", "compare")),
        }),
      ),
    );
    /** The scorer panel's cohort, snapshot, day and page positions. */
    const scoring = fc.record({
      beforeCohortAt: optional(fc.constant("2026-05-02T00:00:00Z")),
      beforeCohortPolicy: optional(uuid),
      beforeRevisionAt: optional(fc.constant("2026-05-02T00:00:00Z")),
      beforeRevisionPolicy: optional(uuid),
      beforeRunFinishedAt: optional(fc.constant("2026-05-02T00:00:00Z")),
      beforeScoreRun: optional(uuid),
      cohort: optional(uuid),
      evaluationDay: optional(fc.constant("2026-05-02")),
      evaluationStatus: optional(fc.constantFrom("pass", "fail")),
      scoreSnapshot: optional(fc.constant(`7.${"a".repeat(64)}`)),
      scorerRevision: optional(uuid),
    });
    const routing = fc.oneof(
      fc.constant({}),
      fc.record({ routingAlert: optional(uuid), routingCanary: uuid }),
    );
    const report = fc.record({
      compare: optional(fc.constantFrom("previous", "off")),
      dimension: optional(fc.constantFrom(...analyticsDimensionSchema.options)),
      environment: optional(fc.constantFrom("staging", "production")),
      range: fc.constantFrom({}, { from: "2026-05-01", to: "2026-05-31" }),
    });
    fc.assert(
      fc.property(report, evidence, scoring, routing, (reported, selection, scores, canary) => {
        const { range, ...filters } = reported;
        const kept: Query = { ...filters, ...range };
        const query: Query = { factory: PREVIOUS, ...kept, ...selection, ...scores, ...canary };
        fc.pre(parseAnalyticsQuery(Object.fromEntries(present(query))).success);

        const switched = switchFactory("analytics", query, resetParams.analytics);
        const parsed = parseAnalyticsQuery(switched);
        expect(parsed).toMatchObject({ data: { evidence: null, factoryId: NEXT }, success: true });
        expect(switched).toEqual({ ...Object.fromEntries(present(kept)), factory: NEXT });
      }),
    );
  });
});
