import { beforeEach, expect, it, vi } from "vitest";

import AnalyticsPage from "./page";

const mocks = vi.hoisted(() => ({
  options: vi.fn(),
  context: vi.fn(),
  periods: vi.fn(),
  environments: vi.fn(),
  evidence: vi.fn(),
  routingCanary: vi.fn(),
  scoreTrends: vi.fn(),
  labels: vi.fn(),
}));

vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: mocks.options,
  loadWorkspaceFactoryOptions: mocks.options,
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: mocks.context,
  isWorkspaceOperator: () => true,
}));
vi.mock("@/features/factory-analytics/analytics-data", () => ({
  loadAnalyticsPeriods: mocks.periods,
  loadDeploymentEnvironments: mocks.environments,
  loadAnalyticsEvidence: mocks.evidence,
}));
vi.mock("@/features/factory-analytics/routing-canary-data", () => ({
  loadRoutingCanaryComparison: mocks.routingCanary,
}));
vi.mock("@/features/factory-analytics/analytics-labels", () => ({
  loadAnalyticsLabels: mocks.labels,
}));
vi.mock("@/lib/factory-evaluations/score-trends", () => ({
  loadScoreTrendPanel: mocks.scoreTrends,
}));

const factoryId = "63700000-0000-4000-8000-000000000002";
const supabase = { rpc: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.options.mockResolvedValue([
    { id: factoryId, name: "Reporting factory", status: "active", canManage: true },
  ]);
  mocks.context.mockResolvedValue({
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "example" },
    supabase,
  });
});

function open(factory: string, search: Record<string, string> = {}) {
  return AnalyticsPage({
    params: Promise.resolve({ workspaceSlug: "example" }),
    searchParams: Promise.resolve({ factory, from: "2026-11-01", to: "2026-11-08", ...search }),
  });
}

const pending = () => new Promise(() => {});

it("starts each scoped read once, in parallel, and hands the pending reads to the sections", async () => {
  const periods = pending();
  mocks.periods.mockReturnValue(periods);
  mocks.environments.mockReturnValue(pending());
  mocks.routingCanary.mockReturnValue(pending());
  mocks.scoreTrends.mockReturnValue(pending());

  const route = await open(factoryId);
  const body = route.props.children[1];
  const page = await body.type(body.props);

  expect(mocks.periods).toHaveBeenCalledExactlyOnceWith({
    supabase,
    workspaceId: "workspace",
    factoryId,
    query: expect.objectContaining({
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-08T00:00:00.000Z",
      // Comparison is off unless the link asks for it.
      comparison: null,
    }),
  });
  expect(page.props.reads.periodsRead).toBe(periods);
  expect(mocks.environments).toHaveBeenCalledOnce();
  expect(mocks.routingCanary).toHaveBeenCalledOnce();
  expect(mocks.scoreTrends).toHaveBeenCalledOnce();
  expect(mocks.evidence).not.toHaveBeenCalled();
  expect(supabase.rpc).not.toHaveBeenCalled();
});

it.each([
  ["off", null],
  ["previous", { from: "2026-10-25T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" }],
])("follows compare=%s from the link", async (compare, comparison) => {
  mocks.periods.mockReturnValue(pending());
  mocks.environments.mockReturnValue(pending());
  mocks.routingCanary.mockReturnValue(pending());
  mocks.scoreTrends.mockReturnValue(pending());
  const route = await open(factoryId, { compare });
  const body = route.props.children[1];
  await body.type(body.props);
  expect(mocks.periods.mock.calls[0]![0].query.comparison).toEqual(comparison);
});

it("reads only what a focused evidence view needs", async () => {
  mocks.periods.mockReturnValue(pending());
  mocks.evidence.mockReturnValue(pending());
  const route = await open(factoryId, { metric: "merge" });
  const body = route.props.children[1];
  await body.type(body.props);
  expect(mocks.evidence).toHaveBeenCalledOnce();
  expect(mocks.periods).toHaveBeenCalledOnce();
  expect(mocks.environments).not.toHaveBeenCalled();
  expect(mocks.routingCanary).not.toHaveBeenCalled();
  expect(mocks.scoreTrends).not.toHaveBeenCalled();
});

it("skips previous-period summaries an evidence view doesn’t show", async () => {
  mocks.periods.mockReturnValue(pending());
  mocks.evidence.mockReturnValue(pending());
  const revert = await open(factoryId, { compare: "previous", metric: "revert" });
  await revert.props.children[1].type(revert.props.children[1].props);
  expect(mocks.periods.mock.calls[0]![0].query.comparison).toBeNull();
  expect(mocks.evidence.mock.calls[0]![0].query.comparison).not.toBeNull();
  mocks.periods.mockClear();
  const merge = await open(factoryId, { compare: "previous", metric: "merge" });
  await merge.props.children[1].type(merge.props.children[1].props);
  expect(mocks.periods.mock.calls[0]![0].query.comparison).not.toBeNull();
});

it.each(["all", "63700000-0000-4000-8000-000000000003"])(
  "does not start reporting reads for an unavailable scope %s",
  async (factory) => {
    await open(factory);
    expect(mocks.periods).not.toHaveBeenCalled();
    expect(mocks.environments).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
  },
);

it("does not read archived reporting health, even through its exact filter URL", async () => {
  mocks.options.mockResolvedValue([
    { id: factoryId, name: "Archived reporting", status: "archived", canManage: true },
  ]);
  await open(factoryId);
  expect(mocks.periods).not.toHaveBeenCalled();
  expect(mocks.environments).not.toHaveBeenCalled();
  expect(supabase.rpc).not.toHaveBeenCalled();
});
