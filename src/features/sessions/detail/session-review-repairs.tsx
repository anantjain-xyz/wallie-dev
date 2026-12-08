"use client";

import { useEffect, useState } from "react";

import {
  reviewRepairsResponseSchema,
  type ReviewRepair,
} from "@/features/sessions/detail/review-repairs-contracts";

const MAX_SHOWN = 3;
const MAX_CHECK_NAMES = 5;

/**
 * Automatic CI repairs for this session: running, finished, or declined and
 * why. GitHub check names are untrusted and only ever rendered as text.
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
    <section aria-label="Automatic CI repairs" className="ui-sheet mb-4 px-3 py-2.5 sm:px-4">
      <h2 className="text-sm font-semibold text-foreground">Automatic CI repairs</h2>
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
            {budgetLine(repair) ? <p>{budgetLine(repair)}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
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
  switch (repair.outcome) {
    case "started":
      return `CI failed on ${commit}. Wallie is rerunning the stage with the failure details; review opens when the new version’s checks finish.`;
    case "completed":
      return `CI failed on ${commit}. The repair published a new version, which is checked again before review.`;
    case "run_failed":
    case "run_canceled":
      return `CI failed on ${commit}. Review opened on version ${repair.artifactVersion}, the version CI failed on.`;
    case "superseded":
      return `CI failed on ${commit}. A newer version or a reviewer decision took over before the repair finished.`;
    case "skipped":
      return `CI failed on ${commit}. ${skipReason(repair.skipReason)} Review opened with the failing checks listed.`;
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
