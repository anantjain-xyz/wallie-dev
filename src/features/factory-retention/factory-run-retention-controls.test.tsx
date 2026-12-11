// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { FactoryRunRetentionControls } from "@/features/factory-retention/factory-run-retention-controls";
import type { RunRetention } from "@/lib/run-exports/contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const factoryId = "00000000-0000-4000-8000-000000000003";
const otherFactoryId = "00000000-0000-4000-8000-000000000004";

const retention = { transcriptDays: null, evidenceDays: 90, contextDays: 120 };
const retentionUrl = `/api/workspaces/${workspaceId}/factories/${factoryId}/run-retention`;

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
        <FactoryRunRetentionControls
          factoryId={factoryId}
          factoryName="Product development"
          workspaceId={workspaceId}
        />
      </main>
    </PortalRootProvider>,
  );
  return { container, fetch, user };
}

describe("factory run retention", () => {
  it(
    "waits for confirmation before applying the first finite limit",
    { timeout: 15_000 },
    async () => {
      const { container, fetch, user } = setup((url, init) => {
        if (url === retentionUrl) {
          return Response.json({
            retention: init?.method === "PUT" ? { ...retention, transcriptDays: 30 } : retention,
          });
        }
        return Response.json({ error: "Unexpected request" }, { status: 500 });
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
      const dialog = await screen.findByRole("alertdialog", {
        name: "Shorten retention limits for Product development?",
      });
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
        /existing content in Product development.*workspace’s running and completed exports/,
      );
      expect(within(dialog).getByRole("button", { name: "Keep saved limits" })).toHaveFocus();
      expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(save).toHaveFocus());
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
      await user.keyboard("{Enter}");
      await user.click(await screen.findByRole("button", { name: "Apply retention limits" }));
      expect(
        await screen.findByText("Retention saved for Product development.", { exact: false }),
      ).toBeInTheDocument();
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
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    });
    const evidence = await screen.findByRole("spinbutton", {
      name: "Validation evidence retention (days)",
    });
    const context = screen.getByRole("spinbutton", { name: "Historical context retention (days)" });
    const save = screen.getByRole("button", { name: "Save retention" });
    await user.click(save);
    await screen.findByText("Retention saved for Product development.", { exact: false });
    await user.clear(evidence);
    await user.type(evidence, "180");
    await user.clear(context);
    await user.click(save);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await screen.findByText("Retention saved for Product development.", { exact: false });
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
      if (url !== retentionUrl)
        return Response.json({ error: "Unexpected request" }, { status: 500 });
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
      if (url !== retentionUrl)
        return Response.json({ error: "Unexpected request" }, { status: 500 });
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
    const dialog = await screen.findByRole("alertdialog", {
      name: "Shorten retention limits for Product development?",
    });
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
      if (url !== retentionUrl)
        return Response.json({ error: "Unexpected request" }, { status: 500 });
      return Response.json(init?.method === "PUT" ? {} : { retention });
    });
    await screen.findByRole("spinbutton", { name: "Transcript retention (days)" });
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t confirm the save.");
    expect(screen.getByRole("button", { name: "Reload saved limits" })).toBeVisible();
    expect(screen.queryByText(/Retention saved/)).not.toBeInTheDocument();
  });

  it("loads and saves only the selected factory's limits and names it in the copy", async () => {
    const factoryUrl = (id: string) =>
      `/api/workspaces/${workspaceId}/factories/${id}/run-retention`;
    const saved: Record<string, RunRetention> = {
      [factoryId]: retention,
      [otherFactoryId]: { transcriptDays: 7, evidenceDays: 7, contextDays: 7 },
    };
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const id = Object.keys(saved).find((key) => url === factoryUrl(key));
      if (!id) return Response.json({ error: "Unexpected request" }, { status: 500 });
      if (init?.method === "PUT") saved[id] = JSON.parse(String(init.body)).retention;
      return Response.json({ retention: saved[id] });
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const view = render(
      <PortalRootProvider>
        <FactoryRunRetentionControls
          factoryId={otherFactoryId}
          factoryName="Customer feedback"
          key={otherFactoryId}
          workspaceId={workspaceId}
        />
      </PortalRootProvider>,
    );
    const form = await screen.findByRole("form", { name: "Run retention for Customer feedback" });
    expect(screen.getByText("Customer feedback")).toBeVisible();
    expect(
      within(form).getByRole("spinbutton", { name: "Transcript retention (days)" }),
    ).toHaveValue(7);
    const evidence = within(form).getByRole("spinbutton", {
      name: "Validation evidence retention (days)",
    });
    await user.clear(evidence);
    await user.type(evidence, "14");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    expect(await screen.findByText(/Retention saved for Customer feedback\./)).toBeVisible();

    view.rerender(
      <PortalRootProvider>
        <FactoryRunRetentionControls
          factoryId={factoryId}
          factoryName="Product development"
          key={factoryId}
          workspaceId={workspaceId}
        />
      </PortalRootProvider>,
    );
    const product = await screen.findByRole("form", {
      name: "Run retention for Product development",
    });
    expect(
      within(product).getByRole("spinbutton", { name: "Validation evidence retention (days)" }),
    ).toHaveValue(90);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toEqual([
      [factoryUrl(otherFactoryId), expect.objectContaining({ method: "PUT" })],
    ]);
    expect(saved[factoryId]).toEqual(retention);
    expect(saved[otherFactoryId]).toEqual({ transcriptDays: 7, evidenceDays: 14, contextDays: 7 });
  });

  it("explains an unavailable factory without leaving the confirmation", async () => {
    const { user } = setup((_url, init) =>
      init?.method === "PUT"
        ? Response.json({ error: "Factory not found." }, { status: 404 })
        : Response.json({ retention }),
    );
    const transcript = await screen.findByRole("spinbutton", {
      name: "Transcript retention (days)",
    });
    await user.type(transcript, "30");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Apply retention limits" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Product development isn’t available. Choose an active factory and try again.",
    );
  });
});
