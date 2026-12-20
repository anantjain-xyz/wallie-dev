// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ArchivedBotsPanel, ArchivedBotsView } from "./bot-list-archived";
import { botUnreadTotal, type BotListEntry } from "./bot-management-contracts";
import { BotUnreadContext } from "./bot-unread-context";
import type { BotUnreadSnapshot, BotUnreadSubscription } from "./bot-unread-subscription";

const client = vi.hoisted(() => ({ setArchived: vi.fn() }));
vi.mock("./bot-management-client", () => ({ setBotArchivedFromClient: client.setArchived }));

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
  vi.clearAllMocks();
});

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const entry = (n: number, patch: Partial<BotListEntry> = {}): BotListEntry => ({
  id: id(n),
  name: `Bot ${n}`,
  isDefault: false,
  status: "archived",
  unread: 0,
  lastActivityAt: null,
  job: "",
  look: "classic",
  color: "indigo",
  preview: null,
  hasActiveTurn: false,
  ...patch,
});
const BOTS = [
  entry(1, { name: "Wallie", isDefault: true, status: "active" }),
  entry(2, { name: "Old triage", job: "Triage new issues.\nDaily." }),
  entry(3, { name: "Q3 planning" }),
];

describe("ArchivedBotsView", () => {
  it("lists archived bots asleep, with their job, View and Unarchive", () => {
    render(<ArchivedBotsView bots={BOTS} onUnarchive={vi.fn()} workspaceSlug="acme" />);
    const list = screen.getByRole("list", { name: "Archived bots" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Triage new issues.")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Archived")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Old triage" })).toHaveAttribute(
      "href",
      `/w/acme/wallie/${id(2)}`,
    );
    expect(screen.getByRole("button", { name: "Unarchive Q3 planning" })).toBeEnabled();
  });

  it("says so when there are none, while loading, and when the list failed", () => {
    const view = render(
      <ArchivedBotsView bots={[BOTS[0]!]} onUnarchive={vi.fn()} workspaceSlug="acme" />,
    );
    expect(screen.getByText("No archived bots.")).toBeInTheDocument();
    view.rerender(<ArchivedBotsView bots={null} onUnarchive={vi.fn()} workspaceSlug="acme" />);
    expect(screen.getByText("Loading archived bots…")).toBeInTheDocument();
    const retry = vi.fn();
    view.rerender(
      <ArchivedBotsView
        bots={null}
        failed
        onRetry={retry}
        onUnarchive={vi.fn()}
        workspaceSlug="acme"
      />,
    );
    expect(screen.getByText("Couldn’t load your bots.")).toBeInTheDocument();
  });
});

describe("ArchivedBotsPanel", () => {
  function setup(snapshot: BotUnreadSnapshot) {
    let current = snapshot;
    const listeners = new Set<() => void>();
    const subscription: BotUnreadSubscription = {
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
    render(
      <BotUnreadContext.Provider value={subscription}>
        <ArchivedBotsPanel workspaceSlug="acme" />
      </BotUnreadContext.Provider>,
    );
    return {
      subscription,
      publish(bots: BotListEntry[]) {
        current = { status: "ready", bots, unread: botUnreadTotal(bots) };
        act(() => listeners.forEach((listener) => listener()));
      },
    };
  }

  it("unarchives a bot, hides it at once and reads the shared list again", async () => {
    client.setArchived.mockResolvedValue({ ok: true, value: "active" });
    const { subscription, publish } = setup({ status: "ready", bots: BOTS, unread: 0 });
    await userEvent.click(screen.getByRole("button", { name: "Unarchive Old triage" }));
    expect(client.setArchived).toHaveBeenCalledWith(id(2), false);
    expect(screen.queryByText("Old triage")).toBeNull();
    expect(subscription.refresh).toHaveBeenCalledOnce();

    // The list read again shows it active; archived again later, it is listed again.
    publish(BOTS.map((bot) => (bot.id === id(2) ? { ...bot, status: "active" } : bot)));
    publish(BOTS);
    expect(screen.getByText("Old triage")).toBeInTheDocument();
  });

  it("explains a refusal, such as the active cap, on the bot's row", async () => {
    client.setArchived.mockResolvedValue({ ok: false, error: "limit_reached" });
    setup({ status: "ready", bots: BOTS, unread: 0 });
    await userEvent.click(screen.getByRole("button", { name: "Unarchive Q3 planning" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You can have at most 10 active bots in a workspace. Archive one first.",
    );
    expect(screen.getByText("Q3 planning")).toBeInTheDocument();
  });
});
