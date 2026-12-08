/**
 * Automated-reviewer threads in the review-ready hold. Pure and
 * dependency-free (beyond zod) so the hold reconciler, the repair driver, and
 * tests share one reading of the stored observation.
 *
 * The GitHub collector stores bounded per-thread metadata in the observation
 * (`reviewEvidence.unresolvedThreads`, marked by `threadDetail: 1`): location,
 * the root comment's author and id, and the newest few comments' authors and
 * ids. Comment text is never stored there, because members read observations
 * in full; the repair driver reads it on the trusted side when a repair
 * starts.
 *
 * A thread is *automated* when a GitHub Bot account wrote its root comment
 * and that Bot is not Wallie's own App. Threads a person opened are never
 * repaired, replied to, or resolved.
 *
 * A thread is *addressed* when a repair recorded a disposition for it
 * (`fixed`, or `declined` with a reason) whose comment watermark is at least
 * the thread's newest non-Wallie comment id now. Wallie's own replies never
 * raise the newest id, so a declined thread does not trigger again; a new
 * comment from the reviewer after Wallie's reply does.
 */
import { z } from "zod";

import type { ReviewReadyBlocker, ReviewReadyEvaluation } from "@/lib/pipeline/review-ready";

/**
 * How long the hold waits after the held head was published before it may
 * release with automated-review repair on: bot reviewers comment minutes
 * after a push, and releasing before they do would hand the human a PR that
 * is about to collect comments. It is below the 300-second minimum settle
 * timeout, and never extends a hold past its deadline.
 */
export const AUTOMATED_REVIEW_QUIET_PERIOD_MS = 240_000;

/** Threads the collector describes in detail; the rest are stored by id only. */
export const AUTOMATED_REVIEW_DETAILED_THREAD_LIMIT = 50;
/** Newest comments described per thread. */
export const AUTOMATED_REVIEW_RECENT_COMMENT_LIMIT = 5;
/** Threads one repair receives; the rest wait for a later repair or the human. */
export const AUTOMATED_REVIEW_THREADS_PER_REPAIR = 10;

const commentId = z.number().int().positive().safe();
const commentMetaSchema = z.object({
  databaseId: commentId,
  authorType: z.enum(["Bot", "User", "Other"]),
  authorLogin: z.string().max(100).nullable(),
  self: z.boolean(),
  createdAt: z.string().max(40),
});
export type ReviewThreadCommentMeta = z.infer<typeof commentMetaSchema>;

const detailedThreadSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_=-]{1,200}$/),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string().min(1).max(300).nullable(),
  line: z.number().int().positive().max(999_999_999).nullable(),
  root: commentMetaSchema,
  comments: z.array(commentMetaSchema).max(AUTOMATED_REVIEW_RECENT_COMMENT_LIMIT),
  commentCount: z.number().int().nonnegative(),
});
export type ObservedReviewThread = z.infer<typeof detailedThreadSchema>;

const unresolvedEntrySchema = z
  .object({ id: z.string().min(1).max(200), isResolved: z.boolean() })
  .passthrough();

export type ObservedReviewThreads = {
  /** False for observations collected before per-thread detail existed. */
  detail: boolean;
  /** Unresolved threads with full metadata. */
  threads: ObservedReviewThread[];
  /** Unresolved threads stored without (valid) metadata. */
  undescribed: number;
};

/** The observation's unresolved threads, or null when it has no review evidence. */
export function readObservedReviewThreads(payload: unknown): ObservedReviewThreads | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const evidence = (payload as { reviewEvidence?: unknown }).reviewEvidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return null;
  const record = evidence as { unresolvedThreads?: unknown; threadDetail?: unknown };
  if (!Array.isArray(record.unresolvedThreads)) return null;
  const result: ObservedReviewThreads = {
    detail: record.threadDetail === 1,
    threads: [],
    undescribed: 0,
  };
  for (const raw of record.unresolvedThreads) {
    const entry = unresolvedEntrySchema.safeParse(raw);
    if (entry.success && entry.data.isResolved) continue;
    const parsed = detailedThreadSchema.safeParse(raw);
    if (parsed.success) result.threads.push(parsed.data);
    else result.undescribed++;
  }
  return result;
}

/** A Bot other than Wallie's own App opened the thread. */
export function isAutomatedReviewThread(thread: ObservedReviewThread): boolean {
  return thread.root.authorType === "Bot" && !thread.root.self;
}

/**
 * The newest comment id in the thread not written by Wallie. When every
 * described comment is Wallie's own (many replies on one thread), the newest
 * reviewer comment is older than all of them: the root id stands in, which
 * any recorded disposition's watermark covers.
 */
export function newestReviewerCommentId(thread: ObservedReviewThread): number {
  let newest = thread.root.databaseId;
  for (const comment of [thread.root, ...thread.comments])
    if (!comment.self && comment.databaseId > newest) newest = comment.databaseId;
  return newest;
}

/** Highest recorded disposition watermark per GitHub thread id. */
export type AddressedReviewThreads = ReadonlyMap<string, number>;

export function isReviewThreadAddressed(
  thread: ObservedReviewThread,
  addressed: AddressedReviewThreads,
): boolean {
  const watermark = addressed.get(thread.id);
  return watermark !== undefined && watermark >= newestReviewerCommentId(thread);
}

/** Unresolved automated threads Wallie has not addressed, in observation order. */
export function unaddressedAutomatedThreads(
  observed: ObservedReviewThreads,
  addressed: AddressedReviewThreads,
): ObservedReviewThread[] {
  return observed.threads.filter(
    (thread) => isAutomatedReviewThread(thread) && !isReviewThreadAddressed(thread, addressed),
  );
}

export type AutomatedReviewGateContext = {
  observed: ObservedReviewThreads | null;
  addressed: AddressedReviewThreads;
  /** When the hold for the held head started (its PR sync completed). */
  holdStartedAt: string | null;
  holdDeadlineAt: string | null;
  now: Date;
};

const MAX_THREAD_BLOCKERS = 20;

/** The hold RPCs accept a blocker requirement of at most this many characters. */
const BLOCKER_REQUIREMENT_MAX_CHARS = 200;

/** The thread's location, keeping the end of a path too long for a blocker. */
function threadRequirement(thread: ObservedReviewThread): string | undefined {
  if (!thread.path) return undefined;
  const suffix = thread.line ? `:${thread.line}` : "";
  const room = BLOCKER_REQUIREMENT_MAX_CHARS - suffix.length;
  const path = Array.from(thread.path);
  const shown = path.length <= room ? thread.path : `…${path.slice(1 - room).join("")}`;
  return `${shown}${suffix}`;
}

/**
 * Adds the automated-review blockers to a review-ready evaluation, for a
 * pipeline that opted into automated-review repair. Independent of branch
 * protection: an unresolved, unaddressed automated thread blocks review-ready
 * even when GitHub would merge without resolving it.
 *
 * - Within the quiet period after the hold started: `wait`.
 * - An observation without per-thread detail and unresolved threads: `wait`
 *   for the next refresh (bounded by the hold deadline).
 * - Unresolved threads the collector did not describe: human-only.
 * - Each unaddressed automated thread: repairable as `review_comments`.
 *
 * Terminal and unknown states are left exactly as they are.
 */
export function applyAutomatedReviewGate(
  evaluation: ReviewReadyEvaluation,
  context: AutomatedReviewGateContext,
): ReviewReadyEvaluation {
  if (
    evaluation.state !== "review_ready" &&
    evaluation.state !== "checking" &&
    evaluation.state !== "blocked"
  )
    return evaluation;
  const added: ReviewReadyBlocker[] = [];
  let waiting = false;

  const started = context.holdStartedAt ? Date.parse(context.holdStartedAt) : Number.NaN;
  if (Number.isFinite(started)) {
    const deadline = context.holdDeadlineAt ? Date.parse(context.holdDeadlineAt) : Number.NaN;
    const quietUntil = Math.min(
      started + AUTOMATED_REVIEW_QUIET_PERIOD_MS,
      Number.isFinite(deadline) ? deadline : Number.POSITIVE_INFINITY,
    );
    if (context.now.getTime() < quietUntil) {
      added.push({ code: "github_automated_review_settling" });
      waiting = true;
    }
  }

  const observed = context.observed;
  if (observed) {
    const unresolved = observed.threads.length + observed.undescribed;
    if (!observed.detail && unresolved > 0) {
      added.push({ code: "github_review_threads_unobserved" });
      waiting = true;
    } else if (observed.detail) {
      if (observed.undescribed > 0)
        added.push({ code: "github_automated_review_threads_unverified" });
      const pending = unaddressedAutomatedThreads(observed, context.addressed);
      for (const thread of pending.slice(0, MAX_THREAD_BLOCKERS)) {
        const requirement = threadRequirement(thread);
        added.push({
          code: "github_automated_review_thread_unaddressed",
          ...(requirement ? { requirement } : {}),
        });
      }
    }
  }

  if (!added.length) return evaluation;
  const state =
    evaluation.state === "review_ready" ? (waiting ? "checking" : "blocked") : evaluation.state;
  return { state, blockers: [...evaluation.blockers, ...added] };
}
