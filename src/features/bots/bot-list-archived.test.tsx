// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ArchivedBotsPanel, ArchivedBotsView } from "./bot-list-archived";
import {
  fakeBotSubscription,
  stubAvatarObservers,
  testBotEntry as entry,
  testBotId as id,
} from "./bot-list.fixtures";
import { botUnreadTotal, type BotListEntry } from "./bot-management-contracts";
import { BotUnreadContext } from "./bot-unread-context";
import type { BotUnreadSnapshot } from "./bot-unread-subscription";

const client = vi.hoisted(() => ({ setArchived: vi.fn() }));
vi.mock("./bot-management-client", () => ({ setBotArchivedFromClient: client.setArchived }));

beforeAll(stubAvatarObservers);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const BOTS = [
  entry(1, { name: "Wallie", isDefault: true, status: "active" }),
  entry(2, { name: "Old triage", status: "archived", job: "Triage new issues.\nDaily." }),
  entry(3, { name: "Q3 planning", status: "archived" }),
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
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("ArchivedBotsPanel", () => {
  function setup(snapshot: BotUnreadSnapshot) {
    const source = fakeBotSubscription(snapshot);
    render(
      <BotUnreadContext.Provider value={source.value}>
        <ArchivedBotsPanel workspaceSlug="acme" />
      </BotUnreadContext.Provider>,
    );
    return {
      subscription: source.value,
      publish: (bots: BotListEntry[]) =>
        source.publish({ status: "ready", bots, unread: botUnreadTotal(bots) }),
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
