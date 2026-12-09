import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  CI_EVIDENCE_LIMITS,
  collectCiFailureEvidence,
  fitEvidence,
  renderCiFailureEvidence,
  sanitizeLabel,
  type CiFailedCheckRef,
  type CiFailureEvidence,
} from "@/features/github/ci-failure-evidence";
import { mintPrVerificationToken } from "@/features/github/pr-verification-auth";
import {
  collectReviewCommentEvidence,
  fallbackReviewCommentEvidence,
  renderReviewCommentEvidenceWithCoverage,
  type ReviewCommentEvidence,
  type ReviewThreadRef,
} from "@/features/github/review-comment-evidence";
import {
  type AddressedReviewThreads,
  AUTOMATED_REVIEW_THREADS_PER_REPAIR,
  newestReviewerCommentId,
  type ObservedReviewThread,
} from "@/lib/pipeline/automated-review";
import type { ReviewReadyHoldOutcome, ReviewReadyRepairOptions } from "@/lib/pipeline/review-ready";
import { storedReviewHoldBlockers } from "@/lib/pipeline/review-ready-hold";
import type { Database, Json } from "@/lib/supabase/database.types";
import { resolveQueuedRunConfig } from "@/lib/wallie/service";
import { wakeWorker } from "@/lib/worker/wake";

type AdminClient = SupabaseClient<Database>;

export type ReviewRepairDecision = Extract<ReviewReadyHoldOutcome, { decision: "repair" }>;

/** `start_session_review_repair` outcomes; see the migration for each meaning. */
export const REVIEW_REPAIR_START_OUTCOMES = [
  "started",
  "skipped",
  "not_held",
  "disabled",
  "stale",
  "busy",
] as const;

const startResultSchema = z.object({
  outcome: z.enum(REVIEW_REPAIR_START_OUTCOMES),
  repairId: z.string().uuid().nullish(),
  jobId: z.string().uuid().nullish(),
  runId: z.string().uuid().nullish(),
});
/**
 * The RPC's outcomes, plus `not_applicable`: the consumed observation carries
 * no failed check or automated-review thread the RPC could accept, so no
 * repair can ever start for it and the hold settles exactly as without repair.
 */
export type ReviewRepairStartResult =
  | z.infer<typeof startResultSchema>
  | { outcome: "not_applicable"; repairId?: never; jobId?: never; runId?: never };

/** What the hold reconciler needs from automatic repair; injected so both runtimes share it. */
export type ReviewRepairDriver = {
  /** The repair reasons the session's pipeline opted into. */
  options(sessionId: string): Promise<ReviewReadyRepairOptions>;
  /**
   * Highest recorded disposition watermark per GitHub thread id, from
   * repairs that started or completed. Consulted only with automated-review
   * repair on.
   */
  addressedReviewThreads(sessionId: string): Promise<AddressedReviewThreads>;
  start(input: {
    sessionId: string;
    artifactId: string;
    observationId: string;
    decision: ReviewRepairDecision;
    /** Unaddressed automated-review threads, when the decision includes `review_comments`. */
    reviewThreads?: readonly ObservedReviewThread[];
  }): Promise<ReviewRepairStartResult>;
};

/** Combined repair evidence: the CI part (or a thread-only header) plus reviewer threads. */
export type ReviewRepairEvidence =
  | CiFailureEvidence
  | (CiFailureEvidence & { reviewComments: ReviewCommentEvidence })
  | {
      version: 1;
      reason: "review_comments";
      headSha: string;
      collectedAt: string;
      reviewComments: ReviewCommentEvidence;
    };

// Combined evidence stays well under the RPC's 96 KiB cap: the thread part is
// fitted to its own budget first and the CI part gets the rest.
const MAX_COMBINED_EVIDENCE_BYTES = 88_000;
const encodedLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Wallie's keys and watermarks for the threads one repair receives. */
export function reviewThreadRefs(threads: readonly ObservedReviewThread[]): ReviewThreadRef[] {
  return threads.slice(0, AUTOMATED_REVIEW_THREADS_PER_REPAIR).map((thread, index) => ({
    key: `t${index + 1}`,
    threadId: thread.id,
    rootCommentId: thread.root.databaseId,
    lastCommentId: newestReviewerCommentId(thread),
    path: thread.path,
    line: thread.line,
    outdated: thread.isOutdated,
  }));
}

/**
 * Each thread's watermark, bounded by the newest reviewer comment whose whole
 * text is in the exact feedback the agent is given (`received`, from the
 * rendering): a comment the agent never saw can never be recorded as
 * addressed. Without any received text the root comment, the lowest
 * watermark there is, stands in; the driver gives such a thread no key.
 */
export function boundReviewThreadWatermarks(
  threads: readonly ReviewThreadRef[],
  received: ReadonlyMap<string, number | null> | null,
): ReviewThreadRef[] {
  return threads.map((thread) => {
    const supplied = received?.get(thread.key) ?? null;
    const bounded = Math.min(thread.lastCommentId, supplied ?? thread.rootCommentId);
    return { ...thread, lastCommentId: Math.max(bounded, thread.rootCommentId) };
  });
}

/**
 * The rendered prompt evidence, and which thread comments it carries. CI-only
 * keeps the step-3 rendering; with threads, each part gets its own share so
 * the whole stays under the RPC's 40,000-character cap. Nothing cuts the text
 * after this: it is stored and given to the agent as is.
 */
export function renderReviewRepairEvidenceWithCoverage(evidence: ReviewRepairEvidence): {
  text: string;
  received: ReadonlyMap<string, number | null> | null;
} {
  const comments = "reviewComments" in evidence ? evidence.reviewComments : null;
  if (evidence.reason === "review_comments")
    return renderReviewCommentEvidenceWithCoverage(comments!, evidence.headSha, 39_000);
  if (!comments) return { text: renderCiFailureEvidence(evidence), received: null };
  const threads = renderReviewCommentEvidenceWithCoverage(comments, evidence.headSha, 14_000);
  return {
    text: [renderCiFailureEvidence(evidence, 24_000), threads.text].join("\n\n"),
    received: threads.received,
  };
}

/** Joins the parts, fitting the CI part into what the thread part leaves. */
export function combineReviewRepairEvidence(input: {
  headSha: string;
  ci: CiFailureEvidence | null;
  reviewComments: ReviewCommentEvidence | null;
  now?: () => Date;
}): ReviewRepairEvidence {
  if (!input.reviewComments) return input.ci!;
  if (!input.ci)
    return {
      version: 1,
      reason: "review_comments",
      headSha: input.headSha,
      collectedAt: (input.now?.() ?? new Date()).toISOString(),
      reviewComments: input.reviewComments,
    };
  const budget = Math.min(
    CI_EVIDENCE_LIMITS.maxEvidenceBytes,
    MAX_COMBINED_EVIDENCE_BYTES - encodedLength(input.reviewComments),
  );
  return { ...fitEvidence(input.ci, budget), reviewComments: input.reviewComments };
}

const failedCheckSchema = z.object({
  kind: z.enum(["check_run", "status", "workflow_run"]),
  name: z.string().min(1),
  conclusion: z.string().nullish(),
});
const observationSchema = z.object({
  id: z.string().uuid(),
  session_id: z.string().uuid(),
  head_sha: z.string().regex(/^[a-f0-9]{40}$/),
  pr_epoch_id: z.string().uuid(),
  payload: z.object({
    allChecks: z.object({ failed: z.array(z.unknown()) }).passthrough(),
  }),
});

/** The observation's own failed-check list, bounded to the RPC's shape. */
function observedFailedChecks(failed: unknown[]): CiFailedCheckRef[] {
  const checks: CiFailedCheckRef[] = [];
  for (const raw of failed) {
    const parsed = failedCheckSchema.safeParse(raw);
    if (!parsed.success) continue;
    // Names are stored in the audit record and shown to members: the same
    // one-line sanitizing as the collected evidence.
    const name = sanitizeLabel(parsed.data.name, 200);
    if (!name) continue;
    checks.push({
      kind: parsed.data.kind,
      name,
      conclusion: parsed.data.conclusion
        ? sanitizeLabel(parsed.data.conclusion, 100) || null
        : null,
    });
    if (checks.length === 100) break;
  }
  return checks;
}

type Dependencies = {
  mintToken: typeof mintPrVerificationToken;
  collect: typeof collectCiFailureEvidence;
  collectReviewComments: typeof collectReviewCommentEvidence;
  resolveRunConfig: typeof resolveQueuedRunConfig;
  wake: () => Promise<void>;
  environment?: Record<string, string | undefined>;
};

/**
 * Production driver. Evidence is collected here, in the trusted worker, with a
 * read-only installation token; the agent sandbox only ever sees the rendered
 * evidence as untrusted prompt data. Every check that matters (hold, head,
 * observation, fence, budget) is re-validated by the start RPC under the
 * session lock, so this side only avoids wasted GitHub reads.
 */
export function createReviewRepairDriver(
  admin: AdminClient,
  dependencies: Partial<Dependencies> = {},
): ReviewRepairDriver {
  const deps: Dependencies = {
    mintToken: mintPrVerificationToken,
    collect: collectCiFailureEvidence,
    collectReviewComments: collectReviewCommentEvidence,
    resolveRunConfig: resolveQueuedRunConfig,
    wake: () => wakeWorker(),
    ...dependencies,
  };

  return {
    async options(sessionId) {
      const { data: session, error } = await admin
        .from("sessions")
        .select("pipeline_id, workspace_id")
        .eq("id", sessionId)
        .maybeSingle();
      if (error || !session?.pipeline_id) return {};
      const { data: settings, error: settingsError } = await admin
        .from("pipeline_review_ready_settings")
        .select("auto_repair_ci, auto_repair_review_comments, hold_until_review_ready")
        .eq("pipeline_id", session.pipeline_id)
        .eq("workspace_id", session.workspace_id)
        .maybeSingle();
      if (settingsError || !settings) return {};
      return {
        ci_failure: settings.hold_until_review_ready && settings.auto_repair_ci,
        review_comments:
          settings.hold_until_review_ready && settings.auto_repair_review_comments === true,
      };
    },

    async addressedReviewThreads(sessionId) {
      // Dispositions count while their repair started or completed: a repair
      // whose run failed or was superseded never published what it reported.
      const { data: repairs, error } = await admin
        .from("session_review_repairs")
        .select("id")
        .eq("session_id", sessionId)
        .in("outcome", ["started", "completed"])
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw new Error("Automatic repair history is unavailable.");
      const addressed = new Map<string, number>();
      if (!repairs?.length) return addressed;
      const { data: rows, error: rowsError } = await admin
        .from("session_review_thread_dispositions")
        .select("thread_id, last_comment_id")
        .eq("session_id", sessionId)
        .in(
          "repair_id",
          repairs.map((repair) => repair.id),
        )
        .not("disposition", "is", null)
        .limit(1000);
      if (rowsError) throw new Error("Review thread dispositions are unavailable.");
      for (const row of rows ?? []) {
        const watermark = Number(row.last_comment_id);
        if (!Number.isSafeInteger(watermark)) continue;
        addressed.set(row.thread_id, Math.max(addressed.get(row.thread_id) ?? 0, watermark));
      }
      return addressed;
    },

    async start({ sessionId, artifactId, observationId, decision, reviewThreads = [] }) {
      const { data: rawObservation, error: observationError } = await admin
        .from("session_pr_verification_observations")
        .select("id, session_id, head_sha, pr_epoch_id, payload")
        .eq("id", observationId)
        .maybeSingle();
      if (observationError) throw new Error("The review hold observation is unavailable.");
      const observation = observationSchema.safeParse(rawObservation);
      if (!observation.success || observation.data.session_id !== sessionId)
        return { outcome: "stale" };
      const headSha = observation.data.head_sha;
      const failedChecks = decision.reasons.includes("ci_failure")
        ? observedFailedChecks(observation.data.payload.allChecks.failed)
        : [];
      const threads = decision.reasons.includes("review_comments")
        ? reviewThreadRefs(reviewThreads)
        : [];
      if (!failedChecks.length && !threads.length) return { outcome: "not_applicable" };
      // `ci_failure` exactly when failed checks are included.
      const reason = failedChecks.length ? "ci_failure" : "review_comments";

      const { data: session, error: sessionError } = await admin
        .from("sessions")
        .select("id, workspace_id, current_stage_id, specification_stage_id")
        .eq("id", sessionId)
        .maybeSingle();
      if (sessionError || !session) throw new Error("The held session is unavailable.");

      // One repair per head: an already-fenced head skips GitHub entirely and
      // lets the RPC record the release.
      const { data: fenced, error: fenceError } = await admin
        .from("session_review_repairs")
        .select("id")
        .eq("session_id", sessionId)
        .eq("head_sha", headSha)
        .maybeSingle();
      if (fenceError) throw new Error("Automatic repair history is unavailable.");

      // A fenced head, or a specification stage the RPC refuses to repair,
      // skips GitHub entirely and lets the RPC record the release.
      const skipCode = fenced
        ? "already_attempted"
        : session.specification_stage_id === session.current_stage_id
          ? "repair_unsupported"
          : null;
      const collected = skipCode
        ? {
            ci: failedChecks.length ? fallbackEvidence(headSha, failedChecks, [skipCode]) : null,
            reviewComments: threads.length
              ? fallbackReviewCommentEvidence(threads, [skipCode])
              : null,
          }
        : await collect(sessionId, observation.data.pr_epoch_id, headSha, failedChecks, threads);
      const evidence = combineReviewRepairEvidence({ headSha, ...collected });
      const rendered = renderReviewRepairEvidenceWithCoverage(evidence);
      // A thread none of whose comments is in the text the agent gets cannot
      // be reported on: it gets no key, and stays for a later repair or the
      // human. A fenced or unsupported repair never runs, so it keeps them.
      const boundThreads = boundReviewThreadWatermarks(
        skipCode
          ? threads
          : threads.filter((thread) => (rendered.received?.get(thread.key) ?? null) !== null),
        rendered.received,
      );
      if (!failedChecks.length && !boundThreads.length) return { outcome: "not_applicable" };

      const runConfig = await deps.resolveRunConfig(admin, session, {
        stage: { stageId: session.current_stage_id },
      });
      const { data, error } = await admin.rpc("start_session_review_repair", {
        p_session_id: sessionId,
        p_artifact_id: artifactId,
        p_reason: reason,
        p_head_sha: headSha,
        p_observation_id: observationId,
        // The same bound the hold settlement applies; the RPC rejects over 16 KiB.
        p_blockers: storedReviewHoldBlockers(decision.blockers) as unknown as Json,
        p_failed_checks: failedChecks as unknown as Json,
        p_review_threads: boundThreads as unknown as Json,
        p_evidence: evidence as unknown as Json,
        p_rendered_feedback: rendered.text,
        p_agent_model_provider: runConfig.modelProvider,
        p_agent_model_name: runConfig.modelName,
        p_run_type: runConfig.runType,
      });
      if (error) throw new Error("Automatic repair could not be started.");
      const result = startResultSchema.parse(data);
      if (result.outcome === "started") await deps.wake().catch(() => undefined);
      return result;
    },
  };

  async function collect(
    sessionId: string,
    epochId: string,
    headSha: string,
    failedChecks: CiFailedCheckRef[],
    threads: ReviewThreadRef[],
  ): Promise<{ ci: CiFailureEvidence | null; reviewComments: ReviewCommentEvidence | null }> {
    const fallback = (code: string) => ({
      ci: failedChecks.length ? fallbackEvidence(headSha, failedChecks, [code]) : null,
      reviewComments: threads.length ? fallbackReviewCommentEvidence(threads, [code]) : null,
    });
    try {
      const { data: epoch, error: epochError } = await admin
        .from("session_pr_epochs")
        .select("session_id, repository_id, github_repository_id, repository_full_name")
        .eq("id", epochId)
        .maybeSingle();
      // A failed read is not proof that the repository is gone.
      if (epochError) return fallback("github_evidence_unavailable");
      if (!epoch || epoch.session_id !== sessionId || !epoch.repository_id)
        return fallback("github_repository_unavailable");
      const { data: repository, error: repositoryError } = await admin
        .from("github_repositories")
        .select("github_installation_id, repo_id, is_archived")
        .eq("id", epoch.repository_id)
        .maybeSingle();
      if (repositoryError) return fallback("github_evidence_unavailable");
      if (!repository || repository.repo_id !== epoch.github_repository_id)
        return fallback("github_repository_unavailable");
      const { data: installation, error: installationError } = await admin
        .from("github_installations")
        .select("installation_id, suspended")
        .eq("id", repository.github_installation_id)
        .maybeSingle();
      if (installationError) return fallback("github_evidence_unavailable");
      if (!installation || installation.suspended)
        return fallback("github_installation_unavailable");
      const signal = AbortSignal.timeout(50_000);
      const credential = await deps.mintToken({
        installationId: installation.installation_id,
        repositoryNumericId: epoch.github_repository_id,
        signal,
        environment: deps.environment,
      });
      const [ci, reviewComments] = await Promise.all([
        failedChecks.length
          ? deps.collect({
              token: credential.token,
              installationPermissions: credential.installationPermissions,
              repositoryFullName: epoch.repository_full_name,
              headSha,
              failedChecks,
              signal,
            })
          : null,
        threads.length
          ? deps.collectReviewComments({
              token: credential.token,
              threads,
              appSlug: credential.appSlug ?? null,
              signal,
            })
          : null,
      ]);
      return { ci, reviewComments };
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : "github_evidence_unavailable";
      return fallback(/^[a-z_]{1,64}$/.test(code) ? code : "github_evidence_unavailable");
    }
  }
}

/** Evidence made only of the observation's failed-check names. */
export function fallbackEvidence(
  headSha: string,
  failedChecks: CiFailedCheckRef[],
  errors: string[],
): CiFailureEvidence {
  return {
    version: 1,
    reason: "ci_failure",
    headSha,
    collectedAt: new Date().toISOString(),
    checks: [],
    omittedChecks: failedChecks.slice(0, 50),
    truncated: failedChecks.length > 50,
    errors,
  };
}

/**
 * Close repairs whose run ended: a published repair records `completed`, one
 * overtaken by other work `superseded`, and a failed or canceled repair run
 * returns the session to human review of the held artifact.
 */
export async function settleReviewRepairs(admin: AdminClient): Promise<number> {
  const { data, error } = await admin.rpc("settle_session_review_repairs", { p_limit: 20 });
  if (error) throw new Error("Automatic repairs could not be settled.");
  return data ?? 0;
}
