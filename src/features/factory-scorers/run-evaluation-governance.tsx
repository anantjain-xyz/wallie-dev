import "server-only";

import Link from "next/link";
import { z } from "zod";

import { ButtonLink } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import {
  readEvaluationReview,
  readScorerPause,
  readScorerReevaluations,
  type ScorerGovernanceScope,
} from "@/lib/factory-evaluations/scorer-governance";
import type { RunScore } from "@/lib/factory-evaluations/score-trend-contracts";
import type { ScorerAdjudication } from "@/lib/factory-evaluations/scorer-governance-contracts";
import { listFactoryScorerRevisions } from "@/lib/factory-scorers/service";
import { workspaceRunDetailPath, workspaceScorerDetailPath } from "@/lib/routes";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

import { AdjudicationForm, ReevaluationForm } from "./evaluation-governance-controls";
import { ScoreOutcome } from "./score-outcome";

type Receipt = NonNullable<RunScore["receipt"]>;
type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;
const querySchema = z
  .object({
    evaluationAdjudication: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase())
      .optional(),
    beforeAdjudicationAt: z.string().datetime({ offset: true }).optional(),
    beforeAdjudicationId: z.string().uuid().optional(),
    beforeReevaluationAt: z.string().datetime({ offset: true }).optional(),
    beforeReevaluationJob: z.string().uuid().optional(),
    beforeTargetRevision: z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.number().int().max(2_147_483_647))
      .optional(),
  })
  .refine(
    (query) =>
      (query.beforeAdjudicationAt === undefined) === (query.beforeAdjudicationId === undefined) &&
      (query.beforeReevaluationAt === undefined) === (query.beforeReevaluationJob === undefined),
  );
type PageQuery = z.output<typeof querySchema>;
const instant = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function runAttemptHref(
  workspaceSlug: string,
  runId: string,
  attemptId?: string,
  jobId?: string,
  anchor?: string,
  page: PageQuery = {},
) {
  const search = new URLSearchParams();
  if (attemptId) search.set("evaluationAttempt", attemptId);
  for (const [key, value] of Object.entries(page)) if (value) search.set(key, String(value));
  return `${workspaceRunDetailPath(workspaceSlug, runId)}${search.size ? `?${search}` : ""}#${anchor ?? (jobId ? `evaluation-${jobId}` : "scorer-evaluations")}`;
}

export async function loadRunEvaluationGovernance({
  supabase,
  scope,
  workspaceSlug,
  score,
  receipt,
  query,
}: {
  supabase: Client;
  scope: ScorerGovernanceScope;
  workspaceSlug: string;
  score: RunScore;
  receipt: Receipt;
  query: Record<string, string | string[] | undefined>;
}) {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) return null;
  const page = parsed.data;
  const before =
    page.beforeAdjudicationAt && page.beforeAdjudicationId
      ? { createdAt: page.beforeAdjudicationAt, adjudicationId: page.beforeAdjudicationId }
      : undefined;
  const beforeJob =
    page.beforeReevaluationAt && page.beforeReevaluationJob
      ? { createdAt: page.beforeReevaluationAt, jobId: page.beforeReevaluationJob }
      : undefined;
  const [review, reevaluations, factories, pause] = await Promise.all([
    readEvaluationReview(
      supabase,
      scope,
      receipt.attempt_id,
      before,
      page.evaluationAdjudication,
    ).catch(() => null),
    readScorerReevaluations(supabase, scope, receipt.attempt_id, receipt.run_id, beforeJob).catch(
      () => null,
    ),
    loadWorkspaceFactoryOptions(workspaceSlug).catch(() => []),
    readScorerPause(supabase, scope, score.scorer_id).catch(() => null),
  ]);
  const canManage = factories.some(
    (factory) => factory.id === scope.factoryId && factory.status === "active" && factory.canManage,
  );
  const targets =
    canManage && pause && !pause.paused && receipt.evidence_availability !== "withheld"
      ? await listFactoryScorerRevisions(supabase, {
          workspaceId: scope.workspaceId,
          factoryId: scope.factoryId,
          scorerId: score.scorer_id,
          limit: 20,
          beforeRevisionNumber: page.beforeTargetRevision,
        }).catch(() => null)
      : null;
  return {
    review,
    rubric: {
      scorerId: score.scorer_id,
      revisionId: score.scorer_revision_id,
      revisionNumber: score.scorer_revision_number,
    },
    reevaluations,
    page,
    canManage,
    // `null` when the pause state or the revisions could not be read.
    paused: pause ? pause.paused : null,
    targets:
      targets?.revisions.filter(
        ({ revision_number }) => revision_number > score.scorer_revision_number,
      ) ?? null,
    nextTarget:
      targets?.nextBeforeRevisionNumber &&
      targets.nextBeforeRevisionNumber > score.scorer_revision_number
        ? targets.nextBeforeRevisionNumber
        : null,
  };
}

export type RunEvaluationGovernance = Awaited<ReturnType<typeof loadRunEvaluationGovernance>>;

function ReviewRecord({ record }: { record: ScorerAdjudication }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Status
          compact
          label={record.disposition === "disputed" ? "Disputed" : "Confirmed"}
          value={record.disposition === "disputed" ? "needs_attention" : "approved"}
        />
        {record.expected_status ? (
          <span className="type-secondary text-muted">Expected {record.expected_status}</span>
        ) : null}
        <time className="type-secondary text-muted" dateTime={record.created_at}>
          {instant.format(new Date(record.created_at))} UTC
        </time>
      </div>
      <p className="type-secondary whitespace-pre-wrap break-words">
        {record.note ?? "Adjudication note withheld"}
      </p>
    </>
  );
}

export function RunEvaluationControls({
  data,
  workspaceSlug,
  scope,
  receipt,
  visibleJobIds,
}: {
  data: RunEvaluationGovernance;
  workspaceSlug: string;
  scope: ScorerGovernanceScope;
  receipt: Receipt;
  visibleJobIds: ReadonlySet<string | null>;
}) {
  const endpoint = `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/evaluation-attempts/${receipt.attempt_id}`;
  const reviewId = `evaluation-adjudications-${receipt.attempt_id}`;
  const reevaluateId = `reevaluation-${receipt.attempt_id}`;
  const pageHref = (anchor: string, page: PageQuery) =>
    runAttemptHref(workspaceSlug, receipt.run_id, receipt.attempt_id, receipt.job_id, anchor, page);
  const review = data?.review;
  const reevaluations = data?.reevaluations;
  const selectedId = data?.page.evaluationAdjudication;
  const selected = review?.selected_adjudication;
  const selectedOutsidePage =
    selected && !review.adjudications.some(({ id }) => id === selected.id);
  const rubric = data?.rubric;
  const pinnedRubric = rubric ? (
    <Link
      className="type-secondary text-accent underline underline-offset-4"
      href={workspaceScorerDetailPath(workspaceSlug, rubric.scorerId, {
        factory: scope.factoryId,
        revision: rubric.revisionId,
      })}
      prefetch={false}
    >
      Pinned rubric · Revision {rubric.revisionNumber}
    </Link>
  ) : null;
  return (
    <div className="grid min-w-0 gap-4 border-t border-border pt-4">
      <section
        aria-labelledby={`${reviewId}-title`}
        className="scroll-mt-24 space-y-3"
        id={reviewId}
      >
        <h4 className="type-label font-semibold" id={`${reviewId}-title`}>
          Adjudication
        </h4>
        {selectedOutsidePage ? (
          <div
            className="ui-sheet scroll-mt-24 space-y-2 px-3 py-2.5"
            id={`adjudication-${selected.id}`}
          >
            <h5 className="type-label font-semibold">Saved adjudication</h5>
            {pinnedRubric}
            <ReviewRecord record={selected} />
          </div>
        ) : selectedId && !selected ? (
          <p className="type-secondary scroll-mt-24 text-muted" id={`adjudication-${selectedId}`}>
            Saved adjudication is unavailable.
          </p>
        ) : null}
        {review?.adjudications.length ? (
          <ul aria-label="Adjudication history" className="ui-sheet divide-y divide-border">
            {review.adjudications.map((record) => (
              <li
                className="scroll-mt-24 space-y-1 px-3 py-2.5"
                id={`adjudication-${record.id}`}
                key={record.id}
              >
                {record.id === selectedId ? pinnedRubric : null}
                <ReviewRecord record={record} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="type-secondary text-muted">
            {review ? "No adjudications recorded." : "Adjudication history is unavailable."}
          </p>
        )}
        {review && data && (data.page.beforeAdjudicationId || review.has_more) ? (
          <nav aria-label="Adjudication history pages" className="flex flex-wrap gap-2">
            {data.page.beforeAdjudicationId ? (
              <ButtonLink
                className="ui-button"
                href={pageHref(reviewId, {
                  ...data.page,
                  beforeAdjudicationAt: undefined,
                  beforeAdjudicationId: undefined,
                })}
                prefetch={false}
              >
                Latest adjudications
              </ButtonLink>
            ) : null}
            {review.next_before_created_at && review.next_before_adjudication_id ? (
              <ButtonLink
                className="ui-button"
                href={pageHref(reviewId, {
                  ...data.page,
                  beforeAdjudicationAt: review.next_before_created_at,
                  beforeAdjudicationId: review.next_before_adjudication_id,
                })}
                prefetch={false}
              >
                Older adjudications
              </ButtonLink>
            ) : null}
          </nav>
        ) : null}
        {review?.can_adjudicate && !data?.page.beforeAdjudicationId ? (
          <AdjudicationForm endpoint={endpoint} />
        ) : null}
      </section>
      <section
        aria-labelledby={`${reevaluateId}-title`}
        className="scroll-mt-24 space-y-3 border-t border-border pt-4"
        id={reevaluateId}
      >
        <h4 className="type-label font-semibold" id={`${reevaluateId}-title`}>
          Re-evaluate
        </h4>
        {reevaluations?.jobs.length ? (
          <ul aria-label="Re-evaluation history" className="ui-sheet divide-y divide-border">
            {reevaluations.jobs.map((child) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                key={child.job_id}
              >
                {child.receipt || visibleJobIds.has(child.job_id) ? (
                  <Link
                    className="text-sm text-accent underline underline-offset-4"
                    href={runAttemptHref(
                      workspaceSlug,
                      receipt.run_id,
                      child.receipt?.attempt_id,
                      child.job_id,
                    )}
                    prefetch={false}
                  >
                    Open re-evaluation
                  </Link>
                ) : (
                  <span className="type-secondary text-muted">
                    Re-evaluation {child.job_id.slice(0, 8)}
                  </span>
                )}
                {child.status === "queued" || child.status === "claimed" ? (
                  <Status
                    compact
                    label={child.status === "queued" ? "Queued" : "Running"}
                    value={child.status === "queued" ? "queued" : "running"}
                  />
                ) : child.receipt ? (
                  <ScoreOutcome reason={child.receipt.reason} status={child.receipt.status} />
                ) : (
                  <Status
                    compact
                    label={child.status === "canceled" ? "Canceled" : "Judgment unavailable"}
                    value={child.status === "canceled" ? "canceled" : "needs_attention"}
                  />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="type-secondary text-muted">
            {reevaluations
              ? "No re-evaluations on this page."
              : "Re-evaluation history is unavailable."}
          </p>
        )}
        {reevaluations &&
        data &&
        (data.page.beforeReevaluationJob || reevaluations.next_before_job_id) ? (
          <nav aria-label="Re-evaluation history pages" className="flex flex-wrap gap-2">
            {data.page.beforeReevaluationJob ? (
              <ButtonLink
                className="ui-button"
                href={pageHref(reevaluateId, {
                  ...data.page,
                  beforeReevaluationAt: undefined,
                  beforeReevaluationJob: undefined,
                })}
                prefetch={false}
              >
                Latest re-evaluations
              </ButtonLink>
            ) : null}
            {reevaluations.next_before_created_at && reevaluations.next_before_job_id ? (
              <ButtonLink
                className="ui-button"
                href={pageHref(reevaluateId, {
                  ...data.page,
                  beforeReevaluationAt: reevaluations.next_before_created_at,
                  beforeReevaluationJob: reevaluations.next_before_job_id,
                })}
                prefetch={false}
              >
                Older re-evaluations
              </ButtonLink>
            ) : null}
          </nav>
        ) : null}
        {data?.canManage ? (
          data.paused ? (
            <p className="type-secondary text-muted">
              Resume this scorer to admit a re-evaluation.
            </p>
          ) : data.paused === null ? (
            <p className="type-secondary text-muted">
              Can’t re-evaluate: the scorer’s pause state is unavailable.
            </p>
          ) : receipt.evidence_availability === "withheld" ? (
            <p className="type-secondary text-muted">
              Can’t re-evaluate: source evidence is withheld.
            </p>
          ) : !data.targets ? (
            <p className="type-secondary text-muted">Newer rubric revisions are unavailable.</p>
          ) : data.targets.length ? (
            <ReevaluationForm endpoint={endpoint} revisions={data.targets} />
          ) : (
            <p className="type-secondary text-muted">
              No newer rubric revisions are available on this page.
            </p>
          )
        ) : null}
        {data?.canManage && (data.page.beforeTargetRevision || data.nextTarget) ? (
          <nav aria-label="Re-evaluation target revision pages" className="flex flex-wrap gap-2">
            {data.page.beforeTargetRevision ? (
              <ButtonLink
                className="ui-button"
                href={pageHref(reevaluateId, { ...data.page, beforeTargetRevision: undefined })}
                prefetch={false}
              >
                Latest rubric revisions
              </ButtonLink>
            ) : null}
            {data.nextTarget ? (
              <ButtonLink
                className="ui-button"
                href={pageHref(reevaluateId, {
                  ...data.page,
                  beforeTargetRevision: data.nextTarget,
                })}
                prefetch={false}
              >
                Older rubric revisions
              </ButtonLink>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
