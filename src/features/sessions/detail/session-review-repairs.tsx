"use client";

import { useEffect, useState } from "react";

import {
  reviewRepairsResponseSchema,
  type ReviewRepair,
} from "@/features/sessions/detail/review-repairs-contracts";

const MAX_SHOWN = 3;
const MAX_CHECK_NAMES = 5;
const MAX_DECLINED_SHOWN = 5;

/**
 * Automatic repairs for this session (failed CI, automated-reviewer threads,
 * or both): running, finished, or declined and why, and for reviewer threads
 * how many were fixed, declined (with the reason), or left. GitHub check
 * names, paths, and agent reasons are untrusted and only ever rendered as
 * text.
 * `refreshKey` changes whenever the hold or the session's review state does.
 */
export function SessionReviewRepairs({
  refreshKey,
  sessionId,
}: {
  refreshKey: string;
  sessionId: string;
}) {
  const [repairs, setRepairs] = useState<ReviewRepair[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/sessions/${sessionId}/review-repairs`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const parsed = reviewRepairsResponseSchema.safeParse(await response.json());
        if (parsed.success && !controller.signal.aborted) setRepairs(parsed.data.repairs);
      } catch {
        // Best effort: the review gate and banner never depend on this list.
      }
    })();
    return () => controller.abort();
  }, [refreshKey, sessionId]);

  if (repairs.length === 0) return null;
  return (
    <section aria-label="Automatic repairs" className="ui-sheet mb-4 px-3 py-2.5 sm:px-4">
      <h2 className="text-sm font-semibold text-foreground">Automatic repairs</h2>
      <ul className="mt-2 space-y-3">
        {repairs.slice(0, MAX_SHOWN).map((repair) => (
          <li className="min-w-0 space-y-1 text-xs text-muted" key={repair.id}>
            <p className="font-medium text-foreground">{repairHeading(repair)}</p>
            <p className="break-words">{repairDetail(repair)}</p>
            {repair.failedChecks.length ? (
              <p className="break-words">
                Failed checks:{" "}
                {repair.failedChecks
                  .slice(0, MAX_CHECK_NAMES)
                  .map((check) => check.name)
                  .join(", ")}
                {repair.failedChecks.length > MAX_CHECK_NAMES
                  ? ` and ${repair.failedChecks.length - MAX_CHECK_NAMES} more`
                  : ""}
              </p>
            ) : null}
            {repair.reviewThreads.length ? <ReviewThreadSummary repair={repair} /> : null}
            {budgetLine(repair) ? <p>{budgetLine(repair)}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReviewThreadSummary({ repair }: { repair: ReviewRepair }) {
  const counts = reviewThreadCounts(repair);
  const declined = repair.reviewThreads.filter((thread) => thread.disposition === "declined");
  const permissionMissing = repair.reviewThreads.some(
    (thread) => thread.writeBackError === "github_permission_missing",
  );
  const leftOpen = repair.reviewThreads.filter(
    (thread) => thread.writeBackError === "thread_has_newer_comments",
  ).length;
  return (
    <>
      <p>
        Reviewer threads: {counts.fixed} fixed, {counts.declined} declined, {counts.left} left for
        review.
      </p>
      {declined.length ? (
        <ul className="list-disc space-y-0.5 pl-4">
          {declined.slice(0, MAX_DECLINED_SHOWN).map((thread, index) => (
            <li className="break-words" key={`${thread.path ?? "thread"}-${index}`}>
              {threadLocation(thread)}: {thread.reason ?? "no reason given"}
            </li>
          ))}
        </ul>
      ) : null}
      {leftOpen ? (
        <p>
          {leftOpen === 1
            ? "Wallie replied but left 1 fixed thread open: someone commented after the repair read it."
            : `Wallie replied but left ${leftOpen} fixed threads open: someone commented after the repair read them.`}
        </p>
      ) : null}
      {permissionMissing ? (
        <p>
          Wallie couldn’t reply on GitHub: the GitHub App needs permission to write pull requests.
        </p>
      ) : null}
    </>
  );
}

export function reviewThreadCounts(repair: ReviewRepair) {
  const fixed = repair.reviewThreads.filter((thread) => thread.disposition === "fixed").length;
  const declined = repair.reviewThreads.filter(
    (thread) => thread.disposition === "declined",
  ).length;
  return { fixed, declined, left: repair.reviewThreads.length - fixed - declined };
}

function threadLocation(thread: ReviewRepair["reviewThreads"][number]): string {
  if (!thread.path) return "A thread";
  return thread.line ? `${thread.path}:${thread.line}` : thread.path;
}

/** What the repair was for, as the start of a sentence. */
function problem(repair: ReviewRepair, commit: string): string {
  const ci = repair.failedChecks.length > 0 || repair.reason === "ci_failure";
  const threads = repair.reviewThreads.length > 0 || repair.reason === "review_comments";
  if (ci && threads) return `CI failed and automated reviewers commented on ${commit}.`;
  if (threads) return `Automated reviewers commented on ${commit}.`;
  return `CI failed on ${commit}.`;
}

export function repairHeading(repair: ReviewRepair): string {
  const label = `Automatic repair ${repair.repairNumber} of ${repair.repairLimit}`;
  switch (repair.outcome) {
    case "started":
      return `${label}: running`;
    case "completed":
      return `${label}: produced a new version`;
    case "run_failed":
      return `${label}: the run failed`;
    case "run_canceled":
      return `${label}: the run was canceled`;
    case "superseded":
      return `${label}: replaced by other work`;
    case "skipped":
      return "Automatic repair skipped";
  }
}

export function repairDetail(repair: ReviewRepair): string {
  const commit = `commit ${repair.headSha.slice(0, 7)} of pull request #${repair.prNumber}`;
  const what = problem(repair, commit);
  switch (repair.outcome) {
    case "started":
      return `${what} Wallie is rerunning the stage with the details; review opens when the new version’s checks finish.`;
    case "completed":
      return `${what} The repair published a new version, which is checked again before review.`;
    case "run_failed":
    case "run_canceled":
      return `${what} Review opened on version ${repair.artifactVersion}, the version the repair started from.`;
    case "superseded":
      return `${what} A newer version or a reviewer decision took over before the repair finished.`;
    case "skipped":
      return `${what} ${skipReason(repair.skipReason)} Review opened with the remaining blockers listed.`;
  }
}

function skipReason(reason: ReviewRepair["skipReason"]): string {
  switch (reason) {
    case "repair_limit_reached":
      return "This stage reached its limit of automatic repairs.";
    case "execution_budget_exhausted":
      return "The session’s repair budget is used up.";
    case "execution_unavailable":
      return "Wallie couldn’t start another run.";
    case "repair_unsupported":
      return "Automatic repair doesn’t run on a specification stage.";
    case null:
      return "Wallie didn’t start a repair.";
  }
}

function budgetLine(repair: ReviewRepair): string | null {
  if (repair.attemptsLimit === null || repair.attemptsUsed === null) return null;
  return `Session repair budget: ${repair.attemptsUsed} of ${repair.attemptsLimit} used.`;
}
