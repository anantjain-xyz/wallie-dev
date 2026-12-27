import type { BotListEntry } from "@/features/bots/bot-management-contracts";
import type { BotSummary } from "@/features/bots/bot-thread-contracts";

const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const at = "2026-12-19T15:00:00.000Z";

export const FIXTURE_BOT_IDS = { wallie: id(1), research: id(2) } as const;

/** The default bot and a second one, as a thread or a profile names them. */
export const FIXTURE_WALLIE: BotSummary = {
  id: FIXTURE_BOT_IDS.wallie,
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
};
export const FIXTURE_RESEARCH: BotSummary = {
  id: FIXTURE_BOT_IDS.research,
  name: "Research",
  status: "active",
  isDefault: false,
  job: "Find prior art for importer issues and summarise it.",
  look: "scout",
  color: "teal",
};

/**
 * A member's bots: the default, active ones with and without unread replies,
 * one with no messages yet, and two archived; each with a look and colour, most with a job and a
 * preview of the newest message, one working.
 */
export const FIXTURE_BOTS: BotListEntry[] = [
  {
    id: id(1),
    name: "Wallie",
    isDefault: true,
    status: "active",
    unread: 3,
    lastActivityAt: at,
    job: "",
    look: "classic",
    color: "indigo",
    preview: { text: "#147 is waiting for your review: the importer plan v2.", author: "bot" },
    hasActiveTurn: false,
  },
  {
    id: id(2),
    name: "Research",
    isDefault: false,
    status: "active",
    unread: 0,
    lastActivityAt: at,
    job: "Find prior art for importer issues and summarise it.\nLink the sessions it came from.",
    look: "scout",
    color: "teal",
    preview: { text: "Which sessions touched the importer this week?", author: "user" },
    hasActiveTurn: true,
  },
  {
    id: id(3),
    name: "Release manager for the payments and billing services",
    isDefault: false,
    status: "active",
    unread: 12,
    lastActivityAt: at,
    job: "Watch release sessions for payments and billing, and tell me what is blocked.",
    look: "boxy",
    color: "amber",
    preview: {
      text: "Three release sessions are blocked: #201 waits on review, #204 failed its build twice, and #209 has a question about the rollout…",
      author: "bot",
    },
    hasActiveTurn: false,
  },
  {
    id: id(4),
    name: "Standup notes",
    isDefault: false,
    status: "active",
    unread: 120,
    lastActivityAt: "2026-12-19T09:30:00.000Z",
    job: "Collect what each session did yesterday for the morning standup.",
    look: "dot",
    color: "pink",
    preview: { text: "Yesterday: 14 sessions merged, 3 waiting on review.", author: "bot" },
    hasActiveTurn: false,
  },
  {
    id: id(7),
    name: "Changelog",
    isDefault: false,
    status: "active",
    unread: 0,
    lastActivityAt: null,
    job: "",
    look: "classic",
    color: "sky",
    preview: null,
    hasActiveTurn: false,
  },
  {
    id: id(5),
    name: "Old triage",
    isDefault: false,
    status: "archived",
    unread: 0,
    lastActivityAt: at,
    job: "Triage new issues.",
    look: "sparky",
    color: "slate",
    preview: { text: "Done for today.", author: "bot" },
    hasActiveTurn: false,
  },
  {
    id: id(6),
    name: "Q3 planning",
    isDefault: false,
    status: "archived",
    unread: 4,
    lastActivityAt: at,
    job: "",
    look: "visor",
    color: "green",
    preview: { text: "Summarise the Q3 plan sessions.", author: "user" },
    hasActiveTurn: false,
  },
];

const FIXTURE_ACTIVE_BOTS = FIXTURE_BOTS.filter((bot) => bot.status === "active");

/** Ten active bots: New bot explains the cap. */
export const FIXTURE_BOTS_AT_CAP: BotListEntry[] = [
  ...FIXTURE_ACTIVE_BOTS,
  ...Array.from({ length: 10 - FIXTURE_ACTIVE_BOTS.length }, (_, index) => ({
    id: id(10 + index),
    name: `Helper ${index + 1}`,
    isDefault: false,
    status: "active" as const,
    unread: 0,
    lastActivityAt: null,
    job: "",
    look: "classic" as const,
    color: "sky" as const,
    preview: null,
    hasActiveTurn: false,
  })),
];
