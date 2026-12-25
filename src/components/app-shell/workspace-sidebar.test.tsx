// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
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

// The bot list reads the page's path; outside an app router it would be null.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePathname: () => "/w/acme/inbox",
}));

// Null is a page without the provider: shortcuts count as on, as in the shell's default.
const shortcuts = vi.hoisted(() => ({ value: null as { enabled: boolean } | null }));
vi.mock("@/components/app-shell/workspace-shortcuts-context", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalWorkspaceShortcuts: () => shortcuts.value,
}));

const mobile = {
  id: "mobile",
  name: "Mobile app",
  isDefault: false,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;

function sidebar(
  pathname: string,
  factory: FactorySelectionOption = mobile,
  sessions?: { id: string; slug: string },
) {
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
      sessions={sessions}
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
  // For the bot list's avatars.
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  shortcuts.value = null;
  vi.unstubAllGlobals();
});

describe("WorkspaceSidebar width", () => {
  it("takes its width from the resizable variable and keeps the handle outside the scrolling list", async () => {
    render(sidebar("/w/acme/inbox"));
    const rail = document.querySelector<HTMLElement>("[data-shell-rail]")!;
    expect(rail).toHaveClass("shrink-0", "sticky");
    // The width is in the stylesheet, not a fixed class, so the handle's variable sets it.
    expect(rail.className).not.toMatch(/(^|\s)w-/u);
    const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(stylesheet).toMatch(
      /\[data-shell-rail\] \{\s*width: var\(--shell-rail-width, 16\.5rem\);\s*\}/u,
    );
    // The handle loads after hydration, outside the shell's first-load JavaScript.
    const handle = await screen.findByRole("separator", { name: "Resize sidebar" });
    // A child of the rail itself, so it spans the full height and never scrolls away.
    expect(handle.parentElement).toBe(rail);
    expect(handle).toHaveClass("ui-sidebar-resize-handle");
  });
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

describe("WorkspaceSidebar Bots and Workspace shortcuts", () => {
  const bots = () => within(screen.getByRole("group", { name: "Bots" }));
  const keycaps = () =>
    Array.from(screen.getByRole("group", { name: "Bots" }).querySelectorAll("kbd")).map(
      (key) => key.textContent,
    );

  // The description comes with the bot list, which the shell's placeholder loads after the page.
  // Importing it first keeps that load quick here.
  beforeAll(() => import("@/features/bots/bot-nav-list"), 30_000);
  // The list replaces the placeholder's group, so look from the page.
  const loaded = () => screen.findByText("Keeps an eye on your sessions");

  it("reads G then W with the first bot's row, with no keycaps on the Bots group", async () => {
    render(sidebar("/w/acme/inbox"));
    await loaded();
    expect(keycaps()).toEqual([]);
    expect(bots().getByRole("link", { name: "Wallie" })).toHaveAttribute(
      "aria-description",
      "Keeps an eye on your sessions. Shortcut: G then W",
    );
  });

  it("reads G then O with the Workspace link", () => {
    render(sidebar("/w/acme/inbox"));
    expect(workspaceNav().getByRole("link", { name: "Workspace" })).toHaveAttribute(
      "aria-description",
      "Shortcut: G then O",
    );
  });

  it("reads no chord while shortcuts are off", async () => {
    shortcuts.value = { enabled: false };
    render(sidebar("/w/acme/inbox"));
    await loaded();
    expect(keycaps()).toEqual([]);
    expect(bots().getByRole("link", { name: "Wallie" })).toHaveAttribute(
      "aria-description",
      "Keeps an eye on your sessions",
    );
  });
});

describe("WorkspaceSidebar session list", () => {
  it("holds a place for the session list under Sessions in a workspace", () => {
    const { container } = render(sidebar("/w/acme/inbox", mobile, { id: "w", slug: "acme" }));
    const placeholder = container.querySelector(".ui-session-skeleton");
    expect(placeholder).not.toBeNull();
    expect(placeholder!.previousElementSibling).toBe(
      workspaceNav().getByRole("link", { name: "Sessions" }),
    );
  });

  it("shows no session list without a workspace", () => {
    const { container } = render(sidebar("/w/acme/inbox"));
    expect(container.querySelector(".ui-session-skeleton, .ui-session-nav")).toBeNull();
  });
});
