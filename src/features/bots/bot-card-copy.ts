import type { BotSessionCardAction } from "@/lib/bots/contracts";

import type { BotNewSessionCard, BotSessionCard } from "@/lib/bots/message-payload";

type CardAction = BotSessionCardAction | "create_session";
type ActionCard = BotSessionCard | BotNewSessionCard;

/** Result code of a confirmed feedback card whose rerun the execution budget refused. */
export const BOT_CARD_NO_RERUN = "execution_budget_exhausted";

const NO_RERUN = "The execution budget is exhausted, so the stage doesn’t run again.";

/** The confirm button's visible text. */
export const BOT_CARD_BUTTON: Record<CardAction, string> = {
  approve: "Approve",
  retry: "Retry",
  cancel: "Stop",
  archive: "Archive",
  unarchive: "Unarchive",
  request_changes: "Request changes",
  answer_clarification: "Send answer",
  create_session: "Start session",
};

const IN_PROGRESS: Record<CardAction, string> = {
  approve: "Approving…",
  retry: "Queueing a retry…",
  cancel: "Stopping…",
  archive: "Archiving…",
  unarchive: "Unarchiving…",
  request_changes: "Sending feedback…",
  answer_clarification: "Sending answer…",
  create_session: "Starting session…",
};

const DONE: Record<CardAction, string> = {
  approve: "Approved.",
  retry: "Retry queued.",
  cancel: "Stopped.",
  archive: "Archived.",
  unarchive: "Unarchived.",
  request_changes: "Feedback sent. The stage runs again.",
  answer_clarification: "Answer sent.",
  create_session: "Session started.",
};

const TEXT_LABEL_NOUN = {
  request_changes: "Feedback",
  answer_clarification: "Answer",
  create_session: "Prompt",
  session_title: "Title",
} as const;

/**
 * The heading over the text a card will send, exactly as sent, credited to
 * the bot that drafted it ("Feedback Research drafted").
 */
export function botCardTextLabel(kind: keyof typeof TEXT_LABEL_NOUN, botName: string) {
  return `${TEXT_LABEL_NOUN[kind]} ${botName} drafted`;
}

/**
 * The heading over a text the member changed before it was sent ("Your
 * feedback"): the words are theirs, so the bot is not credited with them.
 */
export function botCardEditedTextLabel(kind: keyof typeof TEXT_LABEL_NOUN) {
  return `Your ${TEXT_LABEL_NOUN[kind].toLowerCase()}`;
}

/**
 * Why the member's edit of a drafted text can't be sent, as one short line
 * under the box. `over` is how many characters too long it is.
 */
export function botCardDraftProblemCopy(
  problem: "empty" | "too_long" | "control_characters" | "invisible_characters",
  kind: "request_changes" | "answer_clarification" | "create_session",
  over: number,
) {
  const noun = TEXT_LABEL_NOUN[kind].toLowerCase();
  switch (problem) {
    case "empty":
      return `The ${noun} is empty. Write one, or reset to the draft.`;
    case "too_long":
      return `Shorten the ${noun} by ${over.toLocaleString("en-US")} character${over === 1 ? "" : "s"}.`;
    case "control_characters":
      return "Remove the hidden control characters (often pasted from another app). Tabs and line breaks are fine.";
    case "invisible_characters":
      return "Remove the invisible formatting characters (often pasted from another app).";
  }
}

/** What confirming does, in the member's terms. */
const EFFECT: Record<CardAction, string> = {
  approve:
    "Approving records your review of this version and moves the session to its next stage. On the last stage it also queues the pull request merge.",
  retry: "Retrying starts a new run of this stage, which counts against the session’s budget.",
  cancel: "Stopping ends the running work and its sandbox. The session then waits for you.",
  archive:
    "Archiving hides the session from active lists and stops any running work. You can unarchive it later.",
  unarchive: "Unarchiving returns the session to active lists. It doesn’t restart any work.",
  request_changes:
    "Requesting changes sends this feedback as your review, exactly as shown, and runs the stage again. The new run counts against the session’s budget.",
  answer_clarification:
    "Sending posts this answer as yours, exactly as shown, and the stage continues with it.",
  create_session:
    "Starting creates a session with this prompt, exactly as shown, using the factory’s default repository and all of its stages. It starts running right away.",
};

function stageName(card: BotSessionCard) {
  return card.expected.stageName ?? "stage";
}

/** The action and its target, as a button's accessible name: "Approve Plan v2 of #12". */
export function botCardActionName(card: ActionCard) {
  if (card.kind === "new_session") return `Start a session in ${card.factory.name}`;
  const number = `#${card.session.number}`;
  switch (card.action) {
    case "approve":
      return `Approve ${stageName(card)} v${card.expected.artifactVersion} of ${number}`;
    case "retry":
      return `Retry the ${stageName(card)} run of ${number}`;
    case "cancel":
      return `Stop the ${stageName(card)} run of ${number}`;
    case "archive":
      return `Archive ${number}`;
    case "unarchive":
      return `Unarchive ${number}`;
    case "request_changes":
      return `Request changes to ${stageName(card)} v${card.expected.artifactVersion} of ${number}`;
    case "answer_clarification":
      return `Send the answer to the question on ${number}`;
  }
}

/**
 * The card's heading: what confirming will do, without the session, which
 * the card shows beside it ("Approve Plan v2", "Answer the question").
 */
export function botCardTitle(card: ActionCard) {
  if (card.kind === "new_session") return `Start a session in ${card.factory.name}`;
  switch (card.action) {
    case "approve":
      return `Approve ${stageName(card)} v${card.expected.artifactVersion}`;
    case "retry":
      return `Retry the failed ${stageName(card)} run`;
    case "cancel":
      return `Stop the running ${stageName(card)} run`;
    case "archive":
      return "Archive this session";
    case "unarchive":
      return "Unarchive this session";
    case "request_changes":
      return `Request changes on ${stageName(card)} v${card.expected.artifactVersion}`;
    case "answer_clarification":
      return "Answer the question";
  }
}

/** The one line a confirmed card collapses to: "Approved Plan v2 of #12". */
export function botCardDoneLine(card: ActionCard, resultCode: string | null = null) {
  if (card.kind === "new_session") return `Started a session in ${card.factory.name}.`;
  const number = `#${card.session.number}`;
  switch (card.action) {
    case "approve":
      return `Approved ${stageName(card)} v${card.expected.artifactVersion} of ${number}.`;
    case "retry":
      return `Queued a retry of the ${stageName(card)} run of ${number}.`;
    case "cancel":
      return `Stopped the ${stageName(card)} run of ${number}.`;
    case "archive":
      return `Archived ${number}.`;
    case "unarchive":
      return `Unarchived ${number}.`;
    case "request_changes":
      return `Sent feedback on ${stageName(card)} v${card.expected.artifactVersion} of ${number}. ${
        resultCode === BOT_CARD_NO_RERUN ? NO_RERUN : "The stage runs again."
      }`;
    case "answer_clarification":
      return `Sent the answer to the question on ${number}.`;
  }
}

/** A short chip label for the "Waiting on you" tray: the button and its target. */
export function botCardChipLabel(card: ActionCard) {
  return `${BOT_CARD_BUTTON[card.action]} · ${
    card.kind === "new_session" ? card.factory.name : `#${card.session.number}`
  }`;
}

export function botCardEffect(card: ActionCard) {
  return EFFECT[card.action];
}

export function botCardInProgress(card: ActionCard) {
  return IN_PROGRESS[card.action];
}

export function botCardDone(card: ActionCard, resultCode: string | null = null) {
  if (resultCode === BOT_CARD_NO_RERUN) return `Feedback sent. ${NO_RERUN}`;
  return DONE[card.action];
}

/**
 * Why a confirmed card failed, from its `result_code`, in plain words. A
 * new-session card has no session to open, so its advice points at Sessions.
 */
export function botCardFailureCopy(
  code: string | null,
  target: "session_action" | "new_session" = "session_action",
) {
  if (target === "new_session") {
    switch (code) {
      case "unconfirmed":
        return "This page couldn’t confirm whether the session was started. Check Sessions before trying again.";
      case "session_options_changed":
      case "factory_definition_required":
        return "The factory’s published definition changed since this was proposed, so no session was started.";
      case "factory_archived":
        return "The factory is archived, so no session was started.";
      case "forbidden":
      case "not_found":
        return "You can’t start sessions in this factory, so nothing was done.";
      case "session_request_conflict":
        return "A different session was already started with this request, so nothing new was started.";
      case "expired":
      case "rate_limited":
      case "unauthenticated":
        break;
      default:
        return "No session was started. Use New session in Wallie to try again.";
    }
  }
  switch (code) {
    case "unconfirmed":
      return "This page couldn’t confirm whether it went through. Open the session to check before trying again.";
    case "mutation_conflict":
      return "Different feedback was already sent for this review, so nothing more was sent.";
    case "check_failed":
      return "The session couldn’t be checked first, so nothing was done.";
    case "expired":
      return "This request expired, so nothing was done.";
    case "stale":
    case "stale_version":
    case "run_not_retryable":
    case "session_not_runnable":
    case "invalid_state":
      return "The session changed since this was proposed, so nothing was done.";
    case "run_active":
    case "active_run":
    case "active_job":
      return "The session already has work queued or running, so no retry was added.";
    case "already_finished":
      return "That run had already finished, so there was nothing to stop.";
    case "archived":
      return "The session is archived, so nothing was done.";
    case "forbidden":
      return "You don’t have permission to do this.";
    case "not_found":
    case "run_not_found":
      return "This session is no longer available.";
    case "blocking_review":
      return "Open blocking review threads must be resolved before approval.";
    case "pr_readiness":
      return "The pull request isn’t ready to merge yet.";
    case "unanswered_clarification":
      return "A clarification question is waiting for an answer first.";
    case "workflow_starting":
      return "The workflow is still starting. Try again in a moment.";
    case "workflow_paused":
      return "The workflow is paused. Once a factory manager resumes it, open the session to try again.";
    case "workflow_canceled":
      return "The workflow was canceled, so no more stages can run. Start a new session to continue.";
    case "scope_revision":
      return "The session’s scope changed, so this version can’t be approved.";
    case "retained_content_erased":
      return "This session can’t be unarchived because its retained content was erased.";
    case "rate_limited":
      return target === "new_session"
        ? "Too many requests, so no session was started. Wait a moment, then try again from New session."
        : "Too many requests. Wait a moment, then open the session to try again.";
    case "unauthenticated":
      return target === "new_session"
        ? "Sign in again, then start the session from New session."
        : "Sign in again, then open the session to try again.";
    default:
      return "It didn’t go through. Open the session to check.";
  }
}
