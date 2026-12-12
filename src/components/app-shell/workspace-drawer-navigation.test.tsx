// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceDrawerNavigation } from "@/components/app-shell/workspace-drawer-navigation";
import { registerSettingsLeaveGuard } from "@/features/settings/settings-leave-guard";

const navigate = vi.fn();
const push = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({
    children,
    href,
    onNavigate,
    ...props
  }: {
    children: ReactNode;
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) navigate(href);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  navigate.mockClear();
});

function renderDrawer() {
  const { drawer, sidebar } = getGroupedWorkspaceNavigation({
    canManageDefinition: false,
    factories: [],
    pathname: "/w/acme/settings",
    scope: { kind: "global" },
    settingsCategory: "workspace",
    workspaceSlug: "acme",
  });
  render(
    <WorkspaceDrawerNavigation
      getLinkProps={({ href }) => ({ href })}
      items={sidebar}
      sections={drawer}
      workspaceName="Acme"
    />,
  );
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

  it("asks the Settings leave guard before switching Settings category", () => {
    const guard = vi.fn(() => false);
    const unregister = registerSettingsLeaveGuard(guard);
    try {
      renderDrawer();
      fireEvent.click(screen.getByRole("link", { name: "Personal" }));
      expect(guard).toHaveBeenLastCalledWith("personal", expect.any(Function));
      fireEvent.click(screen.getByRole("link", { name: "Settings" }));
      expect(guard).toHaveBeenLastCalledWith("integrations", expect.any(Function));
      // A guard that asks first resumes the held navigation once the person confirms.
      const leave = (guard.mock.lastCall as unknown as [string, () => void])[1];
      leave();
      expect(push).toHaveBeenCalledWith("/w/acme/settings");
      push.mockClear();
      fireEvent.click(screen.getByRole("link", { name: "Sessions" }));
      expect(guard).toHaveBeenCalledTimes(2);
      expect(navigate.mock.calls).toEqual([["/w/acme/sessions"]]);

      guard.mockReturnValue(true);
      fireEvent.click(screen.getByRole("link", { name: "Usage & retention" }));
      expect(navigate).toHaveBeenLastCalledWith("/w/acme/settings?category=advanced");
    } finally {
      unregister();
    }
  });

  it("asks the Settings leave guard before leaving a Workspace page from its pages", () => {
    const guard = vi.fn(() => false);
    const unregister = registerSettingsLeaveGuard(guard);
    try {
      const { drawer, sidebar } = getGroupedWorkspaceNavigation({
        canManageDefinition: false,
        factories: [],
        pathname: "/w/acme/workspace/factories",
        scope: { kind: "global" },
        workspaceSlug: "acme",
      });
      render(
        <WorkspaceDrawerNavigation
          getLinkProps={({ href }) => ({ href })}
          items={sidebar}
          sections={drawer}
          workspaceName="Acme"
        />,
      );
      expect(screen.getByRole("link", { name: "Factories" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("link", { name: "OAuth clients" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("link", { name: "Members" }));
      expect(guard).toHaveBeenLastCalledWith("workspace", expect.any(Function));
      expect(navigate).not.toHaveBeenCalled();
      guard.mockReturnValue(true);
      fireEvent.click(screen.getByRole("link", { name: "Members" }));
      expect(navigate).toHaveBeenLastCalledWith("/w/acme/workspace/members");
    } finally {
      unregister();
    }
  });

  it("lists the same Factory pages as the desktop rail's Factory group", () => {
    const { drawer, rail, sidebar } = getGroupedWorkspaceNavigation({
      canManageDefinition: true,
      factories: [
        { id: "mobile", name: "Mobile", isDefault: false, status: "active", canManage: true },
      ],
      pathname: "/w/acme/agents",
      scope: { kind: "global" },
      workspaceSlug: "acme",
    });
    expect(rail.factory).toBe(drawer.factory);
    render(
      <WorkspaceDrawerNavigation
        getLinkProps={({ href }) => ({ href })}
        items={sidebar}
        sections={drawer}
        workspaceName="Acme"
      />,
    );
    const panel = document.getElementById(
      screen.getByRole("button", { name: "Factory pages" }).getAttribute("aria-controls")!,
    );
    expect(
      Array.from(panel!.querySelectorAll("a"), (link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    ).toEqual(rail.factory?.flatMap(({ items }) => items.map(({ href, label }) => [label, href])));
  });
});
