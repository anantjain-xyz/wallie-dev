// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { BotNav } from "./bot-nav";
import { BotNavList, BotNavView } from "./bot-nav-list";
import { botUnreadTotal, type BotListEntry } from "./bot-management-contracts";
import { BotUnreadContext } from "./bot-unread-context";
import type { BotUnreadSnapshot, BotUnreadSubscription } from "./bot-unread-subscription";

const navigation = vi.hoisted(() => ({ pathname: "/w/acme/wallie" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

beforeAll(() => {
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
  navigation.pathname = "/w/acme/wallie";
});

const TAB = "/w/acme/wallie";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const entry = (n: number, patch: Partial<BotListEntry> = {}): BotListEntry => ({
  id: id(n),
  name: `Bot ${n}`,
  isDefault: false,
  status: "active",
  unread: 0,
  lastActivityAt: "2026-12-19T10:00:00.000Z",
  job: "",
  look: "classic",
  color: "indigo",
  preview: null,
  hasActiveTurn: false,
  ...patch,
});
const BOTS = [
  entry(2, {
    name: "Research",
    lastActivityAt: "2026-12-19T11:00:00.000Z",
    hasActiveTurn: true,
    preview: { text: "Which sessions failed?", author: "user" },
  }),
  entry(1, { name: "Wallie", isDefault: true, unread: 3, lastActivityAt: null }),
  entry(3, { name: "Release manager", unread: 120, preview: { text: "Blocked.", author: "bot" } }),
  entry(4, { name: "Old triage", status: "archived" }),
];

function subscription(snapshot: BotUnreadSnapshot) {
  let current = snapshot;
  const listeners = new Set<() => void>();
  const value: BotUnreadSubscription = {
    workspaceId: "w1",
    workspaceSlug: "acme",
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => current,
    getServerSnapshot: () => current,
    reportVerifiedUnread: vi.fn(),
    refresh: vi.fn(),
    start: () => () => {},
    dispose: vi.fn(),
  };
  return {
    value,
    publish(next: BotUnreadSnapshot) {
      current = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

const ready = (bots: BotListEntry[]): BotUnreadSnapshot => ({
  status: "ready",
  bots,
  unread: botUnreadTotal(bots),
});

const props = {
  href: TAB,
  icon: null,
  linkProps: (href: string) => ({ href, prefetch: false as const }),
};

function withBots(value: BotUnreadSubscription, children: ReactNode) {
  return (
    <OverlayProvider>
      <BotUnreadContext.Provider value={value}>{children}</BotUnreadContext.Provider>
    </OverlayProvider>
  );
}

describe("BotNavView", () => {
  it("lists active bots as links, default first, with counts, a pulse and previews", () => {
    navigation.pathname = `${TAB}/${id(2)}`;
    render(<BotNavView {...props} bots={BOTS} pathname={navigation.pathname} verified />);
    const group = screen.getByRole("group", { name: "Bots" });
    const links = within(group).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "Wallie, 3 unread",
      "Research, working",
      "Release manager, 99+ unread",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      TAB,
      `${TAB}/${id(2)}`,
      `${TAB}/${id(3)}`,
    ]);
    // Only the open bot is current; archived bots are not listed.
    expect(links[1]).toHaveAttribute("aria-current", "page");
    expect(links[0]).not.toHaveAttribute("aria-current");
    expect(screen.queryByText("Old triage")).toBeNull();
    expect(links[1]).toHaveAttribute("aria-description", "Working…");
    expect(links[1]!.querySelector("[data-bot-working]")).not.toBeNull();
    expect(within(links[2]!).getByText("99+")).toBeInTheDocument();
    expect(links[0]).toHaveAttribute("aria-description", "Keeps an eye on your sessions");
    // Hovering a row pokes the avatar inside it.
    expect(links[0]).toHaveAttribute("data-wallie-poke", "");
  });

  it("hides counts and pulses for a list it could not verify", () => {
    render(<BotNavView {...props} bots={BOTS} pathname={TAB} verified={false} />);
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "Wallie",
      "Research",
      "Release manager",
    ]);
    expect(document.querySelector("[data-bot-unread-badge], [data-bot-working]")).toBeNull();
  });

  it("holds the default bot's row before the first list", () => {
    render(<BotNavView {...props} bots={null} pathname={TAB} verified={false} />);
    const link = screen.getByRole("link", { name: "Wallie" });
    expect(link).toHaveAttribute("href", TAB);
    expect(link).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: "New bot" })).toBeNull();
  });
});

describe("BotNavList", () => {
  it("follows the shared list, keeps the last one while a re-read is pending, and offers New bot", async () => {
    const source = subscription({ status: "loading", bots: null, unread: null });
    render(withBots(source.value, <BotNavList {...props} />));
    expect(screen.getAllByRole("link")).toHaveLength(1);

    source.publish(ready(BOTS));
    expect(screen.getAllByRole("link")).toHaveLength(3);

    // A turn ends and a new bot appears: the rows follow the list.
    source.publish(
      ready([
        ...BOTS.map((bot) => ({ ...bot, hasActiveTurn: false })),
        entry(5, { name: "Standup", lastActivityAt: "2026-12-20T10:00:00.000Z" }),
      ]),
    );
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual([
      "Wallie, 3 unread",
      "Standup",
      "Research",
      "Release manager, 99+ unread",
    ]);

    source.publish({ status: "loading", bots: null, unread: null });
    expect(screen.getAllByRole("link")).toHaveLength(4);
    expect(screen.getByRole("link", { name: "Wallie" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "New bot" }));
    expect(await screen.findByRole("dialog", {}, { timeout: 5_000 })).toBeInTheDocument();
  });

  it("drops the kept list when a read finds no bots, and does not bring it back", () => {
    const source = subscription(ready(BOTS));
    render(withBots(source.value, <BotNavList {...props} />));
    expect(screen.getAllByRole("link")).toHaveLength(3);

    // The member was removed from the workspace's bots while the page stayed open.
    source.publish({ status: "none", bots: null, unread: null });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Wallie" })).toHaveAttribute("href", TAB);
    expect(screen.queryByRole("link", { name: "Research" })).toBeNull();

    // A later re-read in progress shows nothing they can no longer open.
    source.publish({ status: "loading", bots: null, unread: null });
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("shows only the default row for a member with no bot yet", () => {
    const source = subscription({ status: "none", bots: null, unread: null });
    render(withBots(source.value, <BotNavList {...props} />));
    expect(screen.getByRole("link", { name: "Wallie" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("Keeps an eye on your sessions")).toBeInTheDocument();
  });
});

describe("BotNav", () => {
  it("renders the default row at once, then loads the list", async () => {
    const source = subscription(ready(BOTS));
    render(withBots(source.value, <BotNav {...props} />));
    expect(screen.getByRole("link", { name: "Wallie" })).toHaveAttribute("href", TAB);
    expect(await screen.findByRole("link", { name: "Research, working" })).toBeInTheDocument();
  });
});

describe("the default bot's shortcut", () => {
  const keys = ["G", "W"] as const;
  const keycaps = () =>
    Array.from(screen.getByRole("group", { name: "Bots" }).querySelectorAll("kbd")).map(
      (key) => key.textContent,
    );

  it("reads the chord after the default row's preview only, with no keycaps on the heading", () => {
    render(<BotNavView {...props} bots={BOTS} pathname={TAB} chord={keys} verified />);
    expect(keycaps()).toEqual([]);
    const links = screen.getAllByRole("link");
    expect(links[0]).toHaveAttribute(
      "aria-description",
      "Keeps an eye on your sessions. Shortcut: G then W",
    );
    // Other bots keep their preview alone.
    expect(links[1]).toHaveAttribute("aria-description", "Working…");
    expect(links[2]).toHaveAttribute("aria-description", "Blocked.");
  });

  it("ends a preview that already closes a sentence without a second stop", () => {
    const bots = [
      entry(1, { isDefault: true, name: "Wallie", preview: { text: "Done.", author: "bot" } }),
    ];
    render(<BotNavView {...props} bots={bots} pathname={TAB} chord={keys} verified />);
    expect(screen.getByRole("link")).toHaveAttribute(
      "aria-description",
      "Done. Shortcut: G then W",
    );
  });

  it("reads the chord on the row held before the first list", () => {
    render(<BotNavView {...props} bots={null} pathname={TAB} chord={keys} verified={false} />);
    expect(screen.getByRole("link", { name: "Wallie" })).toHaveAttribute(
      "aria-description",
      "Shortcut: G then W",
    );
  });

  it("reads it once the list replaces the shell's placeholder", async () => {
    const source = subscription({ status: "loading", bots: null, unread: null });
    render(withBots(source.value, <BotNav {...props} chord={keys} />));
    // The placeholder ships with every route, so it stays as it was.
    expect(keycaps()).toEqual([]);
    expect(screen.getByRole("link", { name: "Wallie" })).not.toHaveAttribute("aria-description");
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Wallie" })).toHaveAttribute(
        "aria-description",
        "Shortcut: G then W",
      ),
    );
    expect(keycaps()).toEqual([]);
  });

  it("adds nothing while shortcuts are off", () => {
    render(<BotNavView {...props} bots={BOTS} chord={false} pathname={TAB} verified />);
    expect(keycaps()).toEqual([]);
    expect(screen.getAllByRole("link")[0]).toHaveAttribute(
      "aria-description",
      "Keeps an eye on your sessions",
    );
  });

  it("adds nothing without keys", () => {
    render(<BotNavView {...props} bots={BOTS} pathname={TAB} verified />);
    expect(keycaps()).toEqual([]);
    expect(screen.getAllByRole("link")[0]).toHaveAttribute(
      "aria-description",
      "Keeps an eye on your sessions",
    );
  });
});
