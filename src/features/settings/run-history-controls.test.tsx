// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { RunHistoryControls } from "@/features/settings/run-history-controls";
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

const retention = { transcriptDays: null, evidenceDays: 90, contextDays: 120 };
const retentionUrl = `/api/workspaces/${workspaceId}/run-retention`;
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
    <PortalRootProvider>
      <main>
        <RunHistoryControls workspaceId={workspaceId} />
      </main>
    </PortalRootProvider>,
  );
  return { container, fetch, user };
}

describe("run history settings", () => {
  it(
    "waits for confirmation before applying the first finite limit and keeps downloads private",
    { timeout: 15_000 },
    async () => {
      const { container, fetch, user } = setup((url, init) => {
        if (url === retentionUrl) {
          return Response.json({
            retention: init?.method === "PUT" ? { ...retention, transcriptDays: 30 } : retention,
          });
        }
        return Response.json({
          exports: [
            { ...queued, status: "completed" },
            { ...queued, id: workspaceId, status: "expired" },
          ],
        });
      });

      const transcript = await screen.findByRole("spinbutton", {
        name: "Transcript retention (days)",
      });
      expect(transcript).toHaveValue(null);
      expect(
        screen.getByRole("spinbutton", { name: "Validation evidence retention (days)" }),
      ).toHaveValue(90);
      expect(transcript).toHaveAccessibleDescription(/1 to 3,650.*field blank/);
      await user.type(transcript, "30");
      const save = screen.getByRole("button", { name: "Save retention" });
      await user.click(save);
      const dialog = await screen.findByRole("alertdialog", { name: "Shorten retention limits?" });
      const comparison = within(dialog).getByRole("table", { name: "Limits that will shorten" });
      expect(
        within(comparison)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual(["Content", "Saved limit", "New limit"]);
      expect(
        within(comparison).getByRole("row", { name: "Transcripts Keep indefinitely 30 days" }),
      ).toBeVisible();
      expect(dialog).toHaveAccessibleDescription(
        /apply to existing content.*running and completed exports/,
      );
      expect(within(dialog).getByRole("button", { name: "Keep saved limits" })).toHaveFocus();
      expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(save).toHaveFocus());
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
      await user.keyboard("{Enter}");
      await user.click(await screen.findByRole("button", { name: "Apply retention limits" }));
      expect(await screen.findByText("Retention saved.", { exact: false })).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledWith(
        retentionUrl,
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            expected: retention,
            retention: { transcriptDays: 30, evidenceDays: 90, contextDays: 120 },
            confirmShortening: true,
          }),
        }),
      );
      expect(screen.getByRole("link", { name: "Download manifest" })).toHaveAttribute(
        "href",
        `${exportsUrl}/${exportId}`,
      );
      expect(screen.getByText("Expired")).toBeInTheDocument();
      await waitFor(() => expect(save).toHaveFocus());
      expect(
        await axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
      ).toHaveProperty("violations", []);
    },
  );

  it("saves unchanged, extended, and indefinite limits without a confirmation", async () => {
    const { fetch, user } = setup((url, init) => {
      if (url === retentionUrl) {
        return Response.json({
          retention: init?.body ? JSON.parse(String(init.body)).retention : retention,
        });
      }
      return Response.json({ exports: [] });
    });
    const evidence = await screen.findByRole("spinbutton", {
      name: "Validation evidence retention (days)",
    });
    const context = screen.getByRole("spinbutton", { name: "Historical context retention (days)" });
    const save = screen.getByRole("button", { name: "Save retention" });
    await user.click(save);
    await screen.findByText("Retention saved.", { exact: false });
    await user.clear(evidence);
    await user.type(evidence, "180");
    await user.clear(context);
    await user.click(save);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await screen.findByText("Retention saved.", { exact: false });
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => init?.body),
    ).toEqual([
      JSON.stringify({ expected: retention, retention, confirmShortening: false }),
      JSON.stringify({
        expected: retention,
        retention: { ...retention, evidenceDays: 180, contextDays: null },
        confirmShortening: false,
      }),
    ]);
  });

  it("shows context-only tightening without an immediate export warning and keeps errors in the dialog", async () => {
    const { fetch, user } = setup((url, init) => {
      if (url !== retentionUrl) return Response.json({ exports: [] });
      return init?.method === "PUT"
        ? Response.json({ error: "Database rejected the save." }, { status: 403 })
        : Response.json({ retention });
    });
    const context = await screen.findByRole("spinbutton", {
      name: "Historical context retention (days)",
    });
    await user.clear(context);
    await user.type(context, "60");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByRole("row", { name: "Historical context 120 days 60 days" }),
    ).toBeVisible();
    expect(dialog).not.toHaveTextContent("running and completed exports");
    await user.click(within(dialog).getByRole("button", { name: "Apply retention limits" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Only workspace owners and admins can save retention limits.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Keep saved limits" }));
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
    expect(context).toHaveValue(60);
  });

  it("keeps edited fields on reload and confirms shortening against newly saved limits", async () => {
    let saved = retention;
    let denyReload = false;
    let putCount = 0;
    const newer = { ...retention, evidenceDays: 180, contextDays: 240 };
    const { fetch, user } = setup((url, init) => {
      if (url !== retentionUrl) return Response.json({ exports: [] });
      if (init?.method === "PUT") {
        putCount += 1;
        if (putCount === 1) {
          saved = newer;
          denyReload = true;
          return Response.json({ code: "retention_changed" }, { status: 409 });
        }
        return Response.json({ retention: JSON.parse(String(init.body)).retention });
      }
      if (denyReload) {
        denyReload = false;
        return Response.json(null, { status: 503 });
      }
      return Response.json({ retention: saved });
    });
    const evidence = await screen.findByRole("spinbutton", {
      name: "Validation evidence retention (days)",
    });
    const context = screen.getByRole("spinbutton", { name: "Historical context retention (days)" });
    await user.clear(evidence);
    await user.type(evidence, "120");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    expect(await screen.findByText(/Retention limits changed/)).toBeVisible();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save retention" })).not.toBeInTheDocument();
    const reload = screen.getByRole("button", { name: "Reload saved limits" });
    expect(evidence).toHaveAccessibleDescription(/Previously loaded: 90 days/);
    expect(reload).toHaveFocus();
    await user.click(reload);
    expect(await screen.findByText(/Your edits are still here/)).toBeVisible();
    expect(evidence).toHaveValue(120);
    await user.click(reload);
    expect(await screen.findByText(/Saved limits reloaded/)).toBeVisible();
    expect(evidence).toHaveValue(120);
    expect(context).toHaveValue(240);
    expect(evidence).toHaveAccessibleDescription(/Saved: 180 days/);
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Shorten retention limits?" });
    expect(
      within(dialog).getByRole("row", { name: "Validation evidence 180 days 120 days" }),
    ).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Apply retention limits" }));
    expect(await screen.findByText(/Retention saved/)).toBeVisible();
    expect(
      fetch.mock.calls
        .filter(([, init]) => init?.method === "PUT")
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([
      {
        expected: retention,
        retention: { ...retention, evidenceDays: 120 },
        confirmShortening: false,
      },
      { expected: newer, retention: { ...newer, evidenceDays: 120 }, confirmShortening: true },
    ]);
  });

  it("treats a malformed save receipt as unconfirmed rather than inviting a blind retry", async () => {
    const { user } = setup((url, init) => {
      if (url !== retentionUrl) return Response.json({ exports: [] });
      return Response.json(init?.method === "PUT" ? {} : { retention });
    });
    await screen.findByRole("spinbutton", { name: "Transcript retention (days)" });
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t confirm the save.");
    expect(screen.getByRole("button", { name: "Reload saved limits" })).toBeVisible();
    expect(screen.queryByText(/Retention saved/)).not.toBeInTheDocument();
  });

  it("reuses the request id after an uncertain export response", async () => {
    let attempts = 0;
    const { fetch, user } = setup((url, init) => {
      if (url === retentionUrl) return Response.json({ retention });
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
      url === retentionUrl ? Response.json({ retention }) : Response.json({ exports: [] }),
    );
    const button = await screen.findByRole("button", { name: "Request export" });
    const text = screen.getByRole("heading", { name: "Exports", level: 3 }).parentElement!;
    expect(button.parentElement).toBe(text.parentElement);
    expect(text).toHaveClass("min-w-0", "flex-[1_1_18rem]");
    expect(button).toHaveClass("shrink-0");
    expect(screen.getByText(/Links expire within 7 days/)).toHaveClass("max-w-[60ch]");
  });
});
