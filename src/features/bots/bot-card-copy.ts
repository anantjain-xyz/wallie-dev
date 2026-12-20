import type { BotSessionAction } from "@/lib/bots/contracts";

import type { BotSessionCard } from "./bot-message-payload";

/** The confirm button's visible text. */
export const BOT_CARD_BUTTON: Record<BotSessionAction, string> = {
  approve: "Approve",
  retry: "Retry",
  cancel: "Stop",
  archive: "Archive",
  unarchive: "Unarchive",
};

const IN_PROGRESS: Record<BotSessionAction, string> = {
  approve: "Approving…",
  retry: "Queueing a retry…",
  cancel: "Stopping…",
  archive: "Archiving…",
  unarchive: "Unarchiving…",
};

const DONE: Record<BotSessionAction, string> = {
  approve: "Approved.",
  retry: "Retry queued.",
  cancel: "Stopped.",
  archive: "Archived.",
  unarchive: "Unarchived.",
};

/** What confirming does, in the member's terms. */
const EFFECT: Record<BotSessionAction, string> = {
  approve:
    "Approving records your review of this version and moves the session to its next stage. On the last stage it also queues the pull request merge.",
  retry: "Retrying starts a new run of this stage, which counts against the session’s budget.",
  cancel: "Stopping ends the running work and its sandbox. The session then waits for you.",
  archive:
    "Archiving hides the session from active lists and stops any running work. You can unarchive it later.",
  unarchive: "Unarchiving returns the session to active lists. It doesn’t restart any work.",
};

function stageName(card: BotSessionCard) {
  return card.expected.stageName ?? "stage";
}

/** The action and its target, as a button's accessible name: "Approve Plan v2 of #12". */
export function botCardActionName(card: BotSessionCard) {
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
  }
}

export function botCardEffect(card: BotSessionCard) {
  return EFFECT[card.action];
}

export function botCardInProgress(card: BotSessionCard) {
  return IN_PROGRESS[card.action];
}

export function botCardDone(card: BotSessionCard) {
  return DONE[card.action];
}

/** Why a confirmed card failed, from its `result_code`, in plain words. */
export function botCardFailureCopy(code: string | null) {
  switch (code) {
    case "unconfirmed":
      return "This page couldn’t confirm whether it went through. Open the session to check before trying again.";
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
    case "scope_revision":
      return "The session’s scope changed, so this version can’t be approved.";
    case "retained_content_erased":
      return "This session can’t be unarchived because its retained content was erased.";
    case "rate_limited":
      return "Too many requests. Wait a moment, then open the session to try again.";
    case "unauthenticated":
      return "Sign in again, then open the session to try again.";
    default:
      return "It didn’t go through. Open the session to check.";
  }
}
