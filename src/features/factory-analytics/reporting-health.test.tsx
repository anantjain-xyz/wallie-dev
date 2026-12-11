// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render as renderUi, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { deploymentTracking, flowSummary, readyPeriod } from "./analytics-test-fixtures";
import { ReportingHealth } from "./reporting-health";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);

/**
 * Deep-analysis sections are closed on phones only; from sm they always show,
 * so these tests read them open.
 */
function sectionDisclosures(container: HTMLElement) {
  return [...container.querySelectorAll("details")].filter((details) =>
    details.querySelector(":scope > section"),
  );
}

function render(ui: Parameters<typeof renderUi>[0]) {
  const result = renderUi(ui);
  sectionDisclosures(result.container).forEach((details) => {
    details.open = true;
  });
  return result;
}

type Supabase = Parameters<typeof ReportingHealth>[0]["supabase"];
const window = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" };

it("bounds a failed, scope-specific health read and shows recovery without controls", async () => {
  const abortSignal = vi.fn().mockRejectedValue(new Error("Read timed out"));
  const rpc = vi.fn().mockReturnValue({ abortSignal });
  const body = await ReportingHealth({
    supabase: { rpc } as unknown as Supabase,
    workspaceId: "workspace",
    factoryId: "factory",
    periods: null,
    showSinceHref: (day) => `?from=${day}`,
  });
  render(body);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_factory_flow_projection_health", {
    p_workspace_id: "workspace",
    p_factory_id: "factory",
  });
  expect(abortSignal).toHaveBeenCalledWith(expect.objectContaining({ aborted: false }));
  expect(screen.getByRole("heading", { name: "Data health" })).toBeVisible();
  expect(screen.getByText("Health unavailable", { exact: true })).toBeVisible();
  expect(screen.getByText(/Reload this page to try again/)).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByText("Last update")).not.toBeInTheDocument();
});

it("shows freshness facts, report coverage and the first recorded day", async () => {
  const health = {
    status: "ready",
    canManage: false,
    paused: false,
    pausedAt: null,
    oldestPendingAt: null,
    lagSeconds: null,
    lastAttemptAt: "2026-11-20T10:00:00Z",
    lastSuccessAt: "2026-11-20T10:00:00Z",
    sourceSnapshotAt: "2026-11-20T10:00:00Z",
    failedAt: null,
    retryAfter: null,
    failedAttempts: 0,
    rebuild: { state: "idle", requestedAt: null, completedAt: null },
    evaluatedAt: "2026-11-20T10:05:00Z",
  };
  const abortSignal = vi.fn().mockResolvedValue({ data: health, error: null });
  const base = readyPeriod(window);
  const flow = flowSummary(window);
  const primary = {
    ...base,
    flow: {
      status: "ready" as const,
      data: {
        ...flow,
        coverage: {
          ...flow.coverage,
          lifecycleFrom: "2026-11-06T09:30:00Z",
          deploymentsFrom: null,
          lifecycleWindowCovered: false,
          unplacedSessions: 2,
        },
      },
    },
  };
  const body = await ReportingHealth({
    supabase: { rpc: () => ({ abortSignal }) } as unknown as Supabase,
    workspaceId: "workspace",
    factoryId: "factory",
    periods: Promise.resolve({ primary, comparison: null }),
    showSinceHref: (day) => `?from=${day}`,
  });
  await act(async () => {
    render(body);
  });
  sectionDisclosures(document.body).forEach((details) => {
    details.open = true;
  });
  expect(screen.getByText("Current")).toBeVisible();
  expect(screen.getByText(/^20 Nov.*10:00 UTC$/)).toBeVisible();
  expect(screen.getByText("nothing")).toBeVisible();
  const coverage = within(await screen.findByRole("group", { name: /Recording coverage/ }));
  expect(coverage.getByText("since 6 Nov")).toBeInTheDocument();
  // Without a tracking read, no deployment coverage means no source.
  expect(coverage.getByText("not connected")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show since 7 Nov 2026" })).toHaveAttribute(
    "href",
    "?from=2026-11-07",
  );
  expect(screen.getByRole("heading", { name: "Data quality" })).toBeVisible();
  expect(screen.getByText("Unaccounted gaps")).toBeVisible();
  expect(screen.getByText(/across 4 sessions, left out of phase shares$/)).toBeVisible();
  expect(
    screen.getByText("2 sessions were created before recording started (6 Nov 2026)"),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: /projection/ })).not.toBeInTheDocument();
});

it("shows status and controls before the report read lands, then fills in coverage", async () => {
  const health = {
    status: "paused",
    canManage: true,
    paused: true,
    pausedAt: "2026-11-20T10:00:00Z",
    oldestPendingAt: null,
    lagSeconds: null,
    lastAttemptAt: "2026-11-20T10:00:00Z",
    lastSuccessAt: "2026-11-20T10:00:00Z",
    sourceSnapshotAt: "2026-11-20T10:00:00Z",
    failedAt: null,
    retryAfter: null,
    failedAttempts: 0,
    rebuild: { state: "idle", requestedAt: null, completedAt: null },
    evaluatedAt: "2026-11-20T10:05:00Z",
  };
  const abortSignal = vi.fn().mockResolvedValue({ data: health, error: null });
  let land: (periods: Parameters<typeof ReportingHealth>[0]["periods"]) => void = () => {};
  const periods = new Promise<Awaited<Parameters<typeof ReportingHealth>[0]["periods"]>>(
    (resolve) => {
      land = resolve as typeof land;
    },
  );
  const body = await ReportingHealth({
    supabase: { rpc: () => ({ abortSignal }) } as unknown as Supabase,
    workspaceId: "workspace",
    factoryId: "factory",
    periods,
    showSinceHref: (day) => `?from=${day}`,
  });
  await act(async () => {
    render(body);
  });
  sectionDisclosures(document.body).forEach((details) => {
    details.open = true;
  });
  expect(screen.getByText("Paused", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Resume data updates" })).toBeVisible();
  expect(screen.getByText("Loading recording coverage…")).toBeVisible();
  expect(screen.queryByText("Recording since")).not.toBeInTheDocument();
  await act(async () => {
    land({ primary: readyPeriod(window), comparison: null });
  });
  expect(await screen.findByRole("group", { name: /Recording coverage/ })).toBeVisible();
  expect(screen.getByText("Recording since")).toBeVisible();
  expect(screen.queryByText("Loading recording coverage…")).not.toBeInTheDocument();
});

const readyHealth = {
  status: "ready",
  canManage: false,
  paused: false,
  pausedAt: null,
  oldestPendingAt: null,
  lagSeconds: null,
  lastAttemptAt: "2026-11-20T10:00:00Z",
  lastSuccessAt: "2026-11-20T10:00:00Z",
  sourceSnapshotAt: "2026-11-20T10:00:00Z",
  failedAt: null,
  retryAfter: null,
  failedAttempts: 0,
  rebuild: { state: "idle", requestedAt: null, completedAt: null },
  evaluatedAt: "2026-11-20T10:05:00Z",
};

async function renderCoverage(tracking: ReturnType<typeof deploymentTracking>) {
  const abortSignal = vi.fn().mockResolvedValue({ data: readyHealth, error: null });
  const primary = {
    ...readyPeriod(window),
    deploymentTracking: { status: "ready" as const, data: tracking },
  };
  const body = await ReportingHealth({
    supabase: { rpc: () => ({ abortSignal }) } as unknown as Supabase,
    workspaceId: "workspace",
    factoryId: "factory",
    periods: Promise.resolve({ primary, comparison: null }),
    showSinceHref: (day) => `?from=${day}`,
  });
  await act(async () => {
    render(body);
  });
  sectionDisclosures(document.body).forEach((details) => {
    details.open = true;
  });
  return within(await screen.findByRole("group", { name: /Recording coverage/ }));
}

it("shows deployments as not connected, never as covered, without a source", async () => {
  const coverage = await renderCoverage(
    deploymentTracking({ connected: false, coverageFrom: null, sources: [] }),
  );
  expect(coverage.getByText("not connected")).toBeInTheDocument();
  expect(coverage.queryByText("Deployments recorded")).not.toBeInTheDocument();
  expect(screen.getByText(/No deployment source is connected/)).toBeVisible();
  expect(screen.queryByText(/check the deployment source/)).not.toBeInTheDocument();
});

it("warns when merges landed but no deployment was received", async () => {
  const coverage = await renderCoverage(
    deploymentTracking({ deploymentsInWindow: 0, linkedDeploymentsInWindow: 0 }),
  );
  expect(coverage.queryByText("not connected")).not.toBeInTheDocument();
  expect(
    screen.getByText("29 merges, 0 deployments received — check the deployment source."),
  ).toBeVisible();
});
