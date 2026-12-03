// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { flowSummary, readyPeriod } from "./analytics-test-fixtures";
import { ReportingHealth } from "./reporting-health";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);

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
        },
      },
    },
  };
  render(
    await ReportingHealth({
      supabase: { rpc: () => ({ abortSignal }) } as unknown as Supabase,
      workspaceId: "workspace",
      factoryId: "factory",
      // A pending report read is awaited alongside the health read.
      periods: Promise.resolve({ primary, comparison: null }),
      showSinceHref: (day) => `?from=${day}`,
    }),
  );
  expect(screen.getByText("Current")).toBeVisible();
  expect(screen.getByText(/^20 Nov.*10:00 UTC$/)).toBeVisible();
  expect(screen.getByText("nothing")).toBeVisible();
  const coverage = within(screen.getByRole("group", { name: /Recording coverage/ }));
  expect(coverage.getByText("since 6 Nov")).toBeInTheDocument();
  expect(coverage.getByText("not recorded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show since 7 Nov 2026" })).toHaveAttribute(
    "href",
    "?from=2026-11-07",
  );
  expect(screen.queryByRole("button", { name: /projection/ })).not.toBeInTheDocument();
});
