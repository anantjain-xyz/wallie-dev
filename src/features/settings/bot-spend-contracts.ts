import { z } from "zod";

import {
  BOT_SPEND_LIMITS,
  type WorkspaceBotSpend,
  type WorkspaceBotSpendLimits,
} from "@/lib/bots/spend-contracts";

/**
 * Workspace → Usage & retention → Bot spending (docs/architecture/bots.md,
 * "Spend"). Client-safe: the endpoint's shapes, its error codes, and the form
 * rules the section shares with the route.
 */

/** `GET /api/workspaces/<id>/bot-spend`: the limits for every member; the spend view for owners and admins only. */
export type WorkspaceBotSpendPayload = {
  limits: WorkspaceBotSpendLimits;
  /** Null unless the viewer is an owner or admin. */
  spend: WorkspaceBotSpend | null;
};

/** `PUT /api/workspaces/<id>/bot-spend` body. `dailyLimitUsd` null removes the dollar limit. */
export type WorkspaceBotSpendUpdate = {
  dailyLimitUsd: number | null;
  dailyModelCalls: number;
  expectedRevision: number;
};

export function workspaceBotSpendApiPath(workspaceId: string) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/bot-spend`;
}

export type WorkspaceBotSpendErrorCode =
  | "not_found"
  | "forbidden"
  | "stale"
  | "invalid_limits"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const WORKSPACE_BOT_SPEND_ERROR_STATUS = {
  not_found: 404,
  forbidden: 403,
  stale: 409,
  invalid_limits: 422,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<WorkspaceBotSpendErrorCode, number>;

/** Reads a failure on the client; anything unrecognised is a server error. */
export function workspaceBotSpendErrorFromResponse(
  status: number,
  body: unknown,
): WorkspaceBotSpendErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && code in WORKSPACE_BOT_SPEND_ERROR_STATUS) return code as WorkspaceBotSpendErrorCode;
  if (status === 401) return "unauthenticated";
  if (status === 429) return "rate_limited";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  return "server";
}

export function workspaceBotSpendErrorCopy(
  code: WorkspaceBotSpendErrorCode,
  action: "load" | "save",
) {
  const verb = action === "load" ? "Couldn’t load the bot spending limits." : "Not saved.";
  switch (code) {
    case "stale":
      return "Not saved: someone else changed the limits. Reload them, then make your change again.";
    case "forbidden":
      return `${verb} Only workspace owners and admins can change the limits.`;
    case "invalid_limits":
      return `${verb} Check the values and try again.`;
    case "workspace_deleting":
      return `${verb} This workspace is being deleted.`;
    case "unauthenticated":
      return `${verb} Your sign-in expired. Reload the page to sign in again.`;
    case "rate_limited":
      return `${verb} You’re going quickly. Wait a moment, then try again.`;
    case "network":
      return `${verb} Check your connection and try again.`;
    case "not_found":
      return `${verb} This workspace isn’t available.`;
    case "invalid_request":
    case "server":
      return `${verb} Something went wrong on our side. Try again.`;
  }
}

export type BotSpendDraft = { dailyLimitUsd: string; dailyModelCalls: string };

export type BotSpendDraftProblem = "limit_usd" | "model_calls";

/** The form's text for stored limits: an empty dollar field means no limit. */
export function botSpendDraftOf(limits: WorkspaceBotSpendLimits): BotSpendDraft {
  return {
    dailyLimitUsd: limits.dailyLimitUsd === null ? "" : limits.dailyLimitUsd.toFixed(2),
    dailyModelCalls: String(limits.dailyModelCalls),
  };
}

/**
 * The values the form would save, or the field that is wrong. Dollars are
 * whole cents from $0.01 to $10,000 (a leading "$" and thousands commas are
 * accepted); model calls a whole number from 1 to 100,000.
 */
export function parseBotSpendDraft(
  draft: BotSpendDraft,
):
  | { ok: true; dailyLimitUsd: number | null; dailyModelCalls: number }
  | { ok: false; problem: BotSpendDraftProblem } {
  const usdText = draft.dailyLimitUsd.trim().replace(/^\$/u, "").replaceAll(",", "");
  let dailyLimitUsd: number | null = null;
  if (usdText !== "") {
    if (!/^\d{1,5}(\.\d{1,2})?$/u.test(usdText)) return { ok: false, problem: "limit_usd" };
    dailyLimitUsd = Math.round(Number(usdText) * 100) / 100;
    if (
      dailyLimitUsd < BOT_SPEND_LIMITS.minDailyLimitUsd ||
      dailyLimitUsd > BOT_SPEND_LIMITS.maxDailyLimitUsd
    )
      return { ok: false, problem: "limit_usd" };
  }
  const callsText = draft.dailyModelCalls.trim().replaceAll(",", "");
  if (!/^\d{1,6}$/u.test(callsText)) return { ok: false, problem: "model_calls" };
  const dailyModelCalls = Number(callsText);
  if (dailyModelCalls < 1 || dailyModelCalls > BOT_SPEND_LIMITS.maxDailyModelCalls)
    return { ok: false, problem: "model_calls" };
  return { ok: true, dailyLimitUsd, dailyModelCalls };
}

export function botSpendDraftProblemCopy(problem: BotSpendDraftProblem) {
  return problem === "limit_usd"
    ? `Enter a dollar amount from $${BOT_SPEND_LIMITS.minDailyLimitUsd.toFixed(2)} to $${BOT_SPEND_LIMITS.maxDailyLimitUsd.toLocaleString("en-US")}, in whole cents, or leave it empty for no limit.`
    : `Enter a whole number of model calls from 1 to ${BOT_SPEND_LIMITS.maxDailyModelCalls.toLocaleString("en-US")}.`;
}

const limitsViewSchema = z
  .object({
    dailyLimitUsd: z.number().positive().nullable(),
    dailyModelCalls: z.number().int().positive(),
    defaultDailyModelCalls: z.number().int().positive(),
    bounds: z.object({
      minDailyLimitUsd: z.number().positive(),
      maxDailyLimitUsd: z.number().positive(),
      maxDailyModelCalls: z.number().int().positive(),
    }),
    revision: z.number().int().nonnegative(),
    updatedAt: z.string().nullable(),
    canManage: z.boolean(),
  })
  .strict();

/** The limits as the route answers them, checked on the client before the form saves from them; null when malformed. */
export function readWorkspaceBotSpendLimits(value: unknown): WorkspaceBotSpendLimits | null {
  const parsed = limitsViewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
