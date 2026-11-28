// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { BenchmarkComparisonExports } from "./benchmark-comparison-exports";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const endpoint = "/api/workspaces/example/factories/factory/benchmarks/experiments/example/exports";
const receipt = {
  exportId: "64600000-0000-4000-8000-000000000001",
  capturedAt: "2026-11-28T13:00:00Z",
  expiresAt: "2026-11-29T13:00:00Z",
  trialCount: 2,
  pageCount: 1,
  candidateCount: 2,
  candidatePageCount: 1,
};
const deadline = Date.parse(receipt.expiresAt);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows the saved count but removes manifest and part downloads at expiry without a reload", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(deadline + 60_000);
  render(
    <BenchmarkComparisonExports
      endpoint={endpoint}
      initialNow={new Date(deadline - 500).toISOString()}
      initialReceipts={[receipt]}
    />,
  );
  const manifest = screen.getByRole("link", { name: /Download result manifest captured/ });
  expect(manifest).toHaveAttribute("href", `${endpoint}/${receipt.exportId}`);
  expect(screen.getByText("Trial rows · 1 part")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(499);
  });
  expect(manifest).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.getByText(/2 trials · Expired/)).toBeVisible();
  expect(screen.getByText("Create a new snapshot to download these results.")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Download result manifest/ })).toBeNull();
  expect(screen.queryByText("Trial rows · 1 part")).toBeNull();
  expect(screen.queryByText("Configuration rows · 1 part")).toBeNull();
});

it("guards a download when the server-relative deadline passes before its timer runs", () => {
  vi.useFakeTimers();
  vi.setSystemTime(deadline + 60_000);
  const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
  render(
    <BenchmarkComparisonExports
      endpoint={endpoint}
      initialNow={new Date(deadline - 500).toISOString()}
      initialReceipts={[receipt]}
    />,
  );
  const manifest = screen.getByRole("link", { name: /Download result manifest captured/ });
  const click = () => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    let defaultPrevented;
    document.addEventListener(
      "click",
      () => {
        defaultPrevented = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    fireEvent(manifest, event);
    return defaultPrevented;
  };
  expect(click()).toBe(false);
  now.mockReturnValue(1_500);
  expect(click()).toBe(true);
  expect(screen.queryByRole("link", { name: /Download result manifest/ })).toBeNull();
});

it("replays an unconfirmed creation with the same request before exposing the receipt", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: "Raw diagnostic" }, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ ...receipt, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    );
  vi.stubGlobal("fetch", request);
  render(
    <BenchmarkComparisonExports
      endpoint={endpoint}
      initialNow={new Date().toISOString()}
      initialReceipts={[]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
  await screen.findByText("Couldn’t confirm the snapshot was saved. Retry the same request.");
  expect(screen.queryByRole("link", { name: /Download result manifest/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry snapshot request" }));
  await screen.findByRole("link", { name: /Download result manifest/ });
  expect(screen.getByText("Snapshot saved.")).toBeVisible();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].body).toBe(request.mock.calls[0][1].body);
});
