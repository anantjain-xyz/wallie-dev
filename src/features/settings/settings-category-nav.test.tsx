// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  FactoryManagementNavigation,
  useFactoryManagementGuard,
} from "@/features/settings/islands/factory-management-navigation";
import {
  pickActiveSettingsSection,
  resolveSettingsHashRoute,
  SettingsCategoryNav,
} from "@/features/settings/settings-category-nav";
import { OmitSettingsOutline, SettingsOutlineProvider } from "@/features/settings/settings-outline";
import type { SettingsCategory } from "@/features/settings/settings-categories";
import { allowSettingsCategoryLeave } from "@/features/settings/settings-leave-guard";
import {
  PersonalSettingsNavigation,
  useBlockPersonalSettings,
} from "@/features/settings/personal-settings-navigation";

const replace = vi.fn();
const navigate = vi.fn();
const push = vi.fn();
const router = { push, replace };
let searchParams = new URLSearchParams("category=advanced");

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => router,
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
        onNavigate?.({ preventDefault: () => event.preventDefault() });
        if (!event.defaultPrevented) navigate(href);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  replace.mockClear();
  push.mockClear();
  navigate.mockClear();
  searchParams = new URLSearchParams("category=advanced");
  window.history.replaceState(null, "", "/w/acme/settings?category=advanced");
});

// jsdom applies the UA rule that hides a closed popover but not the Tailwind
// `lg:block` that keeps the category list in the desktop rail, so emulate lg.
const desktopRail = document.createElement("style");
desktopRail.textContent = "[popover] { display: block !important; }";
document.head.append(desktopRail);

beforeEach(() => {
  replace.mockClear();
  searchParams = new URLSearchParams("category=advanced");
  window.history.replaceState(null, "", "/w/acme/settings?category=advanced");
});

describe("resolveSettingsHashRoute", () => {
  it("resolves a closed factory row in Workspace Settings", () => {
    const anchor = "factory-row-00000000-0000-4000-8000-000000000001";
    expect(resolveSettingsHashRoute(`#${anchor}`)).toEqual({ anchor, category: "workspace" });
    expect(resolveSettingsHashRoute("#factory-row-invalid")).toBeNull();
  });

  it("maps legacy aliases to their current category and anchor", () => {
    expect(resolveSettingsHashRoute("#coding-agent")).toEqual({
      anchor: "runtime",
      category: "integrations",
    });
    expect(resolveSettingsHashRoute("cloud-execution")).toEqual({
      anchor: "verify",
      category: "integrations",
    });
    expect(resolveSettingsHashRoute("#linear-routing")).toEqual({
      anchor: "linear",
      category: "integrations",
    });
    expect(resolveSettingsHashRoute("#secrets")).toEqual({
      anchor: "workspace-secrets",
      category: "integrations",
    });
    expect(resolveSettingsHashRoute("#github")).toEqual({
      anchor: "github",
      category: "integrations",
    });
    expect(resolveSettingsHashRoute("#maintenance")).toEqual({
      anchor: "maintenance",
      category: "advanced",
    });
    expect(resolveSettingsHashRoute("#vercel")).toEqual({
      anchor: "sandbox",
      category: "integrations",
    });
    expect(resolveSettingsHashRoute("#unknown")).toBeNull();
    expect(resolveSettingsHashRoute("#toString")).toBeNull();
  });

  it("does not route the retired Rate limits anchor", () => {
    expect(resolveSettingsHashRoute("#rate-limits")).toBeNull();
  });
});

function FactoryEditorGuard({ busy, dirty }: { busy: boolean; dirty: boolean }) {
  useFactoryManagementGuard(dirty, busy);
  return null;
}

function NavWithSections({
  category,
  canManage = true,
  sections,
  hidden = false,
}: {
  category: SettingsCategory;
  canManage?: boolean;
  sections: readonly string[];
  hidden?: boolean;
}) {
  return (
    <>
      <SettingsCategoryNav activeCategory={category} canManage={canManage} workspaceSlug="acme" />
      <div hidden={hidden} id="settings-sections">
        {sections.map((id) => (
          <section id={id} key={id} />
        ))}
      </div>
    </>
  );
}

describe("SettingsCategoryNav hash routing", () => {
  it("keeps the labeled navigation and four peer categories without a visible caption", () => {
    const { getByRole, queryByText } = render(
      <SettingsCategoryNav activeCategory="advanced" canManage workspaceSlug="acme" />,
    );
    const navElement = getByRole("navigation", { name: "Settings categories" });
    const categories = Array.from(navElement.querySelector("ul")!.children, (item) =>
      item.querySelector("a"),
    );
    expect(queryByText("Workspace settings", { exact: true })).not.toBeInTheDocument();
    expect(categories.map((link) => link?.textContent)).toEqual([
      "Integrations",
      "Workspace",
      "Usage & retention",
      "Personal",
    ]);
    expect(categories.map((link) => link?.getAttribute("href"))).toEqual(
      ["integrations", "workspace", "advanced", "personal"].map(
        (category) => `/w/acme/settings?category=${category}`,
      ),
    );
  });

  it("keeps Personal blocked until every independent draft blocker clears", () => {
    function Editor({ dirty, pending }: { dirty: boolean; pending?: boolean }) {
      useBlockPersonalSettings(dirty, pending);
      return null;
    }

    function Example({
      agent,
      saving = false,
      policy,
    }: {
      agent: boolean;
      saving?: boolean;
      policy: boolean;
    }) {
      return (
        <PersonalSettingsNavigation>
          <Editor dirty={agent} pending={saving} />
          <Editor dirty={policy} />
          <SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />
        </PersonalSettingsNavigation>
      );
    }

    const { getByRole, queryByRole, rerender } = render(<Example agent policy saving />);
    const personal = getByRole("link", { name: "Personal" });
    fireEvent.click(personal);
    expect(getByRole("status")).toHaveTextContent("Wait for your changes to finish saving");
    expect(navigate).not.toHaveBeenCalled();

    rerender(<Example agent policy />);
    expect(getByRole("status")).toHaveTextContent("Save or discard your unsaved changes");
    expect(navigate).not.toHaveBeenCalled();

    rerender(<Example agent={false} policy />);
    fireEvent.click(personal);
    expect(getByRole("status")).toHaveTextContent("Finish your changes before opening Personal.");
    expect(navigate).not.toHaveBeenCalled();

    rerender(<Example agent={false} policy={false} />);
    expect(queryByRole("status")).not.toBeInTheDocument();
    fireEvent.click(personal);
    expect(navigate).toHaveBeenCalledWith("/w/acme/settings?category=personal");
  });

  it("guards category links that would remove the factory editor", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    searchParams = new URLSearchParams(`category=workspace&manageFactory=${id}`);
    window.history.replaceState(null, "", `/w/acme/settings?${searchParams}#factory-management`);
    function example(busy: boolean) {
      return (
        <PortalRootProvider>
          <FactoryManagementNavigation>
            <FactoryEditorGuard busy={busy} dirty />
            <SettingsCategoryNav activeCategory="workspace" canManage workspaceSlug="acme" />
          </FactoryManagementNavigation>
        </PortalRootProvider>
      );
    }
    const { getByRole, rerender } = render(example(false));
    const usage = getByRole("link", { name: "Usage & retention" });
    const leaveDialog = () =>
      screen.findByRole("alertdialog", {
        name: "Discard unsaved edits to this factory and leave?",
      });
    for (const name of ["Usage & retention", /^Workspace$/, "Personal"]) {
      fireEvent.click(getByRole("link", { name }));
      fireEvent.click(within(await leaveDialog()).getByRole("button", { name: "Keep editing" }));
    }
    expect(navigate).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();

    rerender(example(true));
    expect(usage).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(usage);
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    rerender(example(false));
    fireEvent.click(usage);
    fireEvent.click(within(await leaveDialog()).getByRole("button", { name: "Discard and leave" }));
    expect(push).toHaveBeenCalledWith("/w/acme/settings?category=advanced");
  });

  it("lends its leave guards to navigation outside the page while mounted", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    searchParams = new URLSearchParams(`category=workspace&manageFactory=${id}`);
    const { unmount } = render(
      <PortalRootProvider>
        <FactoryManagementNavigation>
          <FactoryEditorGuard busy={false} dirty />
          <SettingsCategoryNav activeCategory="workspace" canManage workspaceSlug="acme" />
        </FactoryManagementNavigation>
      </PortalRootProvider>,
    );
    const leave = vi.fn();
    act(() => {
      expect(allowSettingsCategoryLeave("advanced", leave)).toBe(false);
    });
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard unsaved edits to this factory and leave?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    expect(leave).toHaveBeenCalledOnce();
    unmount();
    expect(allowSettingsCategoryLeave("advanced", leave)).toBe(true);
  });

  it("keeps the editor URL when a cross-category hash change is declined", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    searchParams = new URLSearchParams(`category=workspace&manageFactory=${id}`);
    const editorPath = `/w/acme/settings?${searchParams}`;
    window.history.replaceState(null, "", `${editorPath}#factory-management`);
    render(
      <PortalRootProvider>
        <FactoryManagementNavigation>
          <FactoryEditorGuard busy={false} dirty />
          <SettingsCategoryNav activeCategory="workspace" canManage workspaceSlug="acme" />
        </FactoryManagementNavigation>
      </PortalRootProvider>,
    );

    window.history.replaceState(null, "", `${editorPath}#github`);
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard unsaved edits to this factory and leave?",
    });
    expect(replace).not.toHaveBeenCalled();
    expect(location.pathname + location.search + location.hash).toBe(
      `${editorPath}#factory-management`,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard and leave" }));
    expect(replace).toHaveBeenCalledWith(
      expect.stringMatching(/^\/w\/acme\/settings\?category=integrations.*#github$/),
      { scroll: false },
    );
  });

  it("sticks below the shell header on desktop without covering mobile anchors", () => {
    const { container, getByRole } = render(
      <SettingsCategoryNav activeCategory="advanced" canManage workspaceSlug="acme" />,
    );

    const nav = getByRole("navigation", { name: "Settings categories" });
    expect(nav).not.toHaveClass("sticky");
    expect(nav.className).toContain("lg:sticky");
    expect(nav.className).toContain("lg:top-[calc(var(--shell-scroll-padding)+16px)]");
    expect(nav).toHaveClass("self-start");
    expect(container.querySelector("ul")).not.toHaveClass("grid-cols-3");
    expect(container.querySelector("ul")).not.toHaveClass("overflow-x-auto");
  });

  it("opens the same category list as a native popover from one title-row button below lg", () => {
    const { getByRole } = render(
      <SettingsCategoryNav activeCategory="advanced" canManage workspaceSlug="acme" />,
    );
    const nav = getByRole("navigation", { name: "Settings categories" });
    const picker = within(nav).getByRole("button", {
      name: "Settings category: Usage & retention",
    });
    const list = nav.querySelector("ul")!;

    // The category list, plus the active category's section outline nested inside it.
    expect(within(nav).getAllByRole("list")).toHaveLength(2);
    expect(list.parentElement).toBe(nav);
    expect(picker).toHaveClass("lg:hidden", "min-h-11");
    expect(picker).toHaveAttribute("popovertarget", list.id);
    expect(picker).toHaveAttribute("aria-controls", list.id);
    expect(picker).toHaveAttribute("aria-expanded", "false");
    expect(list).toHaveAttribute("popover", "auto");
    expect(list).toHaveClass("lg:static", "lg:block");
    expect(nav).toHaveClass("col-start-2", "row-start-1", "lg:col-start-1", "lg:row-start-2");

    act(() => {
      list.dispatchEvent(
        Object.assign(new Event("toggle"), { newState: "open", oldState: "closed" }),
      );
    });
    expect(picker).toHaveAttribute("aria-expanded", "true");
    act(() => {
      list.dispatchEvent(
        Object.assign(new Event("toggle"), { newState: "closed", oldState: "open" }),
      );
    });
    expect(picker).toHaveAttribute("aria-expanded", "false");
  });

  it("closes the category popover when a category link navigates, not when it is blocked", () => {
    function Editor() {
      useBlockPersonalSettings(true);
      return null;
    }
    const { getByRole } = render(
      <PersonalSettingsNavigation>
        <Editor />
        <SettingsCategoryNav activeCategory="advanced" canManage workspaceSlug="acme" />
      </PersonalSettingsNavigation>,
    );
    const list = getByRole("navigation", { name: "Settings categories" }).querySelector("ul")!;
    const hidePopover = vi.fn();
    Object.assign(list, { hidePopover });

    fireEvent.click(getByRole("link", { name: "Personal" }));
    expect(hidePopover).not.toHaveBeenCalled();
    fireEvent.click(getByRole("link", { name: "Workspace" }));
    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/w/acme/settings?category=workspace");
  });

  it("keeps links in one desktop submenu that opens on demand on mobile", () => {
    searchParams = new URLSearchParams("category=integrations");
    const { getByRole } = render(<NavWithSections category="integrations" sections={["github"]} />);

    const submenu = getByRole("link", { name: "GitHub" }).closest("ul");
    const jump = getByRole("button", { name: "Jump to a section" });
    expect(submenu).toHaveClass("hidden", "lg:block");
    // Indented under its category like the Factory sidebar, with no guide line.
    expect(submenu?.parentElement).toHaveClass("ms-2");
    expect(submenu?.parentElement).not.toHaveClass("border-s");
    expect(jump).toHaveAttribute("aria-controls", submenu?.id);
    expect(jump).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(jump);
    expect(jump).toHaveAttribute("aria-expanded", "true");
    expect(submenu).not.toHaveClass("hidden");
  });

  it("distinguishes the current location from its parent category", async () => {
    searchParams = new URLSearchParams("category=workspace");
    window.history.replaceState(null, "", "/w/acme/settings?category=workspace#workspace");
    const { container } = render(<NavWithSections category="workspace" sections={["workspace"]} />);

    const category = container.querySelector('a[href="/w/acme/settings?category=workspace"]');
    const subsection = container.querySelector('a[href="#workspace"]');

    expect(category).toHaveAttribute("aria-current", "page");
    expect(category).toHaveClass("ui-factory-nav-link");
    await waitFor(() => {
      expect(subsection).toHaveAttribute("aria-current", "location");
      // Only the current category is filled; the current section is emphasized by weight
      // and a foreground marker, which hover (a tint only) never adds.
      expect(subsection).toHaveClass(
        "ui-factory-nav-link",
        "font-semibold",
        "text-foreground",
        "before:bg-foreground",
      );
      expect(subsection).not.toHaveClass("settings-anchor-active", "bg-accent-soft");
    });
    // Exactly one section is current, and no other section carries the active styling.
    expect(container.querySelectorAll('[aria-current="location"]')).toHaveLength(1);
    for (const other of container.querySelectorAll('a[href^="#"]:not([href="#workspace"])')) {
      expect(other).not.toHaveClass("font-semibold");
      expect(other.className).not.toContain("before:bg-foreground");
    }
  });

  it("uses the Factory sidebar link style with no accent stripe or accent fill", () => {
    searchParams = new URLSearchParams("category=integrations");
    const { getByRole } = render(
      <NavWithSections category="integrations" sections={["github", "linear"]} />,
    );
    const nav = getByRole("navigation", { name: "Settings categories" });
    const links = Array.from(nav.querySelectorAll("a"));

    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toHaveClass("ui-factory-nav-link");
      expect(link.className).not.toMatch(/border-s|accent|settings-anchor/u);
    }
  });

  it.each([
    {
      category: "integrations" as const,
      parent: "Integrations",
      links: [
        ["GitHub", "github"],
        ["Repositories", "repository"],
        ["Linear", "linear"],
        ["Sandbox connections", "sandbox"],
        ["Run concurrency", "run-concurrency"],
        ["Workspace secrets", "workspace-secrets"],
        ["Default factory", "factory-configuration"],
        ["Pipeline", "pipeline"],
        ["Delivery policy", "delivery-policy"],
        ["Agent runtime", "runtime"],
        ["Verify setup", "verify"],
      ],
    },
    {
      category: "workspace" as const,
      parent: "Workspace",
      links: [
        ["General", "workspace"],
        ["Factories", "factories"],
        ["Members", "members"],
        ["OAuth clients", "oauth-clients"],
        ["Member app connections", "workspace-oauth-connections"],
        ["Danger zone", "danger-zone"],
      ],
    },
    {
      category: "advanced" as const,
      parent: "Usage & retention",
      links: [
        ["Usage", "usage"],
        ["Retention and exports", "run-history"],
        ["Maintenance", "maintenance"],
      ],
    },
    {
      category: "personal" as const,
      parent: "Personal",
      links: [
        ["Profile", "profile"],
        ["Provider access", "provider-access"],
        ["Slack account", "slack-account"],
        ["My connected apps", "connected-clients"],
      ],
    },
  ])("nests only the $category outline inside its active parent", ({ category, parent, links }) => {
    searchParams = new URLSearchParams(`category=${category}`);
    const { getByRole } = render(
      <NavWithSections category={category} sections={links.map(([, id]) => id)} />,
    );
    const nav = within(getByRole("navigation", { name: "Settings categories" }));
    const activeLink = nav.getByRole("link", { name: parent });
    expect(activeLink).toHaveAttribute("aria-current", "page");
    const item = activeLink.closest("li")!;
    const submenu = within(item).getByRole("list");
    expect(submenu.parentElement?.closest("li")).toBe(item);
    expect(nav.getAllByRole("list")).toHaveLength(2);
    expect(within(item).getByRole("button", { name: "Jump to a section" })).toHaveAttribute(
      "aria-controls",
      submenu.id,
    );

    const children = within(submenu).getAllByRole("link");
    expect(children.map((link) => link.textContent)).toEqual(links.map(([name]) => name));
    expect(children.map((link) => link.getAttribute("href"))).toEqual(
      links.map(([, id]) => `#${id}`),
    );
    for (const sibling of item.parentElement!.children) {
      if (sibling !== item) expect(sibling.querySelector("ul")).toBeNull();
    }
  });

  it("lists the full outline before any section has mounted", () => {
    searchParams = new URLSearchParams("category=personal");
    const { getByRole } = render(<NavWithSections category="personal" sections={[]} />);
    const nav = within(getByRole("navigation", { name: "Settings categories" }));

    // Static from the section registry: nothing waits for sections to stream in.
    expect(nav.getByRole("button", { name: "Jump to a section" })).toBeInTheDocument();
    expect(
      within(nav.getByRole("link", { name: "Personal" }).closest("li")!)
        .getAllByRole("link")
        .slice(1)
        .map((link) => link.getAttribute("href")),
    ).toEqual(["#profile", "#provider-access", "#slack-account", "#connected-clients"]);
  });

  it("drops sections that will not render for this workspace from the outline", () => {
    searchParams = new URLSearchParams("category=integrations");
    function Example({ omit }: { omit: boolean }) {
      return (
        <SettingsOutlineProvider
          category="integrations"
          items={[
            { id: "pipeline", label: "Pipeline" },
            { id: "delivery-policy", label: "Delivery policy" },
            { id: "runtime", label: "Agent runtime" },
          ]}
        >
          <SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />
          {omit ? <OmitSettingsOutline ids={["delivery-policy"]} /> : null}
        </SettingsOutlineProvider>
      );
    }
    const { queryByRole, rerender } = render(<Example omit={false} />);
    expect(queryByRole("link", { name: "Delivery policy" })).toHaveAttribute(
      "href",
      "#delivery-policy",
    );

    rerender(<Example omit />);
    expect(queryByRole("link", { name: "Delivery policy" })).toBeNull();
    expect(queryByRole("link", { name: "Pipeline" })).toBeInTheDocument();
    expect(queryByRole("link", { name: "Agent runtime" })).toBeInTheDocument();

    rerender(<Example omit={false} />);
    expect(queryByRole("link", { name: "Delivery policy" })).toBeInTheDocument();
  });

  it("retargets legacy personal links and hides workspace OAuth actions from members", () => {
    searchParams = new URLSearchParams("category=workspace");
    const { getByRole, queryByRole } = render(
      <NavWithSections
        canManage={false}
        category="workspace"
        sections={["factories", "oauth-clients", "workspace-oauth-connections"]}
      />,
    );
    expect(getByRole("link", { name: "Factories" })).toHaveAttribute("href", "#factories");
    expect(queryByRole("link", { name: "OAuth clients" })).toBeNull();
    expect(queryByRole("link", { name: "Member app connections" })).toBeNull();
    expect(resolveSettingsHashRoute("#connected-clients")).toEqual({
      anchor: "connected-clients",
      category: "personal",
    });
    expect(resolveSettingsHashRoute("#provider-access")).toEqual({
      anchor: "provider-access",
      category: "personal",
    });
    expect(resolveSettingsHashRoute("#profile")).toEqual({
      anchor: "profile",
      category: "personal",
    });
    expect(resolveSettingsHashRoute("#slack-account")).toEqual({
      anchor: "slack-account",
      category: "personal",
    });
  });

  it("sends the retired Factory connectors anchor to the Connectors page with its factory and result", async () => {
    const factory = "00000000-0000-4000-8000-000000000001";
    searchParams = new URLSearchParams(
      `category=integrations&factory=${factory}&connector=slack&slackResult=installed`,
    );
    window.history.replaceState(null, "", `/w/acme/settings?${searchParams}#connector-resources`);
    render(<SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />);

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        `/w/acme/connectors?factory=${factory}&connector=slack&slackResult=installed`,
      ),
    );
    expect(resolveSettingsHashRoute("#connector-resources")).toBeNull();

    cleanup();
    replace.mockClear();
    searchParams = new URLSearchParams("category=integrations");
    render(<SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />);
    act(() => {
      window.history.replaceState(
        null,
        "",
        "/w/acme/settings?category=integrations#connector-resources",
      );
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/w/acme/connectors"));
  });

  it("hides retention and maintenance links for ordinary members", () => {
    searchParams = new URLSearchParams("category=advanced");
    const { getByRole, queryByRole } = render(
      <NavWithSections
        canManage={false}
        category="advanced"
        sections={["usage", "run-history", "maintenance"]}
      />,
    );

    expect(getByRole("link", { name: "Usage" })).toHaveAttribute("href", "#usage");
    expect(queryByRole("link", { name: "Maintenance" })).toBeNull();
    expect(queryByRole("link", { name: "Retention and exports" })).toBeNull();
  });

  it.each(["maintenance", "run-history", "oauth-clients", "workspace-oauth-connections"])(
    "does not route non-managers to %s",
    async (anchor) => {
      searchParams = new URLSearchParams("category=integrations");
      render(
        <SettingsCategoryNav
          activeCategory="integrations"
          canManage={false}
          workspaceSlug="acme"
        />,
      );

      window.history.replaceState(null, "", `/w/acme/settings?category=integrations#${anchor}`);
      act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));

      await waitFor(() => {
        expect(replace).not.toHaveBeenCalled();
      });
    },
  );

  it("scrolls to the shared Maintenance section heading for managers", async () => {
    searchParams = new URLSearchParams("category=advanced");
    window.history.replaceState(null, "", "/w/acme/settings?category=advanced#maintenance");
    render(<SettingsCategoryNav activeCategory="advanced" canManage workspaceSlug="acme" />);

    const target = document.createElement("section");
    target.id = "maintenance";
    target.scrollIntoView = vi.fn();
    await act(async () => {
      document.body.appendChild(target);
    });

    await waitFor(() => expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
    expect(document.querySelector('a[href="#maintenance"]')).toHaveAttribute(
      "aria-current",
      "location",
    );
    await act(async () => {
      target.remove();
    });
  });

  it("focuses and scrolls to the real heading when a suspended section mounts", async () => {
    searchParams = new URLSearchParams("category=integrations");
    window.history.replaceState(null, "", "/w/acme/settings?category=integrations#pipeline");
    render(<SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />);

    const target = document.createElement("section");
    target.id = "pipeline";
    target.scrollIntoView = vi.fn();
    target.innerHTML = '<h3 data-settings-heading tabindex="-1">Pipeline</h3>';
    await act(async () => {
      document.body.appendChild(target);
    });

    await waitFor(() => expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
    expect(target.querySelector("h3")).toHaveFocus();
    await act(async () => {
      target.remove();
    });
  });

  it("routes hash-only Open actions to the matching category", async () => {
    render(<SettingsCategoryNav activeCategory="advanced" canManage workspaceSlug="acme" />);

    window.history.replaceState(null, "", "/w/acme/settings?category=advanced#github");
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith("/w/acme/settings?category=integrations#github", {
        scroll: false,
      });
    });
  });

  it("rewrites legacy hashes to their current anchors", async () => {
    searchParams = new URLSearchParams(
      "category=integrations&factory=support&codex_connect=success",
    );
    render(<SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />);

    window.history.replaceState(null, "", "/w/acme/settings?category=integrations#coding-agent");
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(
        "/w/acme/settings?category=integrations&factory=support&codex_connect=success#runtime",
        { scroll: false },
      );
    });
  });

  it("does not navigate when the hash already matches the active category and anchor", async () => {
    window.history.replaceState(null, "", "/w/acme/settings?category=integrations#verify");
    render(<SettingsCategoryNav activeCategory="integrations" canManage workspaceSlug="acme" />);

    await waitFor(() => {
      expect(replace).not.toHaveBeenCalled();
    });
  });
});

describe("pickActiveSettingsSection", () => {
  it("picks the first in-view section in outline order, or none", () => {
    const order = ["github", "repository", "linear"];
    expect(pickActiveSettingsSection(order, (id) => id !== "github")).toBe("repository");
    expect(pickActiveSettingsSection(order, (id) => id === "linear")).toBe("linear");
    expect(pickActiveSettingsSection(order, () => false)).toBeNull();
  });
});

describe("SettingsCategoryNav scroll-spy", () => {
  type Callback = (entries: Array<{ isIntersecting: boolean; target: Element }>) => void;
  let observers: Array<{ callback: Callback; targets: Set<Element> }> = [];

  beforeEach(() => {
    observers = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        targets = new Set<Element>();
        constructor(public callback: Callback) {
          observers.push(this);
        }
        observe(target: Element) {
          this.targets.add(target);
        }
        unobserve(target: Element) {
          this.targets.delete(target);
        }
        disconnect() {
          this.targets.clear();
        }
        takeRecords() {
          return [];
        }
      },
    );
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function report(changes: Record<string, boolean>) {
    const observer = observers.at(-1)!;
    act(() =>
      observer.callback(
        Object.entries(changes).map(([id, isIntersecting]) => ({
          isIntersecting,
          target: document.getElementById(id)!,
        })),
      ),
    );
  }

  function current(container: HTMLElement) {
    const active = container.querySelectorAll('a[aria-current="location"]');
    expect(active.length).toBeLessThanOrEqual(1);
    return active[0]?.getAttribute("href") ?? null;
  }

  const sections = ["github", "repository", "linear"];

  it("hands the highlight off as sections enter and leave the reading band", () => {
    searchParams = new URLSearchParams("category=integrations");
    window.history.replaceState(null, "", "/w/acme/settings?category=integrations");
    const { container } = render(<NavWithSections category="integrations" sections={sections} />);
    expect(observers.at(-1)!.targets.size).toBe(3);

    report({ github: true });
    expect(current(container)).toBe("#github");
    // Two in view: the first in page order stays current.
    report({ repository: true });
    expect(current(container)).toBe("#github");
    // Only the section that left is reported, and the highlight still moves on.
    report({ github: false });
    expect(current(container)).toBe("#repository");
    // Between sections nothing is in the band; keep the last one rather than flicker.
    report({ repository: false });
    expect(current(container)).toBe("#repository");
    report({ linear: true });
    expect(current(container)).toBe("#linear");
  });

  it("highlights a clicked section, then follows the reader's scrolling again", async () => {
    searchParams = new URLSearchParams("category=integrations");
    window.history.replaceState(null, "", "/w/acme/settings?category=integrations");
    const { container } = render(<NavWithSections category="integrations" sections={sections} />);
    report({ github: true });

    window.history.replaceState(null, "", "/w/acme/settings?category=integrations#linear");
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() => expect(current(container)).toBe("#linear"));
    // The jump's own scrolling does not move the highlight off the clicked section.
    report({ github: false, linear: true, repository: true });
    expect(current(container)).toBe("#linear");

    // Reader scrolling releases it, even though the URL still has the hash.
    act(() => window.dispatchEvent(new WheelEvent("wheel")));
    expect(current(container)).toBe("#repository");
    report({ repository: false });
    expect(current(container)).toBe("#linear");
    report({ github: true });
    expect(current(container)).toBe("#github");
  });

  it("keeps a deep-linked section current until a scroll key, not a typed space", async () => {
    searchParams = new URLSearchParams("category=integrations");
    window.history.replaceState(null, "", "/w/acme/settings?category=integrations#repository");
    const { container } = render(<NavWithSections category="integrations" sections={sections} />);
    await waitFor(() => expect(current(container)).toBe("#repository"));
    report({ github: true });
    expect(current(container)).toBe("#repository");

    const input = document.createElement("input");
    document.body.append(input);
    try {
      fireEvent.keyDown(input, { key: " " });
      expect(current(container)).toBe("#repository");
      fireEvent.keyDown(document.body, { key: "PageUp" });
      expect(current(container)).toBe("#github");
    } finally {
      input.remove();
    }
  });
});
