// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { FactoryManagementMember } from "@/features/settings/workspace-factory-management";
import {
  FactoryDetailsPanel,
  FactoryMembersPanel,
  WorkspaceFactoryManagementPanel,
} from "@/features/settings/workspace-factory-management-panel";

const { refresh, replace } = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace }) }));

afterEach(() => {
  cleanup();
  refresh.mockReset();
  replace.mockReset();
  vi.unstubAllGlobals();
});

const factory: FactorySelectionOption = {
  id: "11111111-1111-4111-8111-111111111111",
  canManage: true,
  isDefault: false,
  name: "Payments",
  slug: "payments",
  status: "active",
};
const riley: FactoryManagementMember = {
  id: "22222222-2222-4222-8222-222222222222",
  factoryRole: "manager",
  label: "Riley Park",
  workspaceRole: "member",
};
const sam: FactoryManagementMember = {
  id: "33333333-3333-4333-8333-333333333333",
  factoryRole: null,
  label: "Sam Lee",
  workspaceRole: "member",
};

const alex: FactoryManagementMember = {
  id: "44444444-4444-4444-8444-444444444444",
  factoryRole: "manager",
  label: "Alex Reed",
  workspaceRole: "admin",
};

/** The Factory → Access page renders members and details as two sections of one page. */
function renderPanel(
  members: FactoryManagementMember[] = [riley, sam],
  shown: FactorySelectionOption = factory,
) {
  return render(<AccessPanels factory={shown} members={members} />);
}

function AccessPanels({
  factory: shown,
  members,
}: {
  factory: FactorySelectionOption;
  members: FactoryManagementMember[];
}) {
  return (
    <OverlayProvider>
      <FactoryMembersPanel factory={shown} members={members} workspaceId="ws" />
      <FactoryDetailsPanel factory={shown} workspaceId="ws" workspaceSlug="acme" />
    </OverlayProvider>
  );
}

function memberList() {
  return screen.getByText("Riley Park").closest("ul") as HTMLElement;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

it("keeps a saved factory name on screen without waiting for the page refresh", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ factory: { ...factory, is_default: false, name: "Billing" } }),
      ),
  );
  renderPanel();

  const name = screen.getByRole("textbox", { name: "Display name" });
  await user.clear(name);
  await user.type(name, "Billing");
  await user.click(screen.getByRole("button", { name: "Save name" }));

  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  // The server props still say "Payments": the refresh has not landed yet.
  expect(name).toHaveValue("Billing");
  expect(name).not.toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Save name" })).toBeEnabled();
  expect(screen.queryByText(/The factory name changed/)).not.toBeInTheDocument();
});

it("shows granted access before the server answers and rolls it back on failure", async () => {
  const user = userEvent.setup();
  const response = deferred<Response>();
  vi.stubGlobal("fetch", vi.fn().mockReturnValue(response.promise));
  renderPanel();

  const list = memberList();
  expect(within(list).queryByText("Sam Lee")).not.toBeInTheDocument();
  await user.click(screen.getByRole("combobox", { name: "Workspace member" }));
  await user.click(await screen.findByRole("option", { name: "Sam Lee" }));
  await user.click(screen.getByRole("button", { name: "Grant access" }));

  expect(within(list).getByText("Sam Lee")).toBeVisible();

  response.resolve(Response.json({ error: "Request failed." }, { status: 500 }));
  await waitFor(() => expect(within(list).queryByText("Sam Lee")).not.toBeInTheDocument());
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps granted access after the server confirms it", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        membership: {
          factory_id: factory.id,
          member_id: sam.id,
          revoked_at: null,
          role: "member",
        },
      }),
    ),
  );
  renderPanel();

  await user.click(screen.getByRole("combobox", { name: "Workspace member" }));
  await user.click(await screen.findByRole("option", { name: "Sam Lee" }));
  await user.click(screen.getByRole("button", { name: "Grant access" }));

  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(within(memberList()).getByText("Sam Lee")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Workspace member" })).toBeEnabled();
});

it("leaves the Access page for the archived factory's restore panel once archive is confirmed", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ factory: { ...factory, is_default: false, status: "archived" } }),
      ),
  );
  renderPanel();

  await user.click(screen.getByRole("button", { name: "Archive factory" }));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Archive factory" }));

  await waitFor(() =>
    expect(replace).toHaveBeenCalledWith(
      `/w/acme/settings?category=workspace&manageFactory=${factory.id}#factory-management`,
    ),
  );
  expect(refresh).not.toHaveBeenCalled();
});

it("does not revive a saved name when the server later returns to the old value", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ factory: { ...factory, is_default: false, name: "Billing" } }),
      ),
  );
  const view = renderPanel();
  const rerender = (name: string) =>
    view.rerender(<AccessPanels factory={{ ...factory, name }} members={[riley, sam]} />);

  const name = screen.getByRole("textbox", { name: "Display name" });
  await user.clear(name);
  await user.type(name, "Billing");
  await user.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());

  rerender("Billing");
  expect(name).toHaveValue("Billing");
  // Another manager renames it back.
  rerender("Payments");
  expect(name).toHaveValue("Payments");
});

it("keeps a second saved name when the first save's refresh lands mid-request", async () => {
  const user = userEvent.setup();
  const second = deferred<Response>();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ factory: { ...factory, is_default: false, name: "Billing" } }),
      )
      .mockReturnValueOnce(second.promise),
  );
  const view = renderPanel();
  const name = screen.getByRole("textbox", { name: "Display name" });
  await user.clear(name);
  await user.type(name, "Billing");
  await user.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());

  await user.clear(name);
  await user.type(name, "Invoices");
  await user.click(screen.getByRole("button", { name: "Save name" }));
  // The first save's refresh lands while the second request is in flight.
  view.rerender(<AccessPanels factory={{ ...factory, name: "Billing" }} members={[riley, sam]} />);
  second.resolve(Response.json({ factory: { ...factory, is_default: false, name: "Invoices" } }));

  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(name).toHaveValue("Invoices");
});

it("keeps the last factory manager: no removal and no demotion to member", async () => {
  const user = userEvent.setup();
  renderPanel();

  expect(
    screen.queryByRole("button", { name: "Remove factory access for Riley Park" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText("Assign another factory manager before removing or changing this role."),
  ).toBeVisible();

  await user.click(screen.getByRole("combobox", { name: "Workspace member" }));
  await user.click(await screen.findByRole("option", { name: "Riley Park" }));
  expect(screen.getByRole("button", { name: "Save role" })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "Factory role" })).toHaveTextContent("Manager");
});

it("lets a manager be removed once another manager exists", () => {
  renderPanel([riley, { ...sam, factoryRole: "manager" }]);

  expect(
    screen.getByRole("button", { name: "Remove factory access for Riley Park" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove factory access for Sam Lee" })).toBeVisible();
});

it("offers only workspace members for assignment, never owners or admins", async () => {
  const user = userEvent.setup();
  renderPanel([riley, sam, alex]);

  // Alex is a workspace admin with an explicit grant: listed, but neither removable nor assignable.
  expect(within(memberList()).getByText("Alex Reed")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Remove factory access for Alex Reed" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("combobox", { name: "Workspace member" }));
  expect(await screen.findByRole("option", { name: "Sam Lee" })).toBeVisible();
  expect(screen.queryByRole("option", { name: "Alex Reed" })).not.toBeInTheDocument();
});

it("never offers archive for the workspace default", () => {
  renderPanel([riley, sam], { ...factory, isDefault: true });

  expect(screen.getByRole("textbox", { name: "Display name" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Archive factory" })).not.toBeInTheDocument();
  expect(screen.getByText("The workspace default cannot be archived.")).toBeVisible();
});

describe("Settings → Workspace → Factories panel", () => {
  const archived = { ...factory, status: "archived" as const };

  function renderSettings(shown: FactorySelectionOption) {
    return render(
      <OverlayProvider>
        <WorkspaceFactoryManagementPanel
          factory={shown}
          members={[riley, sam]}
          workspaceId="ws"
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );
  }

  it("shows an archived factory's roster read-only and returns to its list row once restored", async () => {
    const user = userEvent.setup();
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ factory: { ...factory, is_default: false, status: "active" } }),
      );
    vi.stubGlobal("fetch", fetch);
    renderSettings(archived);

    expect(screen.getByRole("heading", { name: "Factory members" })).toBeVisible();
    expect(within(memberList()).getByText("Riley Park")).toBeVisible();
    expect(screen.getByText("Restore the factory to change access.")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Workspace member" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Display name" })).not.toBeInTheDocument();
    expect(screen.getByText("Reporting")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Restore factory" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Restore factory" }));

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        `/w/acme/settings?category=workspace#factory-row-${factory.id}`,
      ),
    );
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/ws/factories/${factory.id}`,
      expect.objectContaining({ body: JSON.stringify({ action: "restore" }), method: "PATCH" }),
    );
  });

  it("does not open a second editor for an active factory and points to its Access page", () => {
    renderSettings(factory);

    expect(screen.getByRole("link", { name: "Open factory access" })).toHaveAttribute(
      "href",
      `/w/acme/governance?factory=${factory.id}#factory-members`,
    );
    expect(screen.queryByRole("textbox", { name: "Display name" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Workspace member" })).not.toBeInTheDocument();
  });
});
