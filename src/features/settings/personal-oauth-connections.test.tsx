// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PersonalOAuthConnections } from "@/features/settings/personal-oauth-connections";
import type { PersonalOAuthGrant } from "@/features/settings/personal-oauth-data";
import { factoryCommandLabels } from "@/lib/factory-machine-tokens/contracts";

const mocks = vi.hoisted(() => ({ loadConnections: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/features/settings/personal-oauth-data", () => ({
  loadPersonalOAuthConnections: mocks.loadConnections,
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: () => ({
    currentMember: { id: "self", is_active: true, kind: "human" },
    workspace: { id: "workspace-1", name: "Northwind", slug: "seeded" },
  }),
}));

const readScope = Object.keys(factoryCommandLabels)[0] as keyof typeof factoryCommandLabels;
const recent: PersonalOAuthGrant = {
  id: "grant-recent",
  clientName: "Publishing client",
  connectedAt: "2026-05-03T10:00:00.000Z",
  expiresAt: "2026-12-01T10:00:00.000Z",
  status: "Active",
  scopes: [readScope],
  factories: [{ id: "factory-1", name: "Docs Factory", scopes: [readScope] }],
};
const older: PersonalOAuthGrant = {
  ...recent,
  id: "grant-older",
  connectedAt: "2026-05-01T10:00:00.000Z",
  factories: [{ id: "factory-2", name: "App Factory", scopes: [readScope] }],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.loadConnections.mockReset();
  mocks.refresh.mockReset();
});

describe("personal app connections", () => {
  it("repeats the chosen connection's factory, scope and time before revoking the exact grant", async () => {
    const user = userEvent.setup();
    mocks.loadConnections.mockResolvedValue({ grants: [recent, older] });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ revoked: true }));
    render(
      <OverlayProvider>
        {await PersonalOAuthConnections({ workspaceSlug: "seeded" })}
      </OverlayProvider>,
    );

    expect(screen.getByRole("link", { name: "Active connections" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const [recentTrigger, olderTrigger] = screen.getAllByRole("button", {
      name: /Disconnect app: Publishing client/,
    });
    expect(recentTrigger).toHaveAccessibleName(expect.stringContaining("May 3"));
    expect(olderTrigger).toHaveAccessibleName(expect.stringContaining("May 1"));
    expect(recentTrigger).toHaveAccessibleDescription(expect.stringContaining("Docs Factory"));
    expect(olderTrigger).toHaveAccessibleDescription(expect.stringContaining("App Factory"));
    await user.click(olderTrigger);
    const dialog = await screen.findByRole("alertdialog", {
      name: "Disconnect Publishing client?",
    });
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("App Factory"));
    expect(dialog).toHaveAccessibleDescription(
      expect.stringContaining("Other connections are unchanged."),
    );
    expect(within(dialog).getByText("App Factory")).toBeVisible();
    expect(dialog).toHaveTextContent(factoryCommandLabels[readScope]);
    expect(within(dialog).getByText(/May 1, 2026.*UTC/)).toHaveAttribute(
      "datetime",
      older.connectedAt,
    );
    expect(within(dialog).queryByText("Docs Factory")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Disconnect app" }));
    expect(fetch).toHaveBeenCalledWith(
      "/api/workspaces/workspace-1/oauth-clients",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "revoke-grant", grantId: older.id }),
      }),
    );
    expect(mocks.refresh).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "App connections" })).toHaveFocus(),
    );
  });

  it("keeps the connection when dismissed or when its removal acknowledgement is missing", async () => {
    const user = userEvent.setup();
    mocks.loadConnections.mockResolvedValue({ grants: [recent] });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({ error: "fixture unconfirmed app response" }, { status: 200 }),
      );
    render(
      <OverlayProvider>
        {await PersonalOAuthConnections({ workspaceSlug: "seeded" })}
      </OverlayProvider>,
    );

    const trigger = screen.getByRole("button", { name: /Disconnect app: Publishing client/ });
    await user.click(trigger);
    const safeAction = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Keep connection",
    });
    expect(safeAction).toHaveFocus();
    await user.click(safeAction);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(fetch).not.toHaveBeenCalled();

    await user.click(trigger);
    const dialog = screen.getByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Disconnect app" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("couldn’t confirm");
    expect(dialog).not.toHaveTextContent("fixture unconfirmed app response");
    expect(mocks.refresh).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "App connections" })).toHaveFocus(),
    );
    expect(trigger).toBeVisible();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("shows history without disconnect actions and keeps a nameless record recognizable", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    mocks.loadConnections.mockResolvedValue({
      grants: [
        { ...older, clientName: "App name unavailable", factories: [], status: "Expired" },
        { ...recent, status: "Disconnected" },
      ],
    });
    render(await PersonalOAuthConnections({ history: true, workspaceSlug: "seeded" }));

    expect(screen.getByRole("link", { name: "Connection history" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("heading", { name: "App name unavailable" })).toBeVisible();
    expect(screen.getByText("Expired", { exact: true })).toBeVisible();
    expect(
      screen.getByText(/Factory details unavailable · Approved permissions:/),
    ).toHaveTextContent(factoryCommandLabels[readScope]);
    expect(screen.queryByRole("button", { name: /Disconnect app/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Original expiry/)).toBeVisible();
    const nameless = within(
      screen.getByRole("heading", { name: "App name unavailable" }).closest("li")!,
    );
    await user.click(nameless.getByText("Support details"));
    await user.click(nameless.getByRole("button", { name: "Copy connection ID" }));
    expect(copy).toHaveBeenCalledWith(older.id);
    expect(nameless.getByRole("status")).toHaveTextContent("Connection ID copied.");
  });
});
