import { z } from "zod";

import { BOT_RUN_FAILURE_REASONS, BOT_SESSION_EVENTS } from "./contracts";

/**
 * Briefs (docs/architecture/bots.md, "Briefs"): when a session needs the
 * member, their default bot reads the session and writes a short brief next to
 * the session-event notice. Client-safe: limits, the events that get a brief,
 * and the shapes `begin_bot_turn` returns and the brief message stores.
 */

export const BOT_BRIEF_LIMITS = {
  /**
   * Brief turns one bot may queue in any rolling 24 hours; past it the notice
   * still arrives and no turn is queued. `internal.bot_brief_limits()`; pgTAP
   * and `brief-contracts.test.ts` pin both.
   */
  perBotRollingDay: 20,
  /** Read tool calls in one brief (a member turn may make 8). */
  maxToolSteps: 4,
  /** Characters of a stored brief; the prompt asks for at most 120 words. */
  maxBriefChars: 1_500,
  /** Words the prompt asks for at most. */
  maxBriefWords: 120,
} as const;

/**
 * The session events that get a brief: each leaves the member a decision.
 * `session_done` does not: nothing waits on the member. Mirrors
 * `internal.bot_brief_events()`.
 */
export const BOT_BRIEF_EVENTS = ["review_ready", "clarification_asked", "run_failed"] as const;
export type BotBriefEvent = (typeof BOT_BRIEF_EVENTS)[number];

const SESSION_PATH = /^\/w\/[A-Za-z0-9][A-Za-z0-9_-]*\/sessions\/-?[0-9]+$/u;
const id = z.string().uuid();
const shortText = z.string().max(400);

/**
 * `begin_bot_turn`'s `brief`: the session-event notice a brief turn answers,
 * copied from the notice row. Every field is untrusted data for the prompt.
 */
export const botTurnBriefSchema = z.object({
  notice_message_id: id,
  notice_sequence: z.number().int().positive(),
  /** The notice's sentence, written in SQL from database values. */
  notice: z.string().max(2_000),
  event: z.enum(BOT_SESSION_EVENTS),
  session: z.object({
    id,
    number: z.number().int().safe(),
    title: shortText,
    path: z.string().regex(SESSION_PATH),
  }),
  stage: z
    .object({ slug: shortText.optional(), name: shortText.optional() })
    .passthrough()
    .optional(),
  artifact: z.object({ version: z.number().int().positive() }).passthrough().optional(),
  reason: z.enum(BOT_RUN_FAILURE_REASONS).optional(),
});
export type BotTurnBrief = z.infer<typeof botTurnBriefSchema>;

/**
 * What a brief message stores in `payload.brief`, so the chat can label it and
 * later turns can tell it was a brief: the notice it answers, the event and the
 * session reference. Never the brief's own text.
 */
export type BotBriefMark = {
  notice_message_id: string;
  event: BotBriefEvent | (typeof BOT_SESSION_EVENTS)[number];
  session: { id: string; number: number; title: string; path: string };
};

export function botBriefMark(brief: BotTurnBrief): BotBriefMark {
  return {
    notice_message_id: brief.notice_message_id,
    event: brief.event,
    session: {
      id: brief.session.id,
      number: brief.session.number,
      title: brief.session.title,
      path: brief.session.path,
    },
  };
}
