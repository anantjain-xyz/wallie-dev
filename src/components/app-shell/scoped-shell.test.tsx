// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellHeader } from "@/components/app-shell/shell-header";
import {
  matchWorkspaceLocation,
  readFactoryRequest,
  resolveWorkspaceScope,
  workspaceScopeLocationKey,
  workspaceScopePreferenceKey,
} from "@/components/app-shell/workspace-location";
import {
  WorkspaceScopeHandoff,
  type WorkspaceScopeSnapshot,
} from "@/components/app-shell/workspace-scope-context";
import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { WorkspaceScopeRequired } from "@/components/app-shell/workspace-scope-required";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  AgentDirectoryDraftScope,
  AgentDirectoryFactorySelector,
  useDirectoryDraftStatus,
} from "@/features/factory-agents/agent-directory-draft";
import {
  AutomationDraftNavigation,
  AutomationFactoryPicker,
} from "@/features/factory-automations/automation-draft-navigation";
import { FactoryDefinitionSwitch } from "@/features/factory-definition/factory-definition-switch";
import { ScorerDraftGuard } from "@/features/factory-scorers/scorer-draft-guard";
import { ScorerFactorySelector } from "@/features/factory-scorers/scorer-factory-selector";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import { FactorySelector } from "@/features/factories/factory-selector";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { ReactNode } from "react";

const router = vi.hoisted(() => ({
  path: "",
  query: new URLSearchParams(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => router.path,
  useSearchParams: () => router.query,
  useRouter: () => ({ push: router.push }),
}));

const account = "person-a";
const workspace = { id: "workspace-a", slug: "tandem", name: "Tandem tools" };
const manageFactoriesHref = "/w/tandem/workspace/factories#factories";
const platform = {
  id: "platform",
  name: "Platform",
  isDefault: true,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;
const mobile = {
  id: "mobile",
  name: "Mobile app",
  isDefault: false,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;
const factories = [platform, mobile];

function receipt(
  options: FactorySelectionOption[] = factories,
  factoryId?: string,
): WorkspaceScopeSnapshot {
  const location = matchWorkspaceLocation(router.path, workspace.slug);
  const requested = readFactoryRequest(router.query);
  return {
    factories: options.filter(({ status }) => status === "active"),
    locationKey: workspaceScopeLocationKey(router.path, location?.detail ? undefined : requested),
    picker: location?.detail ? "locked" : "header",
    resetParams: ["revision"],
    scope: resolveWorkspaceScope(location, options, requested, factoryId),
    viewerId: account,
    workspaceId: workspace.id,
  };
}

function shell({
  children,
  snapshot,
  options = factories,
  viewerId = account,
}: {
  children?: ReactNode;
  snapshot?: WorkspaceScopeSnapshot;
  options?: FactorySelectionOption[];
  viewerId?: string;
} = {}) {
  return (
    <OverlayProvider>
      <ShellHeader
        factories={options}
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail={null}
        viewerId={viewerId}
        workspace={workspace}
        workspaceAvatarUrl={null}
      >
        {snapshot ? <WorkspaceScopeHandoff snapshot={snapshot} /> : null}
        {children ?? <FactorySelector factories={options} selectedValue={mobile.id} />}
      </ShellHeader>
    </OverlayProvider>
  );
}

// Section headers inside the page also report as banners in jsdom; find the shell's own header.
const header = () => within(document.querySelector<HTMLElement>("[data-shell-header]")!);
const navigation = () => within(screen.getByRole("navigation", { name: "Workspace navigation" }));

function AgentDraft() {
  useDirectoryDraftStatus(true);
  return <AgentDirectoryFactorySelector factories={factories} selectedValue={mobile.id} />;
}

describe("scoped application shell", () => {
  beforeEach(() => {
    router.path = "/w/tandem/sessions";
    router.query = new URLSearchParams("factory=mobile");
    // The header warms the New session dialog when idle. A slow first load would otherwise finish
    // in a later test and add a request there. shell-header.launch.invariants.test.tsx covers it.
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        addEventListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    router.push.mockClear();
  });

  it("promotes one mounted, authorized selector and keeps the previous leaf control before promotion", async () => {
    const view = render(shell());
    expect(header().queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(navigation().getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      "/w/tandem/inbox?factory=mobile",
    );
    expect(screen.getByRole("main")).toContainElement(
      screen.getByRole("combobox", { name: "Factory" }),
    );
    view.rerender(shell({ snapshot: receipt() }));
    expect(await header().findByRole("combobox", { name: "Factory" })).toHaveTextContent(
      "Mobile app",
    );
    expect(
      within(screen.getByRole("main")).queryByRole("combobox", { name: "Factory" }),
    ).toBeNull();
    expect(navigation().getAllByRole("link")).toHaveLength(7);
    expect(navigation().getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      "/w/tandem/inbox?factory=mobile",
    );
    expect(header().getByRole("button", { name: "New session" })).toBeInTheDocument();
  });

  it("updates the addressed scope without replacing history or retaining factory-bound filters", async () => {
    router.query = new URLSearchParams("factory=mobile&q=offline&cursor=old&revision=2");
    render(shell({ snapshot: receipt() }));
    fireEvent.click(await header().findByRole("combobox", { name: "Factory" }));
    const listbox = within(screen.getByRole("listbox", { name: "Factory" }));
    expect(listbox.getByText("Factory scope")).toBeInTheDocument();
    expect(listbox.getByText("Factories")).toBeInTheDocument();
    const all = listbox.getByRole("option", { name: "All factories", selected: false });
    expect(all).toHaveAccessibleDescription("Combined view · 2 factories");
    expect(all.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
    expect(all.nextElementSibling).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(listbox.getByRole("option", { name: "Platform" }));
    expect(router.push).toHaveBeenCalledWith("/w/tandem/sessions?factory=platform&q=offline", {
      scroll: false,
    });
  });

  it("ignores receipts from a previous URL or another signed-in account", async () => {
    const previous = { ...receipt(), manageFactoriesHref };
    const view = render(shell({ snapshot: previous }));
    await header().findByRole("button", { name: "Factory" });
    router.query = new URLSearchParams("factory=platform");
    view.rerender(shell({ snapshot: previous }));
    expect(header().queryByRole("button", { name: "Factory" })).toBeNull();
    expect(header().getByRole("button", { name: "New session" })).toBeDisabled();
    view.rerender(shell({ snapshot: { ...receipt(), manageFactoriesHref }, viewerId: "person-b" }));
    expect(header().queryByRole("button", { name: "Factory" })).toBeNull();
    expect(header().getByRole("button", { name: "New session" })).toBeDisabled();
    view.rerender(shell({ snapshot: { ...receipt(), manageFactoriesHref, workspaceId: "other" } }));
    expect(header().queryByRole("button", { name: "Factory" })).toBeNull();
  });

  it("opens a sole factory for a workspace operator and separates the directory link from choices", async () => {
    render(shell({ options: [mobile], snapshot: { ...receipt([mobile]), manageFactoriesHref } }));
    const trigger = await header().findByRole("button", { name: "Factory" });
    expect(trigger).toHaveAccessibleDescription("Mobile app");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.queryByText("Manage factories")).toBeNull();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = within(await screen.findByRole("menu", { name: "Factory" }));
    const current = menu.getByRole("menuitemradio", { checked: true, name: "Mobile app" });
    const action = menu.getByRole("menuitem", { name: "Manage factories" });
    expect(action.tagName).toBe("A");
    expect(action).toHaveAttribute("href", manageFactoriesHref);
    expect(action.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2);
    expect(action.previousElementSibling).toBe(menu.getAllByRole("separator")[1]);
    expect(current).toHaveFocus();
    fireEvent.click(current);
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each(["all", "mobile"])(
    "distinguishes All without changing its scope semantics (%s)",
    async (scope) => {
      router.query = new URLSearchParams(`factory=${scope}&q=offline&cursor=old`);
      render(shell({ snapshot: { ...receipt(), manageFactoriesHref } }));
      fireEvent.keyDown(await header().findByRole("button", { name: "Factory" }), { key: "Enter" });
      const menu = within(await screen.findByRole("menu", { name: "Factory" }));
      const choices = menu.getAllByRole("menuitemradio");
      const all = menu.getByRole("menuitemradio", {
        name: "All factories",
        checked: scope === "all",
      });
      const [aggregateDivider, managementDivider] = menu.getAllByRole("separator");
      const factoriesHeading = menu.getByText("Factories");
      expect(menu.getByText("Factory scope")).toBeInTheDocument();
      expect(choices[0]).toBe(all);
      expect(all).toHaveAccessibleDescription("Combined view · 2 factories");
      expect(all.nextElementSibling).toBe(aggregateDivider);
      expect(aggregateDivider.nextElementSibling).toBe(factoriesHeading);
      expect(factoriesHeading.nextElementSibling).toBe(choices[1]);
      expect(managementDivider.nextElementSibling).toBe(
        menu.getByRole("menuitem", { name: "Manage factories" }),
      );
      expect(all.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(scope === "all" ? 2 : 1);
      expect(choices[1].querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
      expect(choices[2].querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(
        scope === "mobile" ? 2 : 1,
      );
      expect(menu.getByRole("menuitemradio", { checked: true })).toHaveFocus();
      fireEvent.click(all);
      if (scope === "all") {
        expect(router.push).not.toHaveBeenCalled();
      } else {
        expect(router.push).toHaveBeenCalledExactlyOnceWith(
          "/w/tandem/sessions?factory=all&q=offline",
          { scroll: false },
        );
      }
    },
  );

  it("lets the page's unsaved edits hold a factory switch from the header picker", async () => {
    const held = vi.fn<(navigate: () => void) => void>();
    const unregister = registerWorkspaceNavigationGuard(held);
    try {
      router.path = "/w/tandem/memory";
      router.query = new URLSearchParams("factory=mobile&memory=note");
      render(shell({ snapshot: receipt() }));
      fireEvent.click(await header().findByRole("combobox", { name: "Factory" }));
      fireEvent.click(screen.getByRole("option", { name: "Platform" }));
      expect(held).toHaveBeenCalledOnce();
      expect(router.push).not.toHaveBeenCalled();
      act(() => held.mock.calls[0]![0]());
      expect(router.push).toHaveBeenCalledOnce();
    } finally {
      unregister();
    }
  });

  it.each(["leaf", "locked"] as const)("does not add management to a %s scope", (picker) => {
    render(shell({ snapshot: { ...receipt(), manageFactoriesHref, picker } }));
    expect(header().getByText("Mobile app")).toBeInTheDocument();
    expect(header().queryByRole("button", { name: "Factory" })).toBeNull();
    expect(screen.queryByText("Manage factories")).toBeNull();
  });

  it("does not open an empty scope just for management", () => {
    render(shell({ options: [], snapshot: { ...receipt([]), manageFactoriesHref } }));
    expect(header().getByText("Factory unavailable")).toBeInTheDocument();
    expect(header().queryByRole("button", { name: "Factory" })).toBeNull();
  });

  it("shows the actual review factory without retargeting the action, even with an All inbox return", async () => {
    router.path = "/w/tandem/sessions/112";
    router.query = new URLSearchParams({
      factory: platform.id,
      returnTo: "/w/tandem/inbox?factory=all&kind=review&cursor=older",
    });
    render(shell({ snapshot: receipt(factories, mobile.id) }));
    expect(await header().findByText("Mobile app")).toBeInTheDocument();
    expect(header().queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(header().getByRole("button", { name: "New session" })).toBeEnabled();
    expect(navigation().getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(navigation().getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      "/w/tandem/inbox?factory=all&kind=review&cursor=older",
    );
  });

  it("provides no redundant selector when only one factory is accessible", () => {
    router.query = new URLSearchParams();
    render(shell({ options: [mobile], snapshot: receipt([mobile]) }));
    expect(screen.queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(header().getByText("Mobile app", { exact: true })).toBeVisible();
    expect(navigation().getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/w/tandem/settings",
    );
  });

  it("puts the only eligible picker at an unavailable Analytics view and preserves its query contract", async () => {
    router.path = "/w/tandem/analytics";
    router.query = new URLSearchParams("factory=unavailable&range=30d&revision=2");
    const snapshot = { ...receipt(), manageFactoriesHref };
    render(
      shell({
        children: (
          <WorkspaceScopeRequired
            route="analytics"
            snapshot={snapshot}
            title="Analytics"
            workspaceSlug="tandem"
          />
        ),
      }),
    );
    const main = within(screen.getByRole("main"));
    const picker = main.getByRole("combobox", { name: "Factory" });
    expect(picker).toHaveAccessibleDescription("Choose a factory");
    expect(screen.queryByRole("button", { name: "Factory" })).toBeNull();
    expect(screen.getAllByRole("combobox", { name: "Factory" })).toEqual([picker]);
    expect(main.getByRole("link", { name: "Manage factories" })).toHaveAttribute(
      "href",
      manageFactoriesHref,
    );
    fireEvent.click(picker);
    expect(screen.queryByRole("option", { name: "All factories" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Platform" }));
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/w/tandem/analytics?factory=platform&range=30d",
      { scroll: false },
    );
  });

  it("shows a noninteractive no-access label when the active catalog is empty", async () => {
    const load = vi.fn(async () => Response.json({ factories: [] }));
    vi.stubGlobal("fetch", load);
    router.query = new URLSearchParams("factory=all&create=1");
    const archived: FactorySelectionOption[] = [{ ...mobile, status: "archived" }];
    render(shell({ options: archived, snapshot: receipt(archived) }));
    expect(header().getByText("No factory access", { exact: true })).toBeVisible();
    expect(header().queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
    fireEvent.click(header().getByRole("button", { name: "New session" }));
    expect(await screen.findByText(/can’t start a session in any active factory/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
    expect(load).toHaveBeenCalledExactlyOnceWith(
      "/api/workspaces/workspace-a/session-factories",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("offers a factory-only picker with no All option", async () => {
    router.path = "/w/tandem/analytics";
    router.query = new URLSearchParams("factory=all");
    render(shell({ snapshot: receipt() }));
    const chooser = await header().findByRole("combobox", { name: "Factory" });
    expect(chooser).toHaveAccessibleName("Factory");
    expect(chooser).toHaveAccessibleDescription("Choose a factory");
    fireEvent.click(chooser);
    expect(screen.getByRole("option", { name: "Mobile app" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "All factories" })).toBeNull();
  });

  it("mounts Automations only in the guarded header after its receipt, and stays quiet with one choice", async () => {
    router.path = "/w/tandem/automations";
    function setup(
      options: FactorySelectionOption[] = factories,
      snapshot?: WorkspaceScopeSnapshot,
    ) {
      return shell({
        snapshot,
        options,
        children: (
          <AutomationDraftNavigation>
            <AutomationFactoryPicker
              factories={options.filter(({ canManage }) => canManage)}
              factoryId={mobile.id}
            />
          </AutomationDraftNavigation>
        ),
      });
    }
    const view = render(setup());
    expect(screen.queryByRole("combobox", { name: "Factory" })).toBeNull();

    view.rerender(setup(factories, { ...receipt(), picker: "guarded" }));
    const trigger = await header().findByRole("combobox", { name: "Factory" });
    expect(screen.getAllByRole("combobox", { name: "Factory" })).toEqual([trigger]);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("option", { name: "Platform" }));
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/w/tandem/automations?factory=platform", {
      scroll: false,
    });

    const oneEligible = [{ ...platform, canManage: false }, mobile];
    view.rerender(setup(oneEligible, { ...receipt(oneEligible), picker: "guarded" }));
    expect(screen.queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(header().getByText("Mobile app", { exact: true })).toBeVisible();
  });

  it.each([
    {
      page: "agents",
      search: "q=keep-until-discard&new=1",
      cancel: "Keep editing",
      discard: "Discard and switch",
      guard: (
        <AgentDirectoryDraftScope>
          <AgentDraft />
        </AgentDirectoryDraftScope>
      ),
    },
    {
      page: "scorers",
      search: "q=keep-until-discard&preset=blank&revision=old",
      cancel: "Keep editing",
      discard: "Discard changes",
      guard: (
        <ScorerDraftGuard factoryId={mobile.id}>
          <ScorerFactorySelector factories={factories} selectedValue={mobile.id} />
          <ScorerForm
            draft={{ kind: "create" }}
            factoryId={mobile.id}
            factoryLabel={mobile.name}
            workspaceId={workspace.id}
            workspaceSlug={workspace.slug}
          />
        </ScorerDraftGuard>
      ),
    },
    {
      page: "definition",
      search: "revision=old",
      cancel: "Keep editing",
      discard: "Discard and switch",
      guard: (
        <FactoryDefinitionSwitch
          dirty
          disabled={false}
          onDiscard={() => undefined}
          selection={{ factories, resetParams: ["revision"], selectedValue: mobile.id }}
        />
      ),
    },
  ])("reuses the $page guard and restores focus to the header picker", async (scenario) => {
    router.path = `/w/tandem/${scenario.page}`;
    router.query = new URLSearchParams(`factory=mobile&${scenario.search}`);
    render(shell({ children: scenario.guard, snapshot: { ...receipt(), picker: "guarded" } }));
    if (scenario.page === "scorers") {
      fireEvent.change(screen.getByLabelText("Rubric"), { target: { value: "Keep this edit" } });
    }
    const trigger = await header().findByRole("combobox", { name: "Factory" });
    expect(
      within(screen.getByRole("main")).queryByRole("combobox", { name: "Factory" }),
    ).toBeNull();
    function choose() {
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("option", { name: /^Platform/ }));
    }
    choose();
    const cancel = await screen.findByRole("button", { name: scenario.cancel });
    expect(router.push).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(router.push).not.toHaveBeenCalled();
    choose();
    fireEvent.click(await screen.findByRole("button", { name: scenario.discard }));
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      `/w/tandem/${scenario.page}?factory=platform`,
      { scroll: false },
    );
  });

  it("keeps the addressed factory in every link while its page is still loading", async () => {
    router.path = "/w/tandem/agents";
    const view = render(shell({ snapshot: receipt() }));
    await header().findByRole("combobox", { name: "Factory" });
    const factoryViews = () => within(screen.getByRole("navigation", { name: "Factory views" }));
    const hrefs = () =>
      [...navigation().getAllByRole("link"), ...factoryViews().getAllByRole("link")].map((link) =>
        link.getAttribute("href"),
      );
    const settled = hrefs();
    expect(settled).toContain("/w/tandem/workflows?factory=mobile");

    // The next page's URL is in place, but only the previous page has reported its scope.
    const previous = receipt();
    router.path = "/w/tandem/context";
    view.rerender(shell({ snapshot: previous }));
    expect(header().queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(factoryViews().getByRole("link", { name: "Workflows" })).toHaveAttribute(
      "href",
      "/w/tandem/workflows?factory=mobile",
    );
    const pending = hrefs();
    view.rerender(shell({ snapshot: receipt() }));
    await header().findByRole("combobox", { name: "Factory" });
    expect(pending).toEqual(hrefs());
  });

  it("keeps Settings global and only forwards an account- and workspace-keyed preference", () => {
    router.path = "/w/tandem/settings";
    router.query = new URLSearchParams("section=team");
    window.localStorage.setItem(workspaceScopePreferenceKey(account, workspace.id), mobile.id);
    window.localStorage.setItem(workspaceScopePreferenceKey("other", workspace.id), platform.id);
    render(shell());
    expect(header().queryByRole("combobox", { name: "Factory" })).toBeNull();
    expect(navigation().getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      "/w/tandem/inbox?factory=mobile",
    );
    expect(navigation().getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/w/tandem/settings",
    );
  });

  it("enters Factory from Settings on the remembered factory's canonical URL", () => {
    router.path = "/w/tandem/settings";
    router.query = new URLSearchParams();
    window.localStorage.setItem(workspaceScopePreferenceKey(account, workspace.id), mobile.id);
    const view = render(shell());
    expect(navigation().getByRole("link", { name: "Factory" })).toHaveAttribute(
      "href",
      "/w/tandem/factory?factory=mobile",
    );

    // A remembered id missing from the shell's active list (archived, revoked,
    // or created since the page loaded) stays a hint for the server to resolve.
    const unknown = "5f0c8a52-0d0e-4a4f-9d7c-2b8f3c6e1a90";
    window.localStorage.setItem(workspaceScopePreferenceKey(account, workspace.id), unknown);
    view.unmount();
    render(shell());
    expect(navigation().getByRole("link", { name: "Factory" })).toHaveAttribute(
      "href",
      `/w/tandem/factory?lastFactory=${unknown}`,
    );
  });
});
