// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { FactoryConnectorsView } from "./connectors-page-view";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/demo/connectors",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams("factory=00000000-0000-4000-8000-000000000011"),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspaceId = id(1);
const factoryId = id(11);
const routingUrl = `/api/workspaces/${workspaceId}/factories/${factoryId}/linear-stage-routing`;

function routingView(canManage: boolean) {
  return {
    canManage,
    revisionId: id(5),
    routing: {
      landStageId: null,
      landStageSlug: null,
      reworkStageId: id(22),
      reworkStageSlug: "build",
    },
    stages: [
      { id: id(21), name: "Plan", slug: "plan" },
      { id: id(22), name: "Build", slug: "build" },
    ],
  };
}

function stubApi(canManage = true) {
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) !== routingUrl) return new Response(null, { status: 404 });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as {
        landStageSlug: string | null;
        reworkStageSlug: string;
      };
      return Response.json({
        routing: {
          landStageId: null,
          landStageSlug: body.landStageSlug,
          reworkStageId: null,
          reworkStageSlug: body.reworkStageSlug,
        },
      });
    }
    return Response.json(routingView(canManage));
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function renderPage() {
  return render(
    <OverlayProvider>
      <FactoryConnectorsView
        // A non-manager: the page shows no connector resources, only stage routing.
        factory={{ canManage: false, id: factoryId, name: "Mobile" }}
        factorySelection={{
          factories: [
            { id: factoryId, name: "Mobile", isDefault: false, status: "active" },
            { id: id(12), name: "Web", isDefault: false, status: "active" },
          ],
          selectedValue: factoryId,
        }}
        workspaceId={workspaceId}
        workspaceSlug="demo"
      />
    </OverlayProvider>,
  );
}

/** A Navigation API stand-in: Back leaves the page, the edited entry is `connectors`. */
function stubHistory() {
  const urls = {
    back: "https://wallie.test/w/demo/sessions",
    connectors: `https://wallie.test/w/demo/connectors?factory=${factoryId}`,
  };
  type Key = keyof typeof urls;
  function move(key: Key) {
    history.currentEntry = { key, url: urls[key] };
    window.dispatchEvent(new PopStateEvent("popstate", { state: key }));
  }
  const history = Object.assign(new EventTarget(), {
    currentEntry: { key: "connectors" as Key, url: urls.connectors },
    requestTraversal(key: Key) {
      const event = Object.assign(new Event("navigate", { cancelable: true }), {
        destination: { key, url: urls[key], sameDocument: true },
        navigationType: "traverse",
      });
      if (history.dispatchEvent(event)) move(key);
      return event;
    },
    traverseTo: vi.fn((key: Key) => {
      const committed = Promise.resolve().then(() => move(key));
      return { committed, finished: committed };
    }),
  });
  vi.stubGlobal("navigation", history);
  return history;
}

async function editReworkStage() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("combobox", { name: "Rework stage" }));
  await user.click(await screen.findByRole("option", { name: "Plan" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save stage routing" })).toBeEnabled(),
  );
  return user;
}

function unloadIsBlocked() {
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
}

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Factory → Connectors stage routing and leave guard", () => {
  it("shows the scoped factory's Linear stage routing under its anchor", async () => {
    const fetch = stubApi();
    renderPage();

    expect(screen.getByRole("heading", { level: 1, name: "Connectors" })).toBeVisible();
    const section = screen.getByRole("region", { name: "Linear stage routing" });
    expect(section).toHaveAttribute("id", "linear-stage-routing");
    expect(section).toHaveTextContent("Changes apply immediately.");
    expect(await within(section).findByRole("combobox", { name: "Rework stage" })).toBeVisible();
    expect(within(section).getByRole("button", { name: "Save stage routing" })).toBeDisabled();
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([routingUrl]);
  });

  it("is read-only for members who cannot manage the factory, as in Settings", async () => {
    stubApi(false);
    renderPage();
    expect(
      await screen.findByText("A factory manager can change this factory’s stage routing."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save stage routing" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Rework stage" })).toBeDisabled();
  });

  it("guards reload, links, sidebar and factory switch while routing edits are unsaved", async () => {
    stubApi();
    renderPage();
    expect(await screen.findByRole("combobox", { name: "Rework stage" })).toBeVisible();
    expect(unloadIsBlocked()).toBe(false);

    const user = await editReworkStage();
    expect(unloadIsBlocked()).toBe(true);

    fireEvent.click(screen.getByRole("link", { name: "Link your Slack account" }));
    let dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    expect(dialog).toHaveTextContent("discard your unsaved stage routing edits");
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(router.push).not.toHaveBeenCalled();

    const sidebarNavigation = vi.fn();
    act(() => runWorkspaceGuardedNavigation(sidebarNavigation));
    dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(sidebarNavigation).not.toHaveBeenCalled();

    await user.click(screen.getByRole("combobox", { name: "Factory" }));
    await user.click(await screen.findByRole("option", { name: "Web" }));
    dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(router.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: "Link your Slack account" }));
    dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    expect(router.push).toHaveBeenCalledWith("/w/demo/settings?category=personal#slack-account");
  });

  it("stops guarding once the routing is saved", async () => {
    const fetch = stubApi();
    renderPage();
    const user = await editReworkStage();
    expect(unloadIsBlocked()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save stage routing" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(routingUrl, expect.objectContaining({ method: "PUT" })),
    );
    await waitFor(() => expect(unloadIsBlocked()).toBe(false));
    const sidebarNavigation = vi.fn();
    runWorkspaceGuardedNavigation(sidebarNavigation);
    expect(sidebarNavigation).toHaveBeenCalledOnce();
  });

  it("holds browser Back on unsaved routing edits and replays it only after discard", async () => {
    const history = stubHistory();
    stubApi();
    renderPage();
    const user = await editReworkStage();

    let traversal!: Event;
    await act(async () => {
      traversal = history.requestTraversal("back");
    });
    expect(traversal.defaultPrevented).toBe(true);
    expect(history.currentEntry.key).toBe("connectors");
    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(history.currentEntry.key).toBe("back"));
    expect(history.traverseTo).toHaveBeenCalledExactlyOnceWith("back");
  });

  it("warns that Back is unguarded where the browser has no Navigation API", async () => {
    stubApi();
    renderPage();
    await editReworkStage();
    expect(
      screen.getByText(
        "Save your edits before using Back or Forward. This browser may not warn you.",
      ),
    ).toBeInTheDocument();
  });
});
