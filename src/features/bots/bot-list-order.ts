import type { BotListEntry } from "./bot-management-contracts";
import { formatBotUnreadCount } from "./bot-unread";

const activity = (bot: BotListEntry) => Date.parse(bot.lastActivityAt ?? "") || 0;

/**
 * The sidebar's bots: active ones only, the default first, then the most
 * recently active (a bot with no messages last), then by name.
 */
export function sidebarBots(bots: readonly BotListEntry[]): BotListEntry[] {
  return bots
    .filter((bot) => bot.status === "active")
    .sort(
      (a, b) =>
        Number(b.isDefault) - Number(a.isDefault) ||
        activity(b) - activity(a) ||
        a.name.localeCompare(b.name),
    );
}

/** Settings' archived bots, the most recently active first. */
export function archivedBots(bots: readonly BotListEntry[]): BotListEntry[] {
  return bots
    .filter((bot) => bot.status === "archived")
    .sort((a, b) => activity(b) - activity(a) || a.name.localeCompare(b.name));
}

/**
 * Which bot a path shows, given the Wallie tab's path: `"default"` on the tab
 * itself, the bot id on `<tab>/<botId>`, null anywhere else.
 */
export function currentBotKey(pathname: string, tabHref: string): string | null {
  if (pathname === tabHref) return "default";
  if (!pathname.startsWith(`${tabHref}/`)) return null;
  const [segment] = pathname.slice(tabHref.length + 1).split("/");
  try {
    return segment ? decodeURIComponent(segment) : null;
  } catch {
    return null;
  }
}

export function isCurrentBot(bot: Pick<BotListEntry, "id" | "isDefault">, key: string | null) {
  return key === (bot.isDefault ? "default" : bot.id) || key === bot.id;
}

/**
 * The row's second line, as in a messaging app: "Working…" while a turn
 * runs, else the newest message ("You: " for the member's own), else the
 * first line of the bot's job.
 */
export function botPreviewLine(bot: BotListEntry, verified = true) {
  if (verified && bot.hasActiveTurn) return "Working…";
  if (bot.preview) return `${bot.preview.author === "user" ? "You: " : ""}${bot.preview.text}`;
  return bot.job.split("\n")[0]?.trim() || "No messages yet";
}

/** The row's accessible name: the bot, then what the count or pulse shows. */
export function botRowLabel(bot: BotListEntry, verified = true) {
  if (!verified) return bot.name;
  if (bot.hasActiveTurn) return `${bot.name}, working`;
  return bot.unread > 0 ? `${bot.name}, ${formatBotUnreadCount(bot.unread)} unread` : bot.name;
}
