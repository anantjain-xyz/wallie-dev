// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceSidebar } from "@/components/app-shell/workspace-sidebar";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { SessionSidebarEnabledContext } from "@/features/sessions/sidebar/session-sidebar-context";

vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({
    children,
    href,
    prefetch,
    ...props
  }: {
    children: ReactNode;
    href: string;
    prefetch?: boolean;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a data-prefetch={String(prefetch)} href={href} {...props}>
      {children}
    </a>
  ),
}));

const mobile = {
  id: "mobile",
  name: "Mobile app",
  isDefault: false,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;

function sidebar(pathname: string, factory: FactorySelectionOption = mobile) {
  const { rail, sidebar: items } = getGroupedWorkspaceNavigation({
    canManageDefinition: factory.canManage ?? false,
    factories: [factory],
    pathname,
    scope: { kind: "factory", factory },
    workspaceSlug: "acme",
  });
  return (
    <WorkspaceSidebar
      getLinkProps={({ href }) => ({ href })}
      items={items}
      pathname={pathname}
      rail={rail}
      sidebarRef={() => {}}
      wideContent={false}
    />
  );
}

const workspaceNav = () => within(screen.getByRole("navigation", { name: "Workspace navigation" }));
const views = (label: string) => screen.queryByRole("navigation", { name: `${label} views` });
const pageLabels = (label: string) =>
  within(views(label)!)
    .getAllByRole("link")
    .map((link) => link.textContent);

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WorkspaceSidebar groups", () => {
  it("lists Factory's pages under their headings on a Factory page", () => {
    render(sidebar("/w/acme/agents/agent-1"));
    const factory = workspaceNav().getByRole("link", { name: "Factory" });
    // As before, the label keeps the current Factory page; elsewhere it goes to Overview.
    expect(factory).toHaveAttribute("href", "/w/acme/agents?factory=mobile");
    expect(factory).toHaveAttribute("aria-current", "page");
    // The open page carries the highlight; the destination reads as the current section.
    expect(factory).not.toHaveClass("ui-shell-nav-link-active");

    expect(pageLabels("Factory")).toEqual([
      "Overview",
      "Workflows",
      "Automations",
      "Connectors",
      "Agents",
      "Context",
      "Memory",
      "Scorers",
      "Runtime & Releases",
      "Policies",
      "Access",
    ]);
    const pages = within(views("Factory")!);
    expect(pages.getAllByRole("group")).toHaveLength(3);
    expect(pages.getByRole("group", { name: "Building blocks" })).toContainElement(
      pages.getByRole("link", { name: "Agents" }),
    );
    expect(pages.getByRole("link", { name: "Agents" })).toHaveAttribute("aria-current", "page");
    expect(pages.getByRole("link", { name: "Agents" })).toHaveAttribute(
      "href",
      "/w/acme/agents?factory=mobile",
    );
    expect(views("Factory")!.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    // The order a keyboard visits: the destination, then its pages.
    const focusable = Array.from(
      screen
        .getByRole("navigation", { name: "Workspace navigation" })
        .querySelectorAll("a, button"),
    ).map((element) => element.textContent);
    expect(focusable.slice(4, 6)).toEqual(["Factory", "Overview"]);
  });

  it("shows no disclosure buttons, so every destination is a full-width row", () => {
    const view = render(sidebar("/w/acme/inbox"));
    for (const pathname of ["/w/acme/inbox", "/w/acme/analytics", "/w/acme/agents"]) {
      view.rerender(sidebar(pathname));
      expect(workspaceNav().queryAllByRole("button")).toEqual([]);
    }
  });

  it("lists only the pages of the destination you are in", () => {
    const view = render(sidebar("/w/acme/inbox"));
    for (const label of ["Analytics", "Factory", "Workspace"]) expect(views(label)).toBeNull();
    expect(workspaceNav().getByRole("link", { name: "Factory" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(workspaceNav().getByRole("link", { name: "Factory" })).toHaveAttribute(
      "href",
      "/w/acme/factory?factory=mobile",
    );

    view.rerender(sidebar("/w/acme/memory"));
    expect(views("Analytics")).toBeNull();
    expect(views("Workspace")).toBeNull();
    expect(within(views("Factory")!).getByRole("link", { name: "Memory" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    view.rerender(sidebar("/w/acme/workspace/members"));
    expect(views("Factory")).toBeNull();
    expect(within(views("Workspace")!).getByRole("link", { name: "Members" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("lists only the Factory pages a reader may open", () => {
    render(sidebar("/w/acme/agents", { ...mobile, canManage: false }));
    expect(pageLabels("Factory")).toEqual(["Overview", "Agents", "Scorers"]);
  });

  it("lists the Analytics views under Analytics, keeping one current on its detail pages", () => {
    const view = render(sidebar("/w/acme/analytics"));
    const analytics = workspaceNav().getByRole("link", { name: "Analytics" });
    expect(analytics).toHaveAttribute("aria-current", "page");
    expect(analytics).not.toHaveClass("ui-shell-nav-link-active");
    expect(pageLabels("Analytics")).toEqual([
      "Overview",
      "Failure groups",
      "Improvements",
      "Benchmarks",
      "Runs",
    ]);
    // Five flat views: no headings.
    expect(within(views("Analytics")!).queryAllByRole("group")).toEqual([]);
    expect(within(views("Analytics")!).getByRole("link", { name: "Overview" })).toHaveClass(
      "ui-shell-nav-link-active",
    );

    view.rerender(sidebar("/w/acme/failure-groups/cohort-1"));
    const current = views("Analytics")!.querySelectorAll('[aria-current="page"]');
    expect(Array.from(current).map((link) => link.textContent)).toEqual(["Failure groups"]);
    expect(current[0]).toHaveAttribute("href", "/w/acme/failure-groups?factory=mobile");
  });
});

describe("WorkspaceSidebar session list", () => {
  it("holds a place for the session list below the destinations in a workspace", () => {
    render(
      <SessionSidebarEnabledContext.Provider value>
        {sidebar("/w/acme/inbox")}
      </SessionSidebarEnabledContext.Provider>,
    );
    const sessions = workspaceNav().getByRole("group", { name: "Sessions" });
    expect(within(sessions).getByText("Recents")).toBeInTheDocument();
    // Below the destinations and above Settings, which stays at the bottom.
    const settings = workspaceNav().getByRole("link", { name: "Settings" });
    expect(
      sessions.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows no session list outside a workspace layout", () => {
    render(sidebar("/w/acme/inbox"));
    expect(screen.queryByRole("group", { name: "Sessions" })).toBeNull();
  });
});
