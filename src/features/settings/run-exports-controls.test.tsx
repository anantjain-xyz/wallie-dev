// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RunExportsControls } from "@/features/settings/run-exports-controls";
import type { RunExportSummary } from "@/lib/run-exports/contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const exportId = "00000000-0000-4000-8000-000000000002";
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
const exportsUrl = `/api/workspaces/${workspaceId}/run-exports`;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(handlers: (url: string, init?: RequestInit) => Response) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => handlers(url, init));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const { container } = render(
    <main>
      <RunExportsControls workspaceId={workspaceId} />
    </main>,
  );
  return { container, fetch, user };
}

describe("run exports", () => {
  it("lists exports, keeps downloads private and never asks for retention", async () => {
    const { container, fetch } = setup((url) =>
      url === exportsUrl
        ? Response.json({
            exports: [
              { ...queued, status: "completed" },
              { ...queued, id: workspaceId, status: "expired" },
            ],
          })
        : Response.json({ error: "Unexpected request" }, { status: 500 }),
    );
    expect(await screen.findByRole("link", { name: "Download manifest" })).toHaveAttribute(
      "href",
      `${exportsUrl}/${exportId}`,
    );
    expect(screen.getByText("Expired")).toBeInTheDocument();
    // Retention is per factory, on Factory → Policies.
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(fetch.mock.calls.every(([url]) => url === exportsUrl)).toBe(true);
    expect(
      await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    ).toHaveProperty("violations", []);
  });

  it("reuses the request id after an uncertain export response", async () => {
    let attempts = 0;
    const { fetch, user } = setup((_url, init) => {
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
    setup(() => Response.json({ exports: [] }));
    const button = await screen.findByRole("button", { name: "Request export" });
    const text = screen.getByRole("heading", { name: "Exports", level: 3 }).parentElement!;
    expect(button.parentElement).toBe(text.parentElement);
    expect(text).toHaveClass("min-w-0", "flex-[1_1_18rem]");
    expect(button).toHaveClass("shrink-0");
    expect(screen.getByText(/Links expire within 7 days/)).toHaveClass("max-w-[60ch]");
  });
});
