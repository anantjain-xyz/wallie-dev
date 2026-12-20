// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import type { BotListEntry } from "./bot-management-contracts";
import { BotSwitcher } from "./bot-switcher";

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  for (const name of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      value: () => false,
    });
  }
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(cleanup);

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const entry = (n: number, patch: Partial<BotListEntry> = {}): BotListEntry => ({
  id: id(n),
  name: `Bot ${n}`,
  isDefault: false,
  status: "active",
  unread: 0,
  lastActivityAt: null,
  job: "",
  look: "classic",
  color: "indigo",
  preview: null,
  hasActiveTurn: false,
  ...patch,
});
const bots: BotListEntry[] = [
  entry(1, { name: "Wallie", isDefault: true, unread: 2 }),
  entry(2, { name: "Research", unread: 5 }),
  entry(3, { name: "Release manager" }),
  entry(4, { name: "Old helper", status: "archived", unread: 7 }),
];

function renderSwitcher(props: Partial<Parameters<typeof BotSwitcher>[0]> = {}) {
  const onNewBot = vi.fn();
  render(
    <OverlayProvider>
      <BotSwitcher
        bots={bots}
        currentBotId={id(2)}
        onNewBot={onNewBot}
        workspaceSlug="acme"
        {...props}
      />
    </OverlayProvider>,
  );
  return { onNewBot, user: userEvent.setup() };
}

describe("BotSwitcher", () => {
  it("counts unread in the other active bots on the trigger, never archived ones", () => {
    renderSwitcher();
    expect(
      screen.getByRole("button", { name: "Your bots, 2 unread in other bots" }),
    ).toBeInTheDocument();
  });

  it("names the trigger plainly when nothing else is unread", () => {
    renderSwitcher({ currentBotId: id(1), bots: [bots[0]!, entry(2)] });
    expect(screen.getByRole("button", { name: "Your bots" })).toBeInTheDocument();
  });

  it("lists active bots with links, unread counts and the current bot marked", async () => {
    const { user } = renderSwitcher();
    await user.click(screen.getByRole("button", { name: /Your bots/ }));
    const menu = await screen.findByRole("menu", { name: "Your bots" });
    const items = within(menu).getAllByRole("menuitem");
    const names = [
      "Wallie (default, 2 unread)",
      "Research (5 unread, current)",
      "Release manager",
      "New bot…",
      "Show archived (1)",
    ];
    expect(items).toHaveLength(names.length);
    names.forEach((name, index) => expect(items[index]).toHaveAccessibleName(name));
    expect(items[0]).toHaveAttribute("href", "/w/acme/wallie");
    expect(items[1]).toHaveAttribute("href", `/w/acme/wallie/${id(2)}`);
    expect(items[1]).toHaveAttribute("aria-current", "page");
    expect(items[0]).not.toHaveAttribute("aria-current");
  });

  it("keeps the menu open while showing and hiding the archived group", async () => {
    const { user } = renderSwitcher();
    await user.click(screen.getByRole("button", { name: /Your bots/ }));
    const toggle = await screen.findByRole("menuitem", { name: "Show archived (1)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    const group = screen.getByRole("group", { name: "Archived bots" });
    const archived = within(group).getByRole("menuitem", {
      name: "Old helper (archived, 7 unread)",
    });
    expect(archived).toHaveAttribute("href", `/w/acme/wallie/${id(4)}`);
    expect(screen.getByRole("menuitem", { name: "Hide archived" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Hide archived" }));
    expect(screen.queryByRole("group", { name: "Archived bots" })).toBeNull();
  });

  it("opens the archived group when the current bot is archived", async () => {
    const { user } = renderSwitcher({ currentBotId: id(4) });
    await user.click(screen.getByRole("button", { name: /Your bots/ }));
    const group = await screen.findByRole("group", { name: "Archived bots" });
    expect(
      within(group).getByRole("menuitem", { name: "Old helper (archived, 7 unread, current)" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("opens the archived group once the current bot is archived", async () => {
    const user = userEvent.setup();
    const props = { currentBotId: id(2), onNewBot: vi.fn(), workspaceSlug: "acme" };
    const { rerender } = render(
      <OverlayProvider>
        <BotSwitcher bots={bots} {...props} />
      </OverlayProvider>,
    );
    rerender(
      <OverlayProvider>
        <BotSwitcher
          bots={bots.map((bot) => (bot.id === id(2) ? { ...bot, status: "archived" } : bot))}
          {...props}
        />
      </OverlayProvider>,
    );
    await user.click(screen.getByRole("button", { name: /Your bots/ }));
    const group = await screen.findByRole("group", { name: "Archived bots" });
    expect(within(group).getByRole("menuitem", { name: /Research/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("hides the archived toggle when nothing is archived", async () => {
    const { user } = renderSwitcher({ bots: bots.slice(0, 3) });
    await user.click(screen.getByRole("button", { name: /Your bots/ }));
    await screen.findByRole("menu", { name: "Your bots" });
    expect(screen.queryByRole("menuitem", { name: /archived/ })).toBeNull();
  });

  it("asks for a new bot and returns focus to the trigger", async () => {
    const { onNewBot, user } = renderSwitcher();
    const trigger = screen.getByRole("button", { name: /Your bots/ });
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "New bot…" }));
    expect(onNewBot).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("shows the count against the cap on New bot at the cap", async () => {
    const full = Array.from({ length: 10 }, (_, index) =>
      entry(index, { id: `00000000-0000-4000-8000-0000000000${10 + index}`, name: `B${index}` }),
    );
    const { user } = renderSwitcher({ bots: full, currentBotId: full[0]!.id });
    await user.click(screen.getByRole("button", { name: /Your bots/ }));
    expect(
      await screen.findByRole("menuitem", { name: /^New bot…\s*10\/10$/ }),
    ).toBeInTheDocument();
  });
});
