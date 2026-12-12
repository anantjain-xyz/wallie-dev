// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsLoadingSkeleton } from "@/features/settings/loading-skeleton";
import { resolveSettingsCategory } from "@/features/settings/settings-categories";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { OmitSettingsOutline } from "@/features/settings/settings-outline";

let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => searchParams,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    onNavigate,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.({ preventDefault: () => undefined });
      }}
    >
      {children}
    </a>
  ),
}));

// jsdom hides a closed popover but ignores the `lg:block` that shows the rail on desktop.
const desktopRail = document.createElement("style");
desktopRail.textContent = "[popover] { display: block !important; }";
document.head.append(desktopRail);

afterEach(() => {
  cleanup();
  searchParams = new URLSearchParams();
});

function outlineOf(name: string) {
  const parent = within(screen.getByRole("navigation", { name: "Settings categories" })).getByRole(
    "link",
    { name: (accessibleName) => accessibleName === name },
  );
  return within(parent.closest("li")!)
    .getAllByRole("link")
    .slice(1)
    .map((link) => link.textContent);
}

function frame(children: React.ReactNode, canManage = true) {
  return (
    <SettingsFrame
      canManage={canManage}
      role={canManage ? "owner" : "member"}
      workspaceId="workspace-1"
      workspaceSlug="acme"
    >
      {children}
    </SettingsFrame>
  );
}

describe("resolveSettingsCategory", () => {
  it("resolves the category the same way for the page and the frame", () => {
    expect(resolveSettingsCategory({})).toBe("integrations");
    expect(resolveSettingsCategory({ category: [] })).toBe("integrations");
    expect(resolveSettingsCategory({ category: ["advanced", "workspace"] })).toBe("advanced");
    expect(resolveSettingsCategory({ codex_connect: "success" })).toBe("personal");
    expect(resolveSettingsCategory({ category: "workspace", codex_connect: "success" })).toBe(
      "workspace",
    );
  });
});

describe("SettingsFrame", () => {
  it("draws the title and full outline from the URL while the sections are still loading", () => {
    searchParams = new URLSearchParams("category=advanced");
    render(frame(<SettingsLoadingSkeleton />));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Usage & retention");
    expect(screen.getByText("Workspace owner")).toBeInTheDocument();
    expect(outlineOf("Usage & retention")).toEqual([
      "Usage",
      "Retention and exports",
      "Maintenance",
    ]);
    // The skeleton fills the content column with one placeholder per listed section.
    const sections = document.getElementById("settings-sections")!;
    expect(
      Array.from(sections.querySelectorAll("[data-settings-placeholder]"), (node) =>
        node.getAttribute("data-settings-placeholder"),
      ),
    ).toEqual(["usage", "run-history", "maintenance"]);
    expect(within(sections).queryByRole("navigation")).toBeNull();
  });

  it("keeps manager-only sections out of a member's outline", () => {
    searchParams = new URLSearchParams("category=workspace");
    render(frame(null, false));

    expect(outlineOf("Workspace")).toEqual(["General", "Factories", "Members", "Danger zone"]);
    expect(screen.getByText("Workspace member")).toBeInTheDocument();
  });

  it("opens Personal for a Codex connection return and drops sections that do not render", () => {
    searchParams = new URLSearchParams("codex_connect=success");
    render(frame(<OmitSettingsOutline ids={["provider-access"]} />));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Personal");
    expect(screen.queryByText(/^Workspace owner$/)).toBeNull();
    expect(outlineOf("Personal")).toEqual(["Profile", "Slack account", "My connected apps"]);
  });
});
