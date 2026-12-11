// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { RunHistoryControls } from "@/features/settings/run-history-controls";
import type { RunExportSummary } from "@/lib/run-exports/contracts";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => ({ push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams("category=advanced"),
}));

const workspaceId = "00000000-0000-4000-8000-000000000001";
const exportId = "00000000-0000-4000-8000-000000000002";
const productId = "00000000-0000-4000-8000-000000000003";
const feedbackId = "00000000-0000-4000-8000-000000000004";
const factories: FactorySelectionOption[] = [
  { id: productId, name: "Product development", isDefault: true, status: "active" },
  { id: feedbackId, name: "Customer feedback", isDefault: false, status: "active" },
];
const queued: RunExportSummary = {
  id: exportId,
  requestedAt: "2026-11-15T00:00:00+00:00",
  snapshotAt: null,
  completedAt: null,
  expiresAt: "2026-11-16T00:00:00+00:00",
  status: "queued",
  itemCount: 0,
  processedCount: 0,
};

const retention = { transcriptDays: null, evidenceDays: 90, contextDays: 120 };
const retentionUrl = (factoryId: string) =>
  `/api/workspaces/${workspaceId}/factories/${factoryId}/run-retention`;
const exportsUrl = `/api/workspaces/${workspaceId}/run-exports`;

afterEach(() => {
  cleanup();
  push.mockReset();
  vi.unstubAllGlobals();
});

function setup(
  handlers: (url: string, init?: RequestInit) => Response,
  props: { factories?: FactorySelectionOption[] | null; selectedFactoryId?: string | null } = {},
) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => handlers(url, init));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const { container } = render(
    <PortalRootProvider>
      <main>
        <RunHistoryControls
          factories={props.factories === undefined ? factories : props.factories}
          selectedFactoryId={
            props.selectedFactoryId === undefined ? productId : props.selectedFactoryId
          }
          workspaceId={workspaceId}
        />
      </main>
    </PortalRootProvider>,
  );
  return { container, fetch, user };
}

describe("retention and exports", () => {
  it("edits the selected factory's limits beside a factory picker and keeps downloads private", async () => {
    const { container, fetch, user } = setup((url, init) => {
      if (url === retentionUrl(productId)) {
        return Response.json({
          retention: init?.method === "PUT" ? { ...retention, transcriptDays: 30 } : retention,
        });
      }
      if (url === exportsUrl) {
        return Response.json({
          exports: [
            { ...queued, status: "completed" },
            { ...queued, id: workspaceId, status: "expired" },
          ],
        });
      }
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    });

    const form = await screen.findByRole("form", { name: "Run retention for Product development" });
    expect(screen.getByRole("combobox", { name: "Factory" })).toHaveTextContent(
      "Product development",
    );
    await user.type(within(form).getByRole("spinbutton", { name: /^Transcript/ }), "30");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    await user.click(await screen.findByRole("button", { name: "Apply retention limits" }));
    await screen.findByText(/Retention saved for Product development/);
    // A saved limit can expire exports, so the export list reloads.
    await waitFor(() =>
      expect(fetch.mock.calls.filter(([url]) => url === exportsUrl).length).toBeGreaterThan(1),
    );
    expect(fetch.mock.calls.some(([url]) => url === retentionUrl(feedbackId))).toBe(false);
    expect(screen.getByRole("link", { name: "Download manifest" })).toHaveAttribute(
      "href",
      `${exportsUrl}/${exportId}`,
    );
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(
      await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    ).toHaveProperty("violations", []);
  });

  it("switches factories through ?factory=", async () => {
    const { user } = setup((url) =>
      url === exportsUrl ? Response.json({ exports: [] }) : Response.json({ retention }),
    );
    await screen.findByRole("form", { name: "Run retention for Product development" });
    await user.click(screen.getByRole("combobox", { name: "Factory" }));
    await user.click(await screen.findByRole("option", { name: "Customer feedback" }));
    expect(push).toHaveBeenCalledWith(`/w/acme/settings?category=advanced&factory=${feedbackId}`, {
      scroll: false,
    });
  });

  it("shows no limits for an unavailable factory and still offers exports", async () => {
    const { fetch } = setup(
      (url) =>
        url === exportsUrl
          ? Response.json({ exports: [] })
          : Response.json({ error: "Unexpected request" }, { status: 500 }),
      { selectedFactoryId: null },
    );
    expect(screen.getByRole("combobox", { name: "Factory" })).toHaveTextContent(
      "Factory unavailable",
    );
    expect(screen.getByText(/Retention limits are set per factory/)).toBeVisible();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Request export" })).toBeVisible();
    expect(fetch.mock.calls.every(([url]) => url === exportsUrl)).toBe(true);
  });

  it("reports factories that failed to load", async () => {
    setup((url) => (url === exportsUrl ? Response.json({ exports: [] }) : Response.json({})), {
      factories: null,
      selectedFactoryId: null,
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load factories.");
    expect(await screen.findByRole("button", { name: "Request export" })).toBeVisible();
  });

  it("reuses the request id after an uncertain export response", async () => {
    let attempts = 0;
    const { fetch, user } = setup((url, init) => {
      if (url === retentionUrl(productId)) return Response.json({ retention });
      if (init?.method !== "POST") return Response.json({ exports: attempts > 1 ? [queued] : [] });
      attempts += 1;
      return attempts === 1
        ? Response.json({ error: "Export response lost." }, { status: 503 })
        : Response.json({ export: queued }, { status: 202 });
    });
    const button = await screen.findByRole("button", { name: "Request export" });
    await screen.findByText("No exports yet.");
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Use Request export to check the same request.",
    );
    await user.click(button);
    expect(await screen.findByText("Queued")).toBeInTheDocument();
    expect(button).toBeDisabled();
    const submissions = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(submissions).toHaveLength(2);
    expect(submissions[0]?.[1]?.body).toBe(submissions[1]?.[1]?.body);
  });

  // jsdom can't measure layout; e2e/run-export-header-layout.spec.ts proves the button stays put.
  it("sizes the export header from a fixed basis so opening the expiry note can't move the button", async () => {
    setup((url) =>
      url === exportsUrl ? Response.json({ exports: [] }) : Response.json({ retention }),
    );
    const button = await screen.findByRole("button", { name: "Request export" });
    const text = screen.getByRole("heading", { name: "Exports", level: 3 }).parentElement!;
    expect(button.parentElement).toBe(text.parentElement);
    expect(text).toHaveClass("min-w-0", "flex-[1_1_18rem]");
    expect(button).toHaveClass("shrink-0");
    expect(screen.getByText(/Links expire within 7 days/)).toHaveClass("max-w-[60ch]");
  });
});
