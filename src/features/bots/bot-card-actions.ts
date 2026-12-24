import {
  archiveSessionFromClient,
  isExhaustedFeedbackReceipt,
  isSessionPhaseMutationResult,
  unarchiveSessionFromClient,
} from "@/features/sessions/client";
import {
  SessionWriteResponseError,
  isUnconfirmedSessionWrite,
} from "@/features/sessions/write-outcome";
import type { SessionPhaseMutationResult } from "@/features/sessions/mutation-contracts";
import type { AgentRunActionResponse, AgentRunCancelResponse } from "@/features/wallie/contracts";
import {
  BOT_CARD_INPUT_LIMITS,
  BOT_CARD_OUTCOMES,
  botCardTextProblem,
  type BotCardOutcome,
  type BotNoteProblem,
} from "@/lib/bots/contracts";
import { workspaceSessionDetailPath } from "@/lib/routes";
import { specificationAnswerReceiptSchema } from "@/lib/sessions/specification-contracts";

import { BOT_CARD_NO_RERUN } from "./bot-card-copy";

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
 * the member, unless the member edited it: then the edited text, checked with
 * `checkBotCardDraft` (line endings normalized, ends trimmed, the card's own
 * limit and character rules), is sent instead and recorded with the outcome
 * as `sentText`, so the thread and the bot's later turns know what really
 * went out. Nothing else rewords or shortens the text.
 */

export type BotCardActionResult = {
  outcome: Exclude<BotCardOutcome, "dismissed">;
  /**
   * Why it failed, in `resolve_bot_card`'s code format. Null when confirmed, except
   * `BOT_CARD_NO_RERUN`: the feedback was saved and the budget refused its rerun.
   */
  resultCode: string | null;
  /** A confirmed new-session card: the new session's page, as the route answered it. */
  sessionPath?: string;
  /** The member's edited text, when that (not the draft) is what the route was sent. */
  sentText?: string;
};

/** Cards whose Confirm this build can run. */
export type BotActionCard = BotSessionCard | BotNewSessionCard;

/**
 * The drafted text a card sends and the member may edit, with its limit in
 * code points: request changes' feedback, a clarification's answer or a new
 * session's prompt. Null for a card without text.
 */
export function botCardDraft(card: BotActionCard): { text: string; limit: number } | null {
  if (card.kind === "new_session")
    return { text: card.input.prompt, limit: BOT_CARD_INPUT_LIMITS.prompt };
  if (card.text === null) return null;
  return {
    text: card.text,
    limit:
      card.action === "answer_clarification"
        ? BOT_CARD_INPUT_LIMITS.answer
        : BOT_CARD_INPUT_LIMITS.feedback,
  };
}

/** Why an edited draft cannot be sent (`internal.bot_card_input_problem`, after trimming). */
export type BotCardDraftProblem = Exclude<BotNoteProblem, "untrimmed">;

export type BotCardDraftCheck =
  /** `text` is what Confirm sends; `edited` is false when it equals the draft. */
  | { ok: true; text: string; edited: boolean }
  | { ok: false; problem: BotCardDraftProblem; limit: number };

/**
 * Checks a member's edit of a card's drafted text by the rules the server
 * applies to the draft and to `sentText`: line endings become `\n` and the
 * ends are trimmed (as the routes trim), then it must not be blank, must fit
 * the card's limit, and must not hold control characters other than newline
 * and tab or invisible formatting characters. Null for a card without text.
 */
export function checkBotCardDraft(card: BotActionCard, value: string): BotCardDraftCheck | null {
  const draft = botCardDraft(card);
  if (!draft) return null;
  const text = value.replace(/\r\n?/gu, "\n").trim();
  const problem = botCardTextProblem(text, draft.limit) as BotCardDraftProblem | null;
  return problem
    ? { ok: false, problem, limit: draft.limit }
    : { ok: true, text, edited: text !== draft.text };
}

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
  executionExhausted?: unknown;
  reconciliationRequired?: unknown;
};

/** The receipt the session page requires for feedback that queued a rerun. */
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
async function requestChanges(card: BotSessionCard, text: string) {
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
      feedbackText: text,
      stageId,
      version: artifactVersion,
    },
  )) as PhaseFeedbackAnswer | null;
  const reconciling = body?.reconciliationRequired === true;
  const savedWithoutRerun = isExhaustedFeedbackReceipt(body);
  if (!savedWithoutRerun && !isFeedbackReceipt(body)) throw new UnconfirmedAnswer();
  // 202: the feedback is saved and the session is still being reconciled.
  if (!reconciling && !isPhaseResultFor(body, card.session.id)) {
    throw new UnconfirmedAnswer();
  }
  return savedWithoutRerun ? { ...confirmed, resultCode: BOT_CARD_NO_RERUN } : confirmed;
}

/**
 * Answer a clarification: the session page's answer form, with the card's
 * request id (a second send of the same answer replays its receipt).
 */
async function answerClarification(card: BotSessionCard, text: string) {
  const { artifactId, artifactVersion, clarificationId, reviewRevision } = card.expected;
  const body = await postJson(
    `/api/sessions/${encodeURIComponent(card.session.id)}/specification`,
    {
      answer: text,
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
async function createSession(
  card: BotNewSessionCard,
  prompt: string,
): Promise<BotCardActionResult> {
  const pinned = card.expected.scope === "factory";
  const body = (await postJson("/api/sessions", {
    attachmentIds: [],
    ...(pinned
      ? { factoryDefinitionDigest: card.expected.definitionDigest, factoryId: card.factory.id }
      : {}),
    githubRepositoryId: null,
    linearIssueUrl: null,
    promptMd: prompt,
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

/**
 * Runs the card's action. Never throws: an unknown answer is `failed` /
 * `unconfirmed`. `editedText`, the member's edit of a text card's draft, is
 * sent instead of the draft; an edit `checkBotCardDraft` refuses sends
 * nothing and fails as `invalid_text` (the card should not offer Confirm).
 */
export async function performBotCardAction(
  card: BotActionCard,
  deps: BotCardActionDeps,
  editedText?: string,
): Promise<BotCardActionResult> {
  let sentText: string | undefined;
  if (editedText !== undefined) {
    const check = checkBotCardDraft(card, editedText);
    if (!check?.ok) return failed("invalid_text");
    if (check.edited) sentText = check.text;
  }
  const result = await runBotCardAction(card, deps, sentText);
  return sentText === undefined ? result : { ...result, sentText };
}

async function runBotCardAction(
  card: BotActionCard,
  deps: BotCardActionDeps,
  sentText: string | undefined,
): Promise<BotCardActionResult> {
  try {
    if (card.kind === "new_session")
      return await createSession(card, sentText ?? card.input.prompt);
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
        return await requestChanges(card, sentText ?? card.text!);
      case "answer_clarification":
        return await answerClarification(card, sentText ?? card.text!);
    }
  } catch (error) {
    if (error instanceof UnconfirmedAnswer) return failed("unconfirmed");
    return failed(botCardResultCode(error));
  }
}

/**
 * How a card ends whose action was started in this browser with no outcome
 * stored (a reload during the request, or another tab's request): `failed` /
 * `unconfirmed`, with the edited text that may have gone out, so the record
 * claims neither that nothing happened nor that the draft was sent. Null when
 * the action was not started.
 */
export function startedBotCardOutcome(
  messageId: string,
  card: BotActionCard,
): BotCardActionResult | null {
  if (!botCardOutcomeStore.started(messageId)) return null;
  const kept = botCardOutcomeStore.startedText(messageId);
  const check = kept === null ? null : checkBotCardDraft(card, kept);
  return check?.ok && check.edited
    ? { ...failed("unconfirmed"), sentText: check.text }
    : failed("unconfirmed");
}

/**
 * Confirm: runs the card's action at most once in this browser. The card is
 * marked as started before the request goes out, so a reload or a second tab
 * that finds the mark without an outcome reports `failed` / `unconfirmed`
 * instead of sending the action again. `editedText` is the member's edit of a
 * text card's draft (see `performBotCardAction`); it is kept with the mark, so
 * that report still says which text may have gone out.
 */
export async function confirmBotCardOnce(
  messageId: string,
  card: BotActionCard,
  deps: BotCardActionDeps,
  editedText?: string,
): Promise<BotCardActionResult> {
  const started = startedBotCardOutcome(messageId, card);
  if (started) return started;
  const check = editedText === undefined ? null : checkBotCardDraft(card, editedText);
  botCardOutcomeStore.start(messageId, check?.ok && check.edited ? check.text : undefined);
  return performBotCardAction(card, deps, editedText);
}

export function botCardResolutionPath(botId: string, messageId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/cards/${encodeURIComponent(messageId)}/resolution`;
}

export type BotCardRecordResult =
  | { ok: true; message: BotThreadMessage }
  /** `conflict`: the card was already resolved differently (another tab); re-read the thread. */
  | { ok: false; error: "conflict" | "unavailable" | "retryable" };

/**
 * Records how the card ended, with the member's edited text when that is what
 * was sent. Safe to repeat: the same outcome, code and text return the stored
 * notice.
 */
export async function recordBotCardResolution(
  botId: string,
  messageId: string,
  outcome: BotCardOutcome,
  resultCode: string | null,
  sentText?: string,
): Promise<BotCardRecordResult> {
  try {
    const response = await fetch(botCardResolutionPath(botId, messageId), {
      body: JSON.stringify({ outcome, resultCode, ...(sentText ? { sentText } : {}) }),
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
  /** The member's edited text that was sent, kept so a retried recording records it too. */
  sentText?: string;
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
      const value = window.localStorage.getItem(`${STORAGE_PREFIX}${messageId}`);
      return value === STARTED || Boolean(value?.startsWith(`${STARTED}\n`));
    } catch {
      return false;
    }
  },
  /** The member's edited text the started action was sending, or null for the draft. */
  startedText(messageId: string): string | null {
    try {
      const value = window.localStorage.getItem(`${STORAGE_PREFIX}${messageId}`);
      return value?.startsWith(`${STARTED}\n`) ? value.slice(STARTED.length + 1) : null;
    } catch {
      return null;
    }
  },
  /** `sentText`: the member's edited text, when that is what the action sends. */
  start(messageId: string, sentText?: string) {
    try {
      window.localStorage.setItem(
        `${STORAGE_PREFIX}${messageId}`,
        sentText === undefined ? STARTED : `${STARTED}\n${sentText}`,
      );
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
      const sentText =
        typeof value.sentText === "string" &&
        botCardTextProblem(value.sentText, BOT_CARD_INPUT_LIMITS.prompt) === null
          ? value.sentText
          : undefined;
      const afterSequence = Number.isSafeInteger(value.afterSequence)
        ? value.afterSequence
        : undefined;
      return {
        outcome: value.outcome,
        resultCode,
        ...(sessionPath ? { sessionPath } : {}),
        ...(sentText ? { sentText } : {}),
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
