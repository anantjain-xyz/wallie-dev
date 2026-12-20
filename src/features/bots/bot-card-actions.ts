import {
  archiveSessionFromClient,
  isSessionPhaseMutationResult,
  unarchiveSessionFromClient,
} from "@/features/sessions/client";
import {
  SessionWriteResponseError,
  isUnconfirmedSessionWrite,
} from "@/features/sessions/write-outcome";
import type { SessionPhaseMutationResult } from "@/features/sessions/mutation-contracts";
import type { AgentRunActionResponse, AgentRunCancelResponse } from "@/features/wallie/contracts";
import { BOT_CARD_OUTCOMES, type BotCardOutcome } from "@/lib/bots/contracts";

import type { BotSessionCard } from "./bot-message-payload";
import type { BotThreadMessage } from "./bot-thread-contracts";

/**
 * Confirming a card calls the member's own route for the action, exactly as
 * the session page does, with the identities the card carries. The bot never
 * acts: this browser request, with the member's session cookie, is the action.
 * The result is then recorded with `resolve_bot_card` through
 * `POST /api/bots/:botId/cards/:messageId/resolution`. A recording that fails
 * is retried on its own; the action is never sent twice.
 */

export type BotCardActionResult = {
  outcome: Exclude<BotCardOutcome, "dismissed">;
  /** Null when confirmed; otherwise why it failed, in `resolve_bot_card`'s code format. */
  resultCode: string | null;
};

export type BotLatestRun = { id: string; status: string };

export type BotCardActionDeps = {
  /**
   * The session's newest run, read through RLS. The retry route does not
   * check that the failed run is still the latest one, so the card checks
   * first and refuses when the session moved on.
   */
  latestRun: (sessionId: string) => Promise<BotLatestRun | null>;
};

const RESULT_CODE = /^[a-z][a-z0-9_]{0,63}$/u;

/** A route's error code in `resolve_bot_card`'s format, or a status-based fallback. */
export function botCardResultCode(error: unknown): string {
  if (isUnconfirmedSessionWrite(error)) return "unconfirmed";
  const { status, code } = error as SessionWriteResponseError;
  const normalized = code?.toLowerCase().replace(/[^a-z0-9_]/gu, "_");
  if (normalized && RESULT_CODE.test(normalized)) return normalized;
  switch (status) {
    case 401:
      return "unauthenticated";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "stale";
    case 429:
      return "rate_limited";
    default:
      return "rejected";
  }
}

async function postJson(path: string, body: Record<string, unknown>) {
  const response = await fetch(path, {
    body: JSON.stringify(body),
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = (payload ?? {}) as { code?: unknown; reason?: unknown };
    const code =
      typeof record.reason === "string"
        ? record.reason
        : typeof record.code === "string"
          ? record.code
          : undefined;
    throw new SessionWriteResponseError(response.status, code);
  }
  return payload;
}

function isPhaseResultFor(body: unknown, sessionId: string) {
  const result = body as Partial<SessionPhaseMutationResult> | null;
  return isSessionPhaseMutationResult(result) && result.id === sessionId ? result : null;
}

/** The answer did not prove the action happened: report it unconfirmed, never retry it. */
class UnconfirmedAnswer extends Error {}

const confirmed: BotCardActionResult = { outcome: "confirmed", resultCode: null };
const failed = (resultCode: string): BotCardActionResult => ({ outcome: "failed", resultCode });

async function approve(card: BotSessionCard) {
  const { artifactId, artifactVersion, reviewRevision, stageId } = card.expected;
  const body = await postJson(`/api/sessions/${encodeURIComponent(card.session.id)}/phase-action`, {
    action: "approve",
    artifactId,
    expectedReviewRevision: reviewRevision,
    stageId,
    version: artifactVersion,
  });
  const result = isPhaseResultFor(body, card.session.id);
  if (!result) throw new UnconfirmedAnswer();
  // The same check the session page makes: the reviewed stage is approved or passed.
  if (result.phaseStatus !== "approved" && result.currentStageId === stageId) {
    throw new UnconfirmedAnswer();
  }
  return confirmed;
}

async function retry(card: BotSessionCard, deps: BotCardActionDeps) {
  const runId = card.expected.runId!;
  let latest: BotLatestRun | null;
  try {
    latest = await deps.latestRun(card.session.id);
  } catch {
    return failed("check_failed");
  }
  if (!latest || latest.id !== runId || !["error", "canceled"].includes(latest.status)) {
    return failed("stale");
  }
  const body = (await postJson(`/api/agent-runs/${encodeURIComponent(runId)}/retry`, {
    workspaceId: card.session.workspaceId,
  })) as Partial<AgentRunActionResponse> | null;
  if (!body || typeof body.created !== "boolean") throw new UnconfirmedAnswer();
  // The route answers with the active run instead of queueing a second one.
  if (!body.created || !body.run) return failed("run_active");
  return confirmed;
}

async function cancel(card: BotSessionCard) {
  const runId = card.expected.runId!;
  if (card.expected.cancelVia === "session") {
    const body = await postJson(`/api/sessions/${encodeURIComponent(card.session.id)}/cancel`, {
      expectedRunId: runId,
      requestId: card.requestId,
    });
    if (!isPhaseResultFor(body, card.session.id)) throw new UnconfirmedAnswer();
    return confirmed;
  }
  // A re-run queued after a rejection is only stoppable through the run route.
  const body = (await postJson(`/api/agent-runs/${encodeURIComponent(runId)}/cancel`, {
    workspaceId: card.session.workspaceId,
  })) as Partial<AgentRunCancelResponse> | null;
  if (!body || typeof body.canceled !== "boolean" || body.run?.id !== runId) {
    throw new UnconfirmedAnswer();
  }
  return body.canceled ? confirmed : failed("already_finished");
}

async function archive(card: BotSessionCard) {
  const result = await archiveSessionFromClient({ sessionId: card.session.id });
  return result.archivedAt ? confirmed : failed("stale");
}

async function unarchive(card: BotSessionCard) {
  // A different archive time leaves the session archived and answers 200.
  const result = await unarchiveSessionFromClient({
    expectedArchivedAt: card.expected.archivedAt!,
    sessionId: card.session.id,
  });
  return result.archivedAt === null ? confirmed : failed("stale");
}

/** Runs the card's action. Never throws: an unknown answer is `failed` / `unconfirmed`. */
export async function performBotCardAction(
  card: BotSessionCard,
  deps: BotCardActionDeps,
): Promise<BotCardActionResult> {
  try {
    switch (card.action) {
      case "approve":
        return await approve(card);
      case "retry":
        return await retry(card, deps);
      case "cancel":
        return await cancel(card);
      case "archive":
        return await archive(card);
      case "unarchive":
        return await unarchive(card);
    }
  } catch (error) {
    if (error instanceof UnconfirmedAnswer) return failed("unconfirmed");
    return failed(botCardResultCode(error));
  }
}

/**
 * Confirm: runs the card's action at most once in this browser. The card is
 * marked as started before the request goes out, so a reload or a second tab
 * that finds the mark without an outcome reports `failed` / `unconfirmed`
 * instead of sending the action again.
 */
export async function confirmBotCardOnce(
  messageId: string,
  card: BotSessionCard,
  deps: BotCardActionDeps,
): Promise<BotCardActionResult> {
  if (botCardOutcomeStore.started(messageId)) return failed("unconfirmed");
  botCardOutcomeStore.start(messageId);
  return performBotCardAction(card, deps);
}

export function botCardResolutionPath(botId: string, messageId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/cards/${encodeURIComponent(messageId)}/resolution`;
}

export type BotCardRecordResult =
  | { ok: true; message: BotThreadMessage }
  /** `conflict`: the card was already resolved differently (another tab); re-read the thread. */
  | { ok: false; error: "conflict" | "unavailable" | "retryable" };

/** Records how the card ended. Safe to repeat: the same outcome returns the stored notice. */
export async function recordBotCardResolution(
  botId: string,
  messageId: string,
  outcome: BotCardOutcome,
  resultCode: string | null,
): Promise<BotCardRecordResult> {
  try {
    const response = await fetch(botCardResolutionPath(botId, messageId), {
      body: JSON.stringify({ outcome, resultCode }),
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    const body = (await response.json().catch(() => null)) as {
      code?: string;
      message?: BotThreadMessage;
    } | null;
    if (response.ok && body?.message) return { ok: true, message: body.message };
    if (body?.code === "already_resolved") return { ok: false, error: "conflict" };
    if (response.status === 404 || body?.code === "archived") {
      return { ok: false, error: "unavailable" };
    }
    return { ok: false, error: "retryable" };
  } catch {
    return { ok: false, error: "retryable" };
  }
}

export type BotCardStoredOutcome = { outcome: BotCardOutcome; resultCode: string | null };

const STORAGE_PREFIX = "wallie.bot-card-outcome:";
const STARTED = "started";

/**
 * Keeps an action's outcome until it is recorded, so a reload retries only the
 * recording, and a mark that the action was started, so an action whose answer
 * this browser never saw is not sent again. Best effort: storage can be
 * unavailable.
 */
export const botCardOutcomeStore = {
  /** The action's request went out (or is about to) and no outcome is stored yet. */
  started(messageId: string): boolean {
    try {
      return window.localStorage.getItem(`${STORAGE_PREFIX}${messageId}`) === STARTED;
    } catch {
      return false;
    }
  },
  start(messageId: string) {
    try {
      window.localStorage.setItem(`${STORAGE_PREFIX}${messageId}`, STARTED);
    } catch {
      // The in-memory state still prevents a second action in this tab.
    }
  },
  read(messageId: string): BotCardStoredOutcome | null {
    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${messageId}`);
      if (!raw) return null;
      const value = JSON.parse(raw) as Partial<BotCardStoredOutcome>;
      if (!value.outcome || !(BOT_CARD_OUTCOMES as readonly string[]).includes(value.outcome)) {
        return null;
      }
      const resultCode =
        typeof value.resultCode === "string" && RESULT_CODE.test(value.resultCode)
          ? value.resultCode
          : null;
      return { outcome: value.outcome, resultCode };
    } catch {
      return null;
    }
  },
  write(messageId: string, result: BotCardStoredOutcome) {
    try {
      window.localStorage.setItem(`${STORAGE_PREFIX}${messageId}`, JSON.stringify(result));
    } catch {
      // The in-memory state still prevents a second action in this tab.
    }
  },
  clear(messageId: string) {
    try {
      window.localStorage.removeItem(`${STORAGE_PREFIX}${messageId}`);
    } catch {
      // Nothing to clean up.
    }
  },
};
