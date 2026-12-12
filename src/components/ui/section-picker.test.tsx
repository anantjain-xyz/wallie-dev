// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceSubNavigation } from "@/components/app-shell/workspace-subnavigation";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OnThisPage } from "@/components/ui/page-sections-client";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const navigate = vi.fn();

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
        onNavigate?.({ preventDefault: () => {} });
        navigate(href);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  navigate.mockClear();
  window.location.hash = "";
});

function factoryGroups() {
  const mobile = {
    canManage: true,
    id: "mobile",
    isDefault: false,
    name: "Mobile app",
    status: "active",
  } satisfies FactorySelectionOption;
  return getGroupedWorkspaceNavigation({
    canManageDefinition: true,
    factories: [mobile],
    pathname: "/w/acme/agents",
    scope: { kind: "factory", factory: mobile },
    workspaceSlug: "acme",
  }).groups;
}

describe("WorkspaceSubNavigation picker", () => {
  it("names the current view and its position, and lists every view grouped in a sheet", async () => {
    const groups = factoryGroups();
    const total = groups.flatMap(({ items }) => items).length;
    render(
      <OverlayProvider>
        <WorkspaceSubNavigation groups={groups} label="Factory" />
      </OverlayProvider>,
    );

    const trigger = screen.getByRole("button", { name: `Factory view: Agents 5 of ${total}` });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    // The desktop rail lists these pages in its Factory group, so the picker is the only
    // Factory page list here, and it stops where the rail starts.
    expect(trigger.parentElement).toHaveClass("lg:hidden");
    expect(screen.queryByRole("navigation", { name: "Factory views" })).toBeNull();

    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "Factory views" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const list = within(sheet).getByRole("navigation", { name: "Factory views" });
    expect(within(list).getByRole("list", { name: "Building blocks" })).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Agents" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(list).getAllByRole("link")).toHaveLength(total);

    const memory = within(list).getByRole("link", { name: "Memory" });
    fireEvent.click(memory);
    expect(navigate).toHaveBeenCalledWith(memory.getAttribute("href"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("OnThisPage picker", () => {
  it("jumps to a section inside a closed disclosure and focuses its heading", async () => {
    render(
      <OverlayProvider>
        <OnThisPage
          groups={[
            {
              label: "Configure",
              items: [
                { id: "trigger", label: "Trigger", number: 1 },
                { id: "grants", label: "Grants", badge: { tone: "warning", text: "1 expiring" } },
              ],
            },
          ]}
        />
        <details>
          <summary>More</summary>
          <section id="grants">
            <h2>Grants</h2>
          </section>
        </details>
      </OverlayProvider>,
    );

    const trigger = screen.getByRole("button", { name: "On this page 2 sections" });
    expect(trigger).toHaveClass("lg:hidden");
    expect(screen.getByRole("navigation", { name: "On this page" })).toHaveClass("max-lg:hidden");

    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "On this page" });
    const grants = within(sheet).getByRole("link", { name: "Grants 1 expiring" });
    expect(grants).toHaveAttribute("href", "#grants");
    fireEvent.click(grants);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Grants" })).toHaveFocus());
    expect(document.querySelector("details")).toHaveProperty("open", true);
    expect(window.location.hash).toBe("#grants");
  });
});
