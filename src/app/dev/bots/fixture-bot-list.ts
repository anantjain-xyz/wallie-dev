import type { BotListEntry } from "@/features/bots/bot-management-contracts";

const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const at = "2026-12-19T15:00:00.000Z";

export const FIXTURE_BOT_IDS = { wallie: id(1), research: id(2) } as const;

/** A member's bots: the default, active ones with and without unread replies, and two archived. */
export const FIXTURE_BOTS: BotListEntry[] = [
  { id: id(1), name: "Wallie", isDefault: true, status: "active", unread: 3, lastActivityAt: at },
  {
    id: id(2),
    name: "Research",
    isDefault: false,
    status: "active",
    unread: 0,
    lastActivityAt: at,
  },
  {
    id: id(3),
    name: "Release manager for the payments and billing services",
    isDefault: false,
    status: "active",
    unread: 12,
    lastActivityAt: at,
  },
  {
    id: id(4),
    name: "Standup notes",
    isDefault: false,
    status: "active",
    unread: 120,
    lastActivityAt: null,
  },
  {
    id: id(5),
    name: "Old triage",
    isDefault: false,
    status: "archived",
    unread: 0,
    lastActivityAt: at,
  },
  {
    id: id(6),
    name: "Q3 planning",
    isDefault: false,
    status: "archived",
    unread: 4,
    lastActivityAt: at,
  },
];

/** Ten active bots: New bot explains the cap. */
export const FIXTURE_BOTS_AT_CAP: BotListEntry[] = [
  ...FIXTURE_BOTS.filter((bot) => bot.status === "active"),
  ...Array.from({ length: 6 }, (_, index) => ({
    id: id(10 + index),
    name: `Helper ${index + 1}`,
    isDefault: false,
    status: "active" as const,
    unread: 0,
    lastActivityAt: null,
  })),
];
