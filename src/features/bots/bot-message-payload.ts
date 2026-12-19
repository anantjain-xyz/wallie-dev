import { z } from "zod";

/**
 * The one place the chat reads `bot_messages.payload`. The turn runner owns the
 * shapes; until its shared contract lands this parses them defensively: every
 * field is optional, unknown fields are ignored, and anything unrecognised
 * becomes a generic view instead of an error. Swap this module for the runner's
 * contract when the two meet.
 *
 * Shapes read today:
 * - `tool_step`: `{ tool | name: string, status | outcome: string, summary | args_summary: string }`
 * - `notice`: `{ code: string }`; `openrouter_key_missing` (alias `missing_openrouter_key`)
 *   is the missing-model-key call to action.
 * - `card`: nothing yet; rendered as a generic fallback.
 */

const TEXT_LIMIT = 300;

const text = z
  .string()
  .transform((value) => value.replace(/\s+/gu, " ").trim())
  .transform((value) =>
    Array.from(value).length > TEXT_LIMIT
      ? `${Array.from(value)
          .slice(0, TEXT_LIMIT - 1)
          .join("")}…`
      : value,
  )
  .pipe(z.string().min(1))
  .optional()
  .catch(undefined);

const looseObject = z.record(z.string(), z.unknown()).catch({});

export type BotToolStepStatus = "running" | "succeeded" | "failed" | "unknown";

const TOOL_STATUS: Record<string, BotToolStepStatus> = {
  started: "running",
  running: "running",
  in_progress: "running",
  succeeded: "succeeded",
  success: "succeeded",
  ok: "succeeded",
  completed: "succeeded",
  failed: "failed",
  failure: "failed",
  error: "failed",
  denied: "failed",
};

export type BotToolStep = {
  tool: string | null;
  status: BotToolStepStatus;
  summary: string | null;
};

/** Stable notice codes the chat renders specially; every other code is a generic notice. */
export const BOT_MISSING_MODEL_KEY_CODES: ReadonlySet<string> = new Set([
  "openrouter_key_missing",
  "missing_openrouter_key",
]);

export type BotNotice = {
  code: string | null;
  missingModelKey: boolean;
};

const codeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u)
  .optional()
  .catch(undefined);

export function parseBotToolStep(payload: unknown): BotToolStep {
  const raw = looseObject.parse(payload);
  const tool = text.parse(raw.tool) ?? text.parse(raw.name) ?? null;
  const statusText = text.parse(raw.status) ?? text.parse(raw.outcome);
  const summary = text.parse(raw.summary) ?? text.parse(raw.args_summary) ?? null;
  return {
    tool,
    status: (statusText && TOOL_STATUS[statusText.toLowerCase()]) || "unknown",
    summary,
  };
}

export function isMissingModelKeyCode(code: string | null | undefined) {
  return Boolean(code && BOT_MISSING_MODEL_KEY_CODES.has(code));
}

export function parseBotNotice(payload: unknown): BotNotice {
  const code = codeSchema.parse(looseObject.parse(payload).code) ?? null;
  return { code, missingModelKey: isMissingModelKeyCode(code) };
}
