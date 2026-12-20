import { describe, expect, it } from "vitest";

import {
  archivedBots,
  botPreviewLine,
  botRowLabel,
  currentBotKey,
  isCurrentBot,
  sidebarBots,
} from "./bot-list-order";
import type { BotListEntry } from "./bot-management-contracts";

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

describe("sidebarBots", () => {
  it("lists active bots, the default first, then the most recently active, never-used last", () => {
    const bots = [
      entry(1, { name: "Quiet" }),
      entry(2, { name: "Older", lastActivityAt: "2026-12-18T10:00:00.000Z" }),
      entry(3, {
        name: "Archived",
        status: "archived",
        lastActivityAt: "2026-12-20T10:00:00.000Z",
      }),
      entry(4, { name: "Newer", lastActivityAt: "2026-12-19T10:00:00.000Z" }),
      entry(5, { name: "Wallie", isDefault: true }),
      entry(6, { name: "Also quiet" }),
    ];
    expect(sidebarBots(bots).map(({ name }) => name)).toEqual([
      "Wallie",
      "Newer",
      "Older",
      "Also quiet",
      "Quiet",
    ]);
    expect(archivedBots(bots).map(({ name }) => name)).toEqual(["Archived"]);
  });
});

describe("currentBotKey", () => {
  const tab = "/w/acme/wallie";
  it("names the default bot on the tab, a bot under it, and nothing elsewhere", () => {
    expect(currentBotKey(tab, tab)).toBe("default");
    expect(currentBotKey(`${tab}/${id(2)}`, tab)).toBe(id(2));
    expect(currentBotKey(`${tab}/${id(2)}/more`, tab)).toBe(id(2));
    expect(currentBotKey("/w/acme/walliex", tab)).toBeNull();
    expect(currentBotKey("/w/acme/sessions", tab)).toBeNull();
    expect(currentBotKey(`${tab}/%E0%A4%A`, tab)).toBeNull();
  });

  it("marks the default bot on the tab and on its own id, another bot on its id", () => {
    const wallie = entry(1, { isDefault: true });
    const other = entry(2);
    expect(isCurrentBot(wallie, "default")).toBe(true);
    expect(isCurrentBot(wallie, id(1))).toBe(true);
    expect(isCurrentBot(other, "default")).toBe(false);
    expect(isCurrentBot(other, id(2))).toBe(true);
    expect(isCurrentBot(other, null)).toBe(false);
  });
});

describe("botPreviewLine and botRowLabel", () => {
  it("shows Working while a turn runs, else the newest message, else the job's first line", () => {
    const preview = { text: "Which sessions failed?", author: "user" as const };
    expect(botPreviewLine(entry(1, { hasActiveTurn: true, preview }))).toBe("Working…");
    expect(botPreviewLine(entry(1, { preview }))).toBe("You: Which sessions failed?");
    expect(botPreviewLine(entry(1, { preview: { text: "Two failed.", author: "bot" } }))).toBe(
      "Two failed.",
    );
    expect(botPreviewLine(entry(1, { job: "  Watch releases.\nAnd more." }))).toBe(
      "Watch releases.",
    );
    expect(botPreviewLine(entry(1))).toBe("No messages yet");
    // An unverified list does not claim the bot is still working.
    expect(botPreviewLine(entry(1, { hasActiveTurn: true, preview }), false)).toBe(
      "You: Which sessions failed?",
    );
  });

  it("names the row with what its count or pulse shows", () => {
    expect(botRowLabel(entry(1, { name: "Research", hasActiveTurn: true, unread: 2 }))).toBe(
      "Research, working",
    );
    expect(botRowLabel(entry(1, { name: "Research", unread: 120 }))).toBe("Research, 99+ unread");
    expect(botRowLabel(entry(1, { name: "Research" }))).toBe("Research");
    expect(botRowLabel(entry(1, { name: "Research", unread: 3 }), false)).toBe("Research");
  });
});
