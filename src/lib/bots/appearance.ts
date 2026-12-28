/**
 * A bot's profile (docs/architecture/bots.md, "Several bots"): what it is for
 * (its job), the mascot variant it is drawn as (its look) and its colour.
 * Looks and colours are keys, not pictures or hex values: the UI maps them.
 * They are stored with each bot, so never rename one.
 * `internal.bot_profile_limits()` holds the same lists and numbers, and
 * supabase/tests/bot_profile.sql pins both. Client-safe.
 */

export const BOT_LOOKS = ["classic", "scout", "boxy", "dot", "sparky", "visor"] as const;
export type BotLook = (typeof BOT_LOOKS)[number];

export const BOT_COLORS = [
  "indigo",
  "orange",
  "teal",
  "amber",
  "pink",
  "green",
  "sky",
  "slate",
] as const;
export type BotColor = (typeof BOT_COLORS)[number];

/** The column defaults, and the default bot's fixed look and colour. */
export const DEFAULT_BOT_LOOK: BotLook = "classic";
export const DEFAULT_BOT_COLOR: BotColor = "indigo";

/** The longest job, in code points, after trimming. */
export const BOT_JOB_MAX_CHARACTERS = 600;

/** The longest preview `list_my_bots` returns, in code points, ellipsis included. */
export const BOT_PREVIEW_MAX_CHARACTERS = 140;

const LOOKS: ReadonlySet<string> = new Set(BOT_LOOKS);
const COLORS: ReadonlySet<string> = new Set(BOT_COLORS);

export function isBotLook(value: unknown): value is BotLook {
  return typeof value === "string" && LOOKS.has(value);
}

export function isBotColor(value: unknown): value is BotColor {
  return typeof value === "string" && COLORS.has(value);
}

// White space `internal.normalize_bot_job` trims: JavaScript's \s covers the
// same set as `internal.normalize_bot_name` (ASCII and Unicode spaces, line
// and paragraph separators, BOM), newlines included.
const EDGE_SPACE = /^\s+|\s+$/gu;
// C0 and C1 controls other than newline and tab (`internal.bot_card_input_problem`).
const CONTROL = /[^\P{Cc}\n\t]/u;
// Soft hyphen, zero-width and bidirectional formatting characters, word joiners, BOM.
export const INVISIBLE_CHARACTERS = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;

/** The job as `create_bot` and `set_bot_profile` store it: \n line endings, trimmed. */
export function normalizeBotJob(text: string) {
  return text.replace(/\r\n?/gu, "\n").replace(EDGE_SPACE, "");
}

export type BotJobProblem = "too_long" | "control_characters" | "invisible_characters";

/** Why the RPCs would refuse this job, judged after normalizing; null when it is fine (empty is fine). */
export function botJobProblem(text: string): BotJobProblem | null {
  const job = normalizeBotJob(text);
  if (Array.from(job).length > BOT_JOB_MAX_CHARACTERS) return "too_long";
  if (CONTROL.test(job)) return "control_characters";
  if (INVISIBLE_CHARACTERS.test(job)) return "invisible_characters";
  return null;
}
