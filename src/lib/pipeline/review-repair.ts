import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  collectCiFailureEvidence,
  renderCiFailureEvidence,
  sanitizeLabel,
  type CiFailedCheckRef,
  type CiFailureEvidence,
} from "@/features/github/ci-failure-evidence";
import { mintPrVerificationToken } from "@/features/github/pr-verification-auth";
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
export type ReviewRepairStartOutcome = (typeof REVIEW_REPAIR_START_OUTCOMES)[number];

const startResultSchema = z.object({
  outcome: z.enum(REVIEW_REPAIR_START_OUTCOMES),
  repairId: z.string().uuid().nullish(),
  jobId: z.string().uuid().nullish(),
  runId: z.string().uuid().nullish(),
});
/**
 * The RPC's outcomes, plus `not_applicable`: the consumed observation carries
 * no failed check the RPC could accept, so no repair can ever start for it and
 * the hold settles exactly as without repair.
 */
export type ReviewRepairStartResult =
  | z.infer<typeof startResultSchema>
  | { outcome: "not_applicable"; repairId?: never; jobId?: never; runId?: never };

/** What the hold reconciler needs from automatic repair; injected so both runtimes share it. */
export type ReviewRepairDriver = {
  /** The repair reasons the session's pipeline opted into. */
  options(sessionId: string): Promise<ReviewReadyRepairOptions>;
  start(input: {
    sessionId: string;
    artifactId: string;
    observationId: string;
    decision: ReviewRepairDecision;
  }): Promise<ReviewRepairStartResult>;
};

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
        .select("auto_repair_ci, hold_until_review_ready")
        .eq("pipeline_id", session.pipeline_id)
        .eq("workspace_id", session.workspace_id)
        .maybeSingle();
      if (settingsError || !settings) return {};
      return { ci_failure: settings.hold_until_review_ready && settings.auto_repair_ci };
    },

    async start({ sessionId, artifactId, observationId, decision }) {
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
      const failedChecks = observedFailedChecks(observation.data.payload.allChecks.failed);
      if (!failedChecks.length) return { outcome: "not_applicable" };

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
      let evidence: CiFailureEvidence;
      if (fenced) evidence = fallbackEvidence(headSha, failedChecks, ["already_attempted"]);
      else if (session.specification_stage_id === session.current_stage_id)
        evidence = fallbackEvidence(headSha, failedChecks, ["repair_unsupported"]);
      else evidence = await collect(sessionId, observation.data.pr_epoch_id, headSha, failedChecks);

      const runConfig = await deps.resolveRunConfig(admin, session, {
        stage: { stageId: session.current_stage_id },
      });
      const { data, error } = await admin.rpc("start_session_review_repair", {
        p_session_id: sessionId,
        p_artifact_id: artifactId,
        p_reason: decision.reason,
        p_head_sha: headSha,
        p_observation_id: observationId,
        // The same bound the hold settlement applies; the RPC rejects over 16 KiB.
        p_blockers: storedReviewHoldBlockers(decision.blockers) as unknown as Json,
        p_failed_checks: failedChecks as unknown as Json,
        p_evidence: evidence as unknown as Json,
        p_rendered_feedback: renderCiFailureEvidence(evidence),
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
  ): Promise<CiFailureEvidence> {
    try {
      const { data: epoch } = await admin
        .from("session_pr_epochs")
        .select("session_id, repository_id, github_repository_id, repository_full_name")
        .eq("id", epochId)
        .maybeSingle();
      if (!epoch || epoch.session_id !== sessionId || !epoch.repository_id)
        return fallbackEvidence(headSha, failedChecks, ["github_repository_unavailable"]);
      const { data: repository } = await admin
        .from("github_repositories")
        .select("github_installation_id, repo_id, is_archived")
        .eq("id", epoch.repository_id)
        .maybeSingle();
      if (!repository || repository.repo_id !== epoch.github_repository_id)
        return fallbackEvidence(headSha, failedChecks, ["github_repository_unavailable"]);
      const { data: installation } = await admin
        .from("github_installations")
        .select("installation_id, suspended")
        .eq("id", repository.github_installation_id)
        .maybeSingle();
      if (!installation || installation.suspended)
        return fallbackEvidence(headSha, failedChecks, ["github_installation_unavailable"]);
      const signal = AbortSignal.timeout(50_000);
      const credential = await deps.mintToken({
        installationId: installation.installation_id,
        repositoryNumericId: epoch.github_repository_id,
        signal,
        environment: deps.environment,
      });
      return await deps.collect({
        ...credential,
        repositoryFullName: epoch.repository_full_name,
        headSha,
        failedChecks,
        signal,
      });
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : "github_evidence_unavailable";
      return fallbackEvidence(headSha, failedChecks, [
        /^[a-z_]{1,64}$/.test(code) ? code : "github_evidence_unavailable",
      ]);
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
