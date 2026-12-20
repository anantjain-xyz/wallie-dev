// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsLoadingSkeleton } from "@/features/settings/loading-skeleton";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { OmitSettingsOutline } from "@/features/settings/settings-outline";

let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => searchParams,
}));

// jsdom hides a closed popover but ignores the `lg:block` that shows the rail on desktop.
const desktopRail = document.createElement("style");
desktopRail.textContent = "[popover] { display: block !important; }";
document.head.append(desktopRail);

afterEach(() => {
  cleanup();
  searchParams = new URLSearchParams();
});

function outline() {
  return within(screen.getByRole("navigation", { name: "Settings sections" }))
    .getAllByRole("link")
    .map((link) => link.textContent);
}

function frame(children: React.ReactNode, canManage = true) {
  return (
    <SettingsFrame canManage={canManage} workspaceId="workspace-1" workspaceSlug="acme">
      {children}
    </SettingsFrame>
  );
}

describe("SettingsFrame", () => {
  it("draws the personal title and full outline while the sections are still loading", () => {
    render(frame(<SettingsLoadingSkeleton />));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Settings");
    expect(outline()).toEqual([
      "Profile",
      "Provider access",
      "Archived bots",
      "Slack account",
      "My connected apps",
      "Leave workspace",
    ]);
    // The skeleton fills the content column with one placeholder per listed section.
    const sections = document.getElementById("settings-sections")!;
    expect(
      Array.from(sections.querySelectorAll("[data-settings-placeholder]"), (node) =>
        node.getAttribute("data-settings-placeholder"),
      ),
    ).toEqual([
      "profile",
      "provider-access",
      "archived-bots",
      "slack-account",
      "connected-clients",
      "leave-workspace",
    ]);
    expect(within(sections).queryByRole("navigation")).toBeNull();
  });

  it("lists no workspace categories and points to the Workspace area", () => {
    render(frame(null, false));

    expect(screen.queryByRole("navigation", { name: "Settings categories" })).toBeNull();
    expect(screen.getByRole("link", { name: "Workspace" })).toHaveAttribute(
      "href",
      "/w/acme/workspace",
    );
    expect(outline()).toEqual([
      "Profile",
      "Provider access",
      "Archived bots",
      "Slack account",
      "My connected apps",
      "Leave workspace",
    ]);
  });

  it("drops sections that do not render from the outline", () => {
    searchParams = new URLSearchParams("codex_connect=success");
    render(frame(<OmitSettingsOutline ids={["provider-access"]} />));

    expect(outline()).toEqual([
      "Profile",
      "Archived bots",
      "Slack account",
      "My connected apps",
      "Leave workspace",
    ]);
  });
});
