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
import { workspaceSessionDetailPath } from "@/lib/routes";
import { specificationAnswerReceiptSchema } from "@/lib/sessions/specification-contracts";

import type { BotNewSessionCard, BotSessionCard } from "@/lib/bots/message-payload";
import type { BotThreadMessage } from "./bot-thread-contracts";

/**
 * Confirming a card calls the member's own route for the action, exactly as
 * the session page does, with the identities the card carries. The bot never
 * acts: this browser request, with the member's session cookie, is the action.
 * The result is then recorded with `resolve_bot_card` through
 * `POST /api/bots/:botId/cards/:messageId/resolution`. A recording that fails
 * is retried on its own; the action is never sent twice.
 *
 * Text cards send the drafted text exactly as stored on the card and shown to
 * the member: no trimming, rewording or shortening here.
 */

export type BotCardActionResult = {
  outcome: Exclude<BotCardOutcome, "dismissed">;
  /** Null when confirmed; otherwise why it failed, in `resolve_bot_card`'s code format. */
  resultCode: string | null;
  /** A confirmed new-session card: the new session's page, as the route answered it. */
  sessionPath?: string;
};

/** Cards whose Confirm this build can run. */
export type BotActionCard = BotSessionCard | BotNewSessionCard;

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

type PhaseFeedbackAnswer = Partial<SessionPhaseMutationResult> & {
  feedbackBatchId?: unknown;
  revisionJobId?: unknown;
  revisionRunId?: unknown;
  revisionGeneration?: unknown;
  reconciliationRequired?: unknown;
};

/** The receipt the session page requires after sending feedback. */
function isFeedbackReceipt(body: PhaseFeedbackAnswer | null) {
  return (
    body !== null &&
    [body.feedbackBatchId, body.revisionJobId, body.revisionRunId].every(
      (id) => typeof id === "string" && id.length > 0,
    ) &&
    body.revisionGeneration === body.revisionJobId
  );
}

/**
 * Request changes: the session page's reject with feedback, with the card's
 * request id as the feedback submission's idempotency key (a second send with
 * the same text returns the stored receipt; different text is a conflict).
 */
async function requestChanges(card: BotSessionCard) {
  const { artifactId, artifactVersion, reviewRevision, stageId } = card.expected;
  const body = (await postJson(
    `/api/sessions/${encodeURIComponent(card.session.id)}/phase-action`,
    {
      action: "reject",
      artifactId,
      feedbackSubmission: {
        expectedReviewRevision: reviewRevision,
        requestId: card.requestId,
        selectedThreadIds: [],
      },
      feedbackText: card.text,
      stageId,
      version: artifactVersion,
    },
  )) as PhaseFeedbackAnswer | null;
  if (!isFeedbackReceipt(body)) throw new UnconfirmedAnswer();
  // 202: the feedback is saved and its rerun is still being reconciled.
  if (body?.reconciliationRequired === true) return confirmed;
  if (!isPhaseResultFor(body, card.session.id)) throw new UnconfirmedAnswer();
  return confirmed;
}

/**
 * Answer a clarification: the session page's answer form, with the card's
 * request id (a second send of the same answer replays its receipt).
 */
async function answerClarification(card: BotSessionCard) {
  const { artifactId, artifactVersion, clarificationId, reviewRevision } = card.expected;
  const body = await postJson(
    `/api/sessions/${encodeURIComponent(card.session.id)}/specification`,
    {
      answer: card.text,
      artifactId,
      artifactVersion,
      clarificationId,
      requestId: card.requestId,
      reviewRevision,
    },
  );
  const receipt = specificationAnswerReceiptSchema.safeParse(body);
  if (!receipt.success || receipt.data.clarificationId !== clarificationId) {
    throw new UnconfirmedAnswer();
  }
  return confirmed;
}

/**
 * Start a session as the New session dialog would with only a prompt and an
 * optional title: every stage, the factory's (or workspace's) default
 * repository, no Linear issue and no images. A factory with a published
 * definition is named with the digest the card stored, so a definition
 * published since makes the route refuse (`session_options_changed`). The
 * card's request id makes a second send return the same session.
 */
async function createSession(card: BotNewSessionCard): Promise<BotCardActionResult> {
  const pinned = card.expected.scope === "factory";
  const body = (await postJson("/api/sessions", {
    attachmentIds: [],
    ...(pinned
      ? { factoryDefinitionDigest: card.expected.definitionDigest, factoryId: card.factory.id }
      : {}),
    githubRepositoryId: null,
    linearIssueUrl: null,
    promptMd: card.input.prompt,
    requestId: card.requestId,
    title: card.input.title,
    workspaceId: card.workspace.id,
  })) as { canonicalUrl?: unknown; number?: unknown } | null;
  if (
    typeof body?.number !== "number" ||
    body.canonicalUrl !== workspaceSessionDetailPath(card.workspace.slug, body.number)
  ) {
    throw new UnconfirmedAnswer();
  }
  return { ...confirmed, sessionPath: body.canonicalUrl };
}

/** Runs the card's action. Never throws: an unknown answer is `failed` / `unconfirmed`. */
export async function performBotCardAction(
  card: BotActionCard,
  deps: BotCardActionDeps,
): Promise<BotCardActionResult> {
  try {
    if (card.kind === "new_session") return await createSession(card);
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
      case "request_changes":
        return await requestChanges(card);
      case "answer_clarification":
        return await answerClarification(card);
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
  card: BotActionCard,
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

export type BotCardStoredOutcome = {
  outcome: BotCardOutcome;
  resultCode: string | null;
  /** A confirmed new-session card's session page, kept until the outcome is recorded. */
  sessionPath?: string;
  /**
   * The newest message the thread showed when the action finished. Until the
   * outcome is recorded it has no place in the thread, and this says which
   * session events it came after.
   */
  afterSequence?: number;
};

const SESSION_PAGE = /^\/w\/[A-Za-z0-9][A-Za-z0-9_-]*\/sessions\/[0-9]+$/u;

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
      const sessionPath =
        typeof value.sessionPath === "string" && SESSION_PAGE.test(value.sessionPath)
          ? value.sessionPath
          : undefined;
      const afterSequence = Number.isSafeInteger(value.afterSequence)
        ? value.afterSequence
        : undefined;
      return {
        outcome: value.outcome,
        resultCode,
        ...(sessionPath ? { sessionPath } : {}),
        ...(afterSequence === undefined ? {} : { afterSequence }),
      };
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
