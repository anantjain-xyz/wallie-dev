// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { navigationGroupPreferenceKey } from "@/components/app-shell/navigation-group-preference";
import { WorkspaceSidebar } from "@/components/app-shell/workspace-sidebar";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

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

const viewerId = "viewer-1";
const storageKey = navigationGroupPreferenceKey(viewerId, "factory");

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
      viewerId={viewerId}
      wideContent={false}
    />
  );
}

const workspaceNav = () => within(screen.getByRole("navigation", { name: "Workspace navigation" }));
const toggle = () => screen.getByRole("button", { name: "Factory pages" });
const factoryViews = () => screen.queryByRole("navigation", { name: "Factory views" });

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
  window.localStorage.clear();
});

describe("WorkspaceSidebar groups", () => {
  it("opens the Factory group on a Factory page with its pages under their headings", () => {
    render(sidebar("/w/acme/agents/agent-1"));
    const factory = workspaceNav().getByRole("link", { name: "Factory" });
    // As before, the label keeps the current Factory page; elsewhere it goes to Overview.
    expect(factory).toHaveAttribute("href", "/w/acme/agents?factory=mobile");
    expect(factory).toHaveAttribute("aria-current", "page");
    // The open page carries the highlight; the group label reads as the current section.
    expect(factory).not.toHaveClass("ui-shell-nav-link-active");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveAttribute("aria-controls", factoryViews()?.id);

    const views = within(factoryViews()!);
    expect(views.getAllByRole("link").map((link) => link.textContent)).toEqual([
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
    expect(
      views.getAllByRole("group").map((group) => group.getAttribute("aria-labelledby")),
    ).toHaveLength(3);
    expect(views.getByRole("group", { name: "Building blocks" })).toContainElement(
      views.getByRole("link", { name: "Agents" }),
    );
    expect(views.getByRole("link", { name: "Agents" })).toHaveAttribute("aria-current", "page");
    expect(views.getByRole("link", { name: "Agents" })).toHaveAttribute(
      "href",
      "/w/acme/agents?factory=mobile",
    );
    expect(factoryViews()!.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    // The order a keyboard visits: the label, its disclosure, then the pages.
    const focusable = Array.from(
      screen
        .getByRole("navigation", { name: "Workspace navigation" })
        .querySelectorAll("a, button"),
    ).map((element) => element.textContent || element.getAttribute("aria-label"));
    expect(focusable.slice(3, 6)).toEqual(["Factory", "Factory pages", "Overview"]);
  });

  it("keeps the group closed elsewhere and lists only the pages a reader may open", () => {
    const reader = { ...mobile, canManage: false };
    const view = render(sidebar("/w/acme/inbox", reader));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(factoryViews()).toBeNull();
    expect(workspaceNav().getByRole("link", { name: "Factory" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(workspaceNav().getByRole("link", { name: "Factory" })).toHaveAttribute(
      "href",
      "/w/acme/factory?factory=mobile",
    );

    view.rerender(sidebar("/w/acme/agents", reader));
    expect(
      within(factoryViews()!)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Overview", "Agents", "Scorers"]);
  });

  it("remembers an expanded group per viewer outside Factory", () => {
    const view = render(sidebar("/w/acme/inbox"));
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(window.localStorage.getItem(storageKey)).toBe("expanded");
    expect(factoryViews()?.querySelector('[aria-current="page"]')).toBeNull();

    view.unmount();
    render(sidebar("/w/acme/sessions"));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(window.localStorage.getItem(navigationGroupPreferenceKey("viewer-2", "factory"))).toBe(
      null,
    );
  });

  it("stays collapsed inside Factory once collapsed, and opens again on the next arrival", () => {
    const view = render(sidebar("/w/acme/agents"));
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(factoryViews()).toBeNull();
    expect(window.localStorage.getItem(storageKey)).toBe("collapsed");
    // Collapsed, the group label carries the current-page highlight.
    expect(workspaceNav().getByRole("link", { name: "Factory" })).toHaveClass(
      "ui-shell-nav-link-active",
    );

    view.rerender(sidebar("/w/acme/scorers"));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");

    view.rerender(sidebar("/w/acme/inbox"));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");

    view.rerender(sidebar("/w/acme/memory"));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(within(factoryViews()!).getByRole("link", { name: "Memory" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("follows a choice made in another tab", () => {
    render(sidebar("/w/acme/inbox"));
    window.localStorage.setItem(storageKey, "expanded");
    fireEvent(window, new StorageEvent("storage", { key: storageKey }));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });
});
