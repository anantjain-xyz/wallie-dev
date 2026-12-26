// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  pickActiveSettingsSection,
  SETTINGS_SECTIONS,
  SettingsNav,
} from "@/features/settings/settings-nav";
import { SettingsOutlineProvider } from "@/features/settings/settings-outline";

const replace = vi.fn();
const router = { push: vi.fn(), replace };
let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => router,
  useSearchParams: () => searchParams,
}));

const defaultFactory = "00000000-0000-4000-8000-000000000001";
const factory = "6b1f0c7e-2f4c-4d7e-9d2a-0c5f3b8a1e42";

// jsdom ignores the Tailwind `lg:block` that keeps the outline visible on desktop.
const desktopRail = document.createElement("style");
desktopRail.textContent = ".hidden { display: block !important; }";
document.head.append(desktopRail);

function at(url: string) {
  const parsed = new URL(url, "https://wallie.test");
  searchParams = new URLSearchParams(parsed.search);
  window.history.replaceState(null, "", `${parsed.pathname}${parsed.search}${parsed.hash}`);
}

beforeEach(() => {
  replace.mockClear();
  at("/w/acme/settings");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Nav({ canManage = true, children }: { canManage?: boolean; children?: React.ReactNode }) {
  return (
    <SettingsOutlineProvider items={SETTINGS_SECTIONS}>
      <SettingsNav canManage={canManage} defaultFactoryId={defaultFactory} workspaceSlug="acme" />
      <div id="settings-sections">{children}</div>
    </SettingsOutlineProvider>
  );
}

function NavWithSections({ sections }: { sections: string[] }) {
  return (
    <Nav>
      {sections.map((id) => (
        <section id={id} key={id}>
          <h2 data-settings-heading tabIndex={-1}>
            {id}
          </h2>
        </section>
      ))}
    </Nav>
  );
}

function outline() {
  return within(screen.getByRole("navigation", { name: "Settings sections" }))
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"));
}

describe("SettingsNav outline", () => {
  it("lists only the personal sections, with no category links", () => {
    render(<Nav />);
    expect(outline()).toEqual([
      "#profile",
      "#provider-access",
      "#archived-bots",
      "#slack-account",
      "#connected-clients",
      "#leave-workspace",
    ]);
    expect(screen.queryByRole("navigation", { name: "Settings categories" })).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it("opens the outline from one Jump to a section button below lg", () => {
    render(<Nav />);
    const button = screen.getByRole("button", { name: "Jump to a section" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("focuses and scrolls to the real heading when a suspended section mounts", async () => {
    at("/w/acme/settings#connected-clients");
    render(<Nav />);

    const target = document.createElement("section");
    target.id = "connected-clients";
    target.scrollIntoView = vi.fn();
    target.innerHTML = '<h2 data-settings-heading tabindex="-1">My connected apps</h2>';
    await act(async () => {
      document.getElementById("settings-sections")!.appendChild(target);
    });

    await waitFor(() => expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
    expect(target.querySelector("h2")).toHaveFocus();
    expect(document.querySelector('a[href="#connected-clients"]')).toHaveAttribute(
      "aria-current",
      "location",
    );
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("SettingsNav forwards old Settings links", () => {
  it("stays on Settings for personal anchors", async () => {
    at("/w/acme/settings?provider=codex#provider-access");
    render(<Nav />);
    await waitFor(() => expect(replace).not.toHaveBeenCalled());
  });

  it("drops only the category from an old personal link under a moved category", async () => {
    at("/w/acme/settings?category=integrations&codex_connect=success#provider-access");
    render(<Nav />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        "/w/acme/settings?codex_connect=success#provider-access",
      ),
    );
  });

  it("sends a moved section's hash to its new page", async () => {
    at("/w/acme/settings#members");
    render(<Nav />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/w/acme/workspace/members#members"));
  });

  it("sends a hash that arrives later to its new page", async () => {
    render(<Nav />);
    at("/w/acme/settings#github");
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/w/acme/workspace/integrations#github"),
    );
  });

  it("lets the hash pick the page within an old category", async () => {
    at("/w/acme/settings?category=workspace#oauth-clients");
    render(<Nav />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/w/acme/workspace/access#oauth-clients"),
    );
  });

  it("falls back to the old category's page", async () => {
    at("/w/acme/settings?category=advanced");
    render(<Nav />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/w/acme/workspace/usage"));
  });

  it("sends per-factory sections under Factory, for the link's factory or the default", async () => {
    at(`/w/acme/settings?category=advanced&factory=${factory}#run-history`);
    render(<Nav />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(`/w/acme/policies?factory=${factory}#run-retention`),
    );
    cleanup();
    replace.mockClear();

    at("/w/acme/settings?category=integrations#linear-stage-routing");
    render(<Nav />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        `/w/acme/connectors?factory=${defaultFactory}#linear-stage-routing`,
      ),
    );
  });

  it("sends viewers who cannot open Factory → Policies to a page they can open", async () => {
    at(`/w/acme/settings?category=advanced&factory=${factory}#run-history`);
    render(<Nav canManage={false} />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/w/acme/workspace/usage#usage"));
    cleanup();
    replace.mockClear();

    at("/w/acme/settings?category=integrations#delivery-policy");
    render(<Nav canManage={false} />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(`/w/acme/factory?factory=${defaultFactory}`),
    );
  });
});

describe("pickActiveSettingsSection", () => {
  it("picks the first in-view section in outline order, or none", () => {
    const order = ["profile", "provider-access", "slack-account"];
    expect(pickActiveSettingsSection(order, (id) => id !== "profile")).toBe("provider-access");
    expect(pickActiveSettingsSection(order, (id) => id === "slack-account")).toBe("slack-account");
    expect(pickActiveSettingsSection(order, () => false)).toBeNull();
  });
});

describe("SettingsNav scroll-spy", () => {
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

  const sections = ["profile", "provider-access", "slack-account"];

  it("keeps a deep-linked section current until a scroll key, not a typed space", async () => {
    at("/w/acme/settings#provider-access");
    const { container } = render(<NavWithSections sections={sections} />);
    await waitFor(() => expect(current(container)).toBe("#provider-access"));
    report({ profile: true });
    expect(current(container)).toBe("#provider-access");

    const input = document.createElement("input");
    document.body.append(input);
    try {
      fireEvent.keyDown(input, { key: " " });
      expect(current(container)).toBe("#provider-access");
      fireEvent.keyDown(document.body, { key: "PageUp" });
      expect(current(container)).toBe("#profile");
    } finally {
      input.remove();
    }
    expect(replace).not.toHaveBeenCalled();
  });
});
