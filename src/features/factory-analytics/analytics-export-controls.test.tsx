// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyticsExportControls,
  AnalyticsExportMenu,
  exportPanelShift,
  resetAnalyticsExportStateForTests,
} from "./analytics-export-controls";

const workspaceId = "58200000-0000-4000-8000-000000000001";
const factoryId = "58200000-0000-4000-8000-000000000002";
const exportId = "58200000-0000-4000-8000-000000000003";
const path = "/api/workspaces/" + workspaceId + "/factories/" + factoryId + "/analytics-exports";
const filters = {
  from: "2026-11-01",
  to: "2026-11-07",
  compare: "previous",
  dimension: "model",
} as const;

afterEach(() => {
  cleanup();
  resetAnalyticsExportStateForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("analytics export controls", () => {
  it("shares a snapshot and a retry identity between controls for the same filters", async () => {
    const requests: unknown[] = [];
    const fetch = vi.fn(async (_path: string, request: RequestInit) => {
      requests.push(JSON.parse(String(request.body)));
      if (requests.length === 1) throw new Error("Connection lost after capture");
      return Response.json({
        id: exportId,
        createdAt: "2026-11-19T00:00:00Z",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    });
    vi.stubGlobal("fetch", fetch);
    const props = { workspaceId, factoryId, filters };
    // The phone summary row's control starts the request, then goes away
    // (an evidence view keeps only the header's).
    const phone = render(<AnalyticsExportControls {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Connection interrupted");
    phone.unmount();

    render(<AnalyticsExportControls {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
    expect(await screen.findByRole("link", { name: "Download CSV" })).toBeVisible();
    expect(requests[1]).toEqual(requests[0]);

    // A control mounted later for the same filters shows the same snapshot.
    render(<AnalyticsExportControls {...props} />);
    expect(screen.getAllByRole("link", { name: "Download JSON" })).toHaveLength(2);
    // Other filters start empty.
    cleanup();
    render(<AnalyticsExportControls {...props} filters={{ ...filters, compare: undefined }} />);
    expect(screen.queryByRole("link", { name: "Download CSV" })).toBeNull();
  });

  it("waits for an explicit capture, retains its request ID on retry, and offers both formats for one snapshot", async () => {
    const requests: unknown[] = [];
    const fetch = vi.fn(async (_path: string, request: RequestInit) => {
      requests.push(JSON.parse(String(request.body)));
      if (requests.length === 1) throw new Error("Connection lost after capture");
      return Response.json({
        id: exportId,
        createdAt: "2026-11-19T00:00:00.123456Z",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    });
    vi.stubGlobal("fetch", fetch);
    render(
      <AnalyticsExportControls workspaceId={workspaceId} factoryId={factoryId} filters={filters} />,
    );
    expect(fetch).not.toHaveBeenCalled();

    const capture = screen.getByRole("button", { name: "Create snapshot" });
    fireEvent.click(capture);
    expect(await screen.findByRole("alert")).toHaveTextContent("Connection interrupted");
    fireEvent.click(capture);

    expect(await screen.findByRole("link", { name: "Download CSV" })).toHaveAttribute(
      "href",
      path + "/" + exportId + "?format=csv",
    );
    expect(screen.getByRole("link", { name: "Download JSON" })).toHaveAttribute(
      "href",
      path + "/" + exportId + "?format=json",
    );
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual({
      ...filters,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(requests[0]).toEqual(requests[1]);
    expect(fetch).toHaveBeenCalledWith(path, expect.objectContaining({ method: "POST" }));
  });
  it.each(["expired", "unavailable"])("offers recovery for an %s snapshot", async (state) => {
    const fetch = vi.fn(async (input: string) =>
      input.endsWith("?format=json")
        ? new Response(null, { status: 404 })
        : Response.json({
            id: exportId,
            createdAt: "2026-11-19T00:00:00Z",
            expiresAt: new Date(Date.now() + (state === "expired" ? -1 : 86_400_000)).toISOString(),
          }),
    );
    vi.stubGlobal("fetch", fetch);
    render(
      <AnalyticsExportControls workspaceId={workspaceId} factoryId={factoryId} filters={filters} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
    if (state === "unavailable") {
      fireEvent.click(await screen.findByRole("link", { name: "Download JSON" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "This snapshot is no longer available",
      );
    } else {
      expect(await screen.findByRole("status")).toHaveTextContent("Snapshot expired");
    }
    expect(screen.getByRole("button", { name: "Create new snapshot" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Download CSV" })).not.toBeInTheDocument();
  });
  it("does not let a replaced receipt's expiry timer expire the new receipt", async () => {
    const replacement = "58200000-0000-4000-8000-000000000004";
    const now = Date.parse("2026-11-19T00:00:00Z");
    vi.useFakeTimers({ now, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const timers = vi.spyOn(window, "setTimeout");
    const firstLifetime = 60_000;
    const nextLifetime = 120_000;
    const receipt = (id: string, lifetime: number) =>
      Response.json({
        id,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + lifetime).toISOString(),
      });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(receipt(exportId, firstLifetime))
        .mockResolvedValueOnce(receipt(replacement, nextLifetime)),
    );
    render(
      <AnalyticsExportControls workspaceId={workspaceId} factoryId={factoryId} filters={filters} />,
    );
    const capture = screen.getByRole("button", { name: "Create snapshot" });
    await act(async () => {
      fireEvent.click(capture);
    });
    expect(screen.getByRole("link", { name: "Download JSON" })).toHaveAttribute(
      "href",
      path + "/" + exportId + "?format=json",
    );
    const first = timers.mock.calls.find(([, delay]) => delay === firstLifetime)?.[0];
    if (typeof first !== "function") throw new Error("First expiry callback was not scheduled");
    await act(async () => {
      fireEvent.click(capture);
    });
    const replacementHref = path + "/" + replacement + "?format=json";
    expect(screen.getByRole("link", { name: "Download JSON" })).toHaveAttribute(
      "href",
      replacementHref,
    );

    act(() => {
      vi.advanceTimersByTime(firstLifetime);
      first();
    });
    expect(screen.getByRole("link", { name: "Download JSON" })).toHaveAttribute(
      "href",
      replacementHref,
    );

    act(() => {
      vi.advanceTimersByTime(nextLifetime - firstLifetime - 1);
    });
    expect(screen.getByRole("link", { name: "Download JSON" })).toHaveAttribute(
      "href",
      replacementHref,
    );
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Snapshot expired");
    expect(screen.getByRole("button", { name: "Create new snapshot" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Download CSV" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Download JSON" })).not.toBeInTheDocument();
  });

  it("keeps the export panel inside the viewport wherever the button sits", () => {
    // Right-anchored under a left-hand button on a 390px phone: pulled back on-screen.
    expect(exportPanelShift(-273, 85, 390)).toBe(289);
    // Already inside the margins (desktop): untouched.
    expect(exportPanelShift(880, 1264, 1280)).toBe(0);
    // Overflowing the right edge: pulled left, never past the left margin.
    expect(exportPanelShift(60, 400, 390)).toBe(-26);
    expect(exportPanelShift(20, 400, 390)).toBe(-4);
  });

  it("shifts the open panel back on-screen", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const translated = this.style.translate ? Number.parseFloat(this.style.translate) : 0;
      return { left: -273 + translated, right: 85 + translated } as DOMRect;
    });
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(390);

    render(
      <AnalyticsExportMenu factoryId={factoryId} filters={filters} workspaceId={workspaceId} />,
    );
    const toggle = screen.getByRole("button", { name: "Export" });
    const panel = document.getElementById(String(toggle.getAttribute("aria-controls")));

    fireEvent.click(toggle);
    expect(panel).toBeVisible();
    expect(panel?.style.translate).toBe("289px 0");
  });
});
