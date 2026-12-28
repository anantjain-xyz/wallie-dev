// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceDrawerNavigation } from "@/components/app-shell/workspace-drawer-navigation";
import { navigate } from "@/components/ui/next-link.fixtures";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { registerSettingsLeaveGuard } from "@/features/settings/settings-leave-guard";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions",
  useRouter: () => ({ push }),
}));

vi.mock("next/link", async () => (await import("@/components/ui/next-link.fixtures")).linkModule);

afterEach(() => {
  cleanup();
  navigate.mockClear();
});

const mobile = {
  id: "mobile",
  name: "Mobile",
  isDefault: false,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;

/** The drawer on `pathname`: for a manager of one factory, or for a member without any. */
function renderDrawer(pathname = "/w/acme/settings", factory?: FactorySelectionOption) {
  const navigation = getGroupedWorkspaceNavigation({
    canManageDefinition: Boolean(factory),
    factories: factory ? [factory] : [],
    pathname,
    scope: { kind: "global" },
    workspaceSlug: "acme",
  });
  render(
    <WorkspaceDrawerNavigation
      getLinkProps={({ href }) => ({ href })}
      items={navigation.sidebar}
      sections={navigation.drawer}
      workspaceName="Acme"
    />,
  );
  return navigation;
}

describe("WorkspaceDrawerNavigation", () => {
  it("renders the API docs footer link with a vector arrow indicator", () => {
    renderDrawer();
    const link = screen.getByRole("link", { name: "API docs (opens in a new tab)" });

    expect(link).toHaveAttribute("href", "/docs");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).not.toHaveTextContent("↗");
    expect(link.textContent).toBe("API docs");
    expect(link.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2);
  });

  it("omits the Shortcuts button from the drawer footer", () => {
    renderDrawer();

    expect(screen.queryByRole("button", { name: "Shortcuts" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "API docs (opens in a new tab)" })).toBeInTheDocument();
  });

  it("asks the Settings leave guard before leaving Settings for another page", () => {
    const guard = vi.fn(() => false);
    const unregister = registerSettingsLeaveGuard(guard);
    try {
      renderDrawer();
      // Settings is a single personal page now, so the drawer lists no Settings pages.
      expect(screen.queryByRole("link", { name: "Personal" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("link", { name: "Settings" }));
      expect(guard).toHaveBeenLastCalledWith(expect.any(Function));
      // A guard that asks first resumes the held navigation once the person confirms.
      const leave = (guard.mock.lastCall as unknown as [() => void])[0];
      leave();
      expect(push).toHaveBeenCalledWith("/w/acme/settings");
      push.mockClear();
      fireEvent.click(screen.getByRole("link", { name: "Sessions" }));
      expect(guard).toHaveBeenCalledTimes(1);
      expect(navigate.mock.calls).toEqual([["/w/acme/sessions"]]);
    } finally {
      unregister();
    }
  });

  it("asks the Settings leave guard before leaving a Workspace page from its pages", () => {
    const guard = vi.fn(() => false);
    const unregister = registerSettingsLeaveGuard(guard);
    try {
      renderDrawer("/w/acme/workspace/factories");
      expect(screen.getByRole("link", { name: "Factories" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("link", { name: "OAuth clients" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("link", { name: "Members" }));
      expect(guard).toHaveBeenLastCalledWith(expect.any(Function));
      expect(navigate).not.toHaveBeenCalled();
      guard.mockReturnValue(true);
      fireEvent.click(screen.getByRole("link", { name: "Members" }));
      expect(navigate).toHaveBeenLastCalledWith("/w/acme/workspace/members");
    } finally {
      unregister();
    }
  });

  it("lists the same Factory pages as the desktop rail's Factory group", () => {
    const { drawer } = renderDrawer("/w/acme/agents", mobile);
    expect(screen.queryAllByRole("button")).toEqual([]);
    const views = screen.getByRole("list", { name: "Factory views" });
    expect(
      Array.from(views.querySelectorAll("a"), (link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    ).toEqual(
      drawer.factory?.flatMap(({ items }) => items.map(({ href, label }) => [label, href])),
    );
    expect(
      Array.from(views.querySelectorAll('[role="group"]'), (group) =>
        group.getAttribute("aria-labelledby"),
      ),
    ).toHaveLength(3);
  });

  it("lists only the pages of the destination you are in", () => {
    renderDrawer("/w/acme/failure-groups/cohort-1", mobile);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("list", { name: "Factory views" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Workspace views" })).toBeNull();
    const views = screen.getByRole("list", { name: "Analytics views" });
    expect(Array.from(views.querySelectorAll("a"), (link) => link.textContent)).toEqual([
      "Overview",
      "Failure groups",
      "Improvements",
      "Benchmarks",
      "Runs",
    ]);
    expect(
      Array.from(views.querySelectorAll('[aria-current="page"]'), (link) => link.textContent),
    ).toEqual(["Failure groups"]);
    // With a page current, the destination reads as the section and the page carries the highlight.
    expect(screen.getByRole("link", { name: "Analytics" })).not.toHaveClass(
      "ui-shell-nav-link-active",
    );
  });
});
