// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { FactoryManagementMember } from "@/features/settings/workspace-factory-management";
import { WorkspaceFactoryManagementPanel } from "@/features/settings/workspace-factory-management-panel";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace: vi.fn() }) }));

afterEach(() => {
  cleanup();
  refresh.mockReset();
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

function renderPanel(members: FactoryManagementMember[] = [riley, sam]) {
  return render(
    <OverlayProvider>
      <WorkspaceFactoryManagementPanel factory={factory} members={members} workspaceId="ws" />
    </OverlayProvider>,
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

it("shows an archived factory as soon as the server confirms it", async () => {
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

  expect(await screen.findByRole("button", { name: "Restore factory" })).toBeVisible();
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.queryByRole("textbox", { name: "Display name" })).not.toBeInTheDocument();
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
    view.rerender(
      <OverlayProvider>
        <WorkspaceFactoryManagementPanel
          factory={{ ...factory, name }}
          members={[riley, sam]}
          workspaceId="ws"
        />
      </OverlayProvider>,
    );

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
  view.rerender(
    <OverlayProvider>
      <WorkspaceFactoryManagementPanel
        factory={{ ...factory, name: "Billing" }}
        members={[riley, sam]}
        workspaceId="ws"
      />
    </OverlayProvider>,
  );
  second.resolve(Response.json({ factory: { ...factory, is_default: false, name: "Invoices" } }));

  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(name).toHaveValue("Invoices");
});
