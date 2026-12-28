import { NextResponse } from "next/server";
import { z } from "zod";

import type {
  ExhaustedFeedbackReceipt,
  FeedbackReceipt,
  SessionMutationErrorCode,
  SessionMutationErrorResponse,
  SessionPhaseMutationResult,
} from "@/features/sessions/mutation-contracts";
import { handleApproval } from "@/lib/pipeline/approval";
import { followUpSessionCommand } from "@/lib/sessions/follow-up-command";
import { isSessionId } from "@/lib/sessions/session-id";
import { logServerFailure } from "@/lib/http/server-failure";
import { withActiveApprovers } from "@/lib/pipeline/approvers";
import { enforceRateLimit } from "@/lib/rate-limit";
import { withServerTiming, type ServerTimingCollector } from "@/lib/server-timing";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadPinnedFactoryExecution } from "@/lib/factory-definitions/runtime-definition";
import {
  querySessionPhaseState,
  resolveSessionPhaseState,
} from "@/features/sessions/phase-state.server";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { wakeWorkerAfterResponse } from "@/lib/worker/wake-after-response";

export const preferredRegion = "home";

type Params = { params: Promise<{ sessionId: string }> };

const FeedbackSubmissionSchema = z
  .object({
    requestId: z.string().uuid(),
    expectedReviewRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    selectedThreadIds: z
      .array(z.string().uuid())
      .max(20, "Select at most 20 inline threads.")
      .refine((ids) => new Set(ids).size === ids.length, "Select each inline thread only once."),
  })
  .strict();

const PhaseActionBodySchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    artifactId: z.string().uuid(),
    stageId: z.string().uuid(),
    feedbackText: z
      .string()
      .refine(
        (text) => Array.from(text).length <= 4000,
        "Whole-stage feedback must be at most 4,000 characters.",
      )
      .optional(),
    feedbackSubmission: FeedbackSubmissionSchema.optional(),
    expectedReviewRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    version: z.number().int().nonnegative().max(2147483647),
  })
  .strict()
  .refine((body) => body.action !== "approve" || body.expectedReviewRevision !== undefined, {
    message: "Refresh the review before approving.",
  })
  .refine((body) => !body.feedbackSubmission || body.action === "reject", {
    message: "Feedback submissions can only request changes.",
  });

function errorResponse(
  code: SessionMutationErrorCode,
  error: string,
  status: number,
  reason?: SessionMutationErrorResponse["reason"],
) {
  return NextResponse.json<SessionMutationErrorResponse>({ code, error, reason }, { status });
}

/** Backend text stays in the server log; the caller gets a fixed sentence. */
function readFailure(step: string, error: unknown) {
  logServerFailure(`phase-action ${step}`, error);
  return errorResponse("mutation_failed", "Couldn’t load this session. Try again.", 500);
}

export async function POST(request: Request, { params }: Params) {
  const { sessionId } = await params;
  return withServerTiming("session.phase-action", { sessionId }, async (timing) => {
    const { supabase, user } = await timing.segment("auth", async () => {
      const authenticatedClient = await createSupabaseServerClient();
      return {
        supabase: authenticatedClient,
        user: await getSupabaseUserOrNull(authenticatedClient),
      };
    });

    if (!user) {
      return errorResponse("unauthorized", "Unauthorized", 401);
    }

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return errorResponse("invalid_input", "Invalid JSON body", 400);
    }

    const parsed = PhaseActionBodySchema.safeParse(raw);
    if (!parsed.success) {
      return errorResponse(
        "invalid_input",
        parsed.error.issues[0]?.message ?? "Invalid request body",
        400,
      );
    }
    const body = parsed.data;

    if (!isSessionId(sessionId)) return errorResponse("not_found", "Session not found", 404);

    // Membership check via RLS: the server client can only read sessions the
    // current user can see through workspace_members. If the caller is not a
    // member, this returns null and we 404.
    const { data: sessionRow, error: sessionError } = await timing.segment("lookup", () =>
      supabase
        .from("sessions")
        .select(
          "id, workspace_id, factory_id, phase_status, current_stage_id, archived_at, execute_pinned_definition, factory_definition_revision_id",
        )
        .eq("id", sessionId)
        .maybeSingle(),
    );

    if (sessionError) return readFailure("session lookup", sessionError);
    if (!sessionRow) {
      return errorResponse("not_found", "Session not found", 404);
    }

    // An archived session is frozen: approving/rejecting must not advance or
    // re-run it. Block before any RPC mutation. Final approval also archives, so
    // the phase check below answers for a completed session.
    const immutableSubmission = body.action === "reject" && body.feedbackSubmission;
    if (sessionRow.archived_at && sessionRow.phase_status !== "approved" && !immutableSubmission) {
      return errorResponse("archived", "Session is archived.", 409);
    }

    if (sessionRow.phase_status !== "awaiting_review" && !immutableSubmission) {
      return errorResponse("invalid_state", "Session is not awaiting review.", 409);
    }

    const [gated, { data: memberRow, error: memberError }] = await Promise.all([
      timing.segment("rate-limit", () =>
        enforceRateLimit("phaseAction", `${sessionRow.workspace_id}:${user.id}`),
      ),
      timing.segment("authorization", () =>
        supabase
          .from("workspace_members")
          .select("id, role")
          .eq("workspace_id", sessionRow.workspace_id)
          .eq("user_id", user.id)
          .eq("kind", "human")
          .eq("is_active", true)
          .maybeSingle(),
      ),
    ]);

    if (gated.response) {
      return NextResponse.json(
        {
          code: "rate_limited" as const,
          error: "Rate limit exceeded. Please retry later.",
          retryAfterSeconds: gated.result.retryAfterSeconds,
        },
        { headers: gated.response.headers, status: 429 },
      );
    }

    if (memberError) return readFailure("membership lookup", memberError);
    if (!memberRow) {
      return errorResponse("forbidden", "Not a member of this workspace.", 403);
    }

    if (body.action === "approve") {
      // Belt-and-suspenders authz check: the RPC enforces this too, but doing it
      // here gives a clearer 403 ("not in approver list") instead of the RPC's
      // generic CAS-miss "stale or already reviewed" message.
      const refusal = await timing.segment("authorization.approver", () =>
        checkApproverAuthorization(sessionRow, memberRow.id, memberRow.role),
      );
      if (refusal) return refusal;

      const result = await timing.segment("mutation", () =>
        handleApproval({
          approverMemberId: memberRow.id,
          expectedArtifactId: body.artifactId,
          expectedReviewRevision: body.expectedReviewRevision!,
          expectedStageId: body.stageId,
          expectedWorkspaceId: sessionRow.workspace_id,
          sessionId: sessionRow.id,
          version: body.version,
          wake: wakeWorkerAfterResponse,
        }),
      );
      if (!result.success) {
        const stopped = stoppedWorkflowError(result, "approve");
        if (stopped) return stopped;
        if (result.errorCode === "42501") {
          return errorResponse("forbidden", "You do not have access to approve this stage.", 403);
        }
        if (result.errorCode === "PT422") {
          return errorResponse(
            "invalid_state",
            "Request a scope revision with acceptance criteria supported by the retained evidence.",
            422,
            "scope_revision",
          );
        }
        if (result.errorCode === "PT423") {
          return errorResponse(
            "invalid_state",
            "Answer the current clarification before approving.",
            409,
            "unanswered_clarification",
          );
        }
        if (result.errorCode === "PT409") {
          if (result.error === "The selected workflow is waiting for checkpoint enrollment.") {
            return errorResponse(
              "invalid_state",
              "The workflow is still starting. Refresh this review after it starts, then approve.",
              409,
              "workflow_starting",
            );
          }
          return errorResponse(
            "blocking_review",
            "Resolve or supersede open blocking requests before approving.",
            409,
          );
        }
        if (result.errorCode === "PT428")
          return errorResponse(
            "pr_readiness",
            "Delivery readiness isn’t confirmed. Refresh verification before approving.",
            409,
          );
        if (result.errorCode === "approval_preparation_failed")
          return errorResponse("mutation_failed", "Couldn’t prepare the next stage.", 422);
        if (!result.errorCode || result.errorCode === "PT412" || result.errorCode === "40001")
          return errorResponse(
            "stale_version",
            "This review changed. Refresh the review before approving.",
            409,
          );
        return errorResponse("mutation_failed", "Couldn’t confirm the approval.", 500);
      }
      return loadMutationResult(supabase, timing, sessionRow.id);
    }

    if (body.action === "reject") {
      const feedbackText = (body.feedbackText ?? "").trim();
      if (!feedbackText && !body.feedbackSubmission?.selectedThreadIds.length) {
        return errorResponse("invalid_input", "Feedback is required", 400);
      }
      const result = await timing.segment("mutation", () =>
        followUpSessionCommand({
          expectedArtifactId: body.artifactId,
          expectedStageId: body.stageId,
          expectedWorkspaceId: sessionRow.workspace_id,
          factoryId: sessionRow.factory_id,
          feedbackText,
          ...(body.feedbackSubmission ? { feedbackSubmission: body.feedbackSubmission } : {}),
          requestedByMemberId: memberRow.id,
          sessionId: sessionRow.id,
          version: body.version,
          wake: wakeWorkerAfterResponse,
        }),
      );
      if (!result.success) {
        const stopped = stoppedWorkflowError(result, "request changes");
        if (stopped) return stopped;
        if (
          result.errorCode === "PT409" &&
          result.error ===
            "The preparation artifact cannot be rejected after its workflow has started."
        ) {
          return errorResponse(
            "mutation_conflict",
            "This preparation is already part of the workflow. An approver can continue it. To revise the preparation, start a new session.",
            409,
            "workflow_started",
          );
        }
        const scopeError = feedbackScopeError(result.errorCode);
        if (scopeError) return scopeError;
        if (body.feedbackSubmission) return feedbackSubmissionError(result.errorCode, result.error);
        return rejectionError(result.errorCode, result.error);
      }
      return loadMutationResult(supabase, timing, sessionRow.id, feedbackReceipt(result));
    }

    return errorResponse("invalid_input", "Unknown action", 400);
  });
}

/** A stopped workflow refuses every new job; the refusal's detail says how it stopped. */
function stoppedWorkflowError(
  { errorCode, errorDetail }: { errorCode?: string; errorDetail?: string },
  decision: "approve" | "request changes",
) {
  if (errorCode !== "PT409") return null;
  if (errorDetail === "workflow_paused")
    return errorResponse(
      "invalid_state",
      `The workflow is paused. A factory manager must resume it before you can ${decision}.`,
      409,
      "workflow_paused",
    );
  if (errorDetail === "workflow_canceled")
    return errorResponse(
      "invalid_state",
      "The workflow was canceled, so no more stages can run. Start a new session to continue.",
      409,
      "workflow_canceled",
    );
  return null;
}

function feedbackScopeError(code: string | undefined) {
  if (code === "42501")
    return errorResponse("forbidden", "Active human workspace membership is required.", 403);
  if (code === "PT409")
    return errorResponse(
      "mutation_conflict",
      "Factory access is changing. Retry feedback submission.",
      409,
    );
  if (code === "PT404" || code === "P0002")
    return errorResponse("not_found", "Session not found", 404);
  return null;
}

/** Database batch errors use fixed messages, never echoed comment or anchor text. */
function feedbackSubmissionError(code: string | undefined, message: string | undefined) {
  if (code === "40001" || code === "PT412" || code === "55000")
    return errorResponse(
      "stale_version",
      "This artifact or review changed. Refresh comments before submitting again.",
      409,
    );
  if (code === "23505")
    return errorResponse(
      "mutation_conflict",
      "This request was already submitted with different feedback. Refresh the review.",
      409,
    );
  if (code === "22001")
    return errorResponse(
      "invalid_input",
      message ?? "Feedback batch exceeds its limits. Select fewer threads or shorten your note.",
      400,
    );
  if (["22023", "22P02", "23514", "23503"].includes(code ?? ""))
    return errorResponse(
      "invalid_input",
      "Selected feedback is invalid or unavailable for this artifact. Refresh comments and select them again.",
      400,
    );
  return errorResponse(
    "mutation_failed",
    "Could not submit feedback. Your draft is retained; retry with the same request.",
    500,
  );
}

function rejectionError(code: string | undefined, message: string | undefined) {
  if (code === "40001" || code === "PT412" || isStaleVersionError(message))
    return errorResponse(
      "stale_version",
      "This review changed. Refresh the review before requesting changes.",
      409,
    );
  // A specification needs `feedbackSubmission`; without it the RPC refuses every retry.
  if (code === "22023")
    return errorResponse(
      "invalid_input",
      "Send this feedback with the review it answers. Refresh the review before requesting changes.",
      400,
    );
  if (code === "55000")
    return errorResponse(
      "mutation_conflict",
      "This session no longer accepts changes to this stage. Refresh the session.",
      409,
    );
  logServerFailure("phase-action rejection", { code, message });
  // Without a code, the rerun's configuration could not be resolved and nothing was written.
  if (code === undefined)
    return errorResponse("mutation_failed", "Couldn’t prepare the stage to run again.", 422);
  return errorResponse("mutation_failed", "Couldn’t confirm the request for changes.", 500);
}

function isStaleVersionError(error: string | undefined) {
  return error?.includes("Version mismatch") || error?.includes("raced with another update");
}

/** Identifies stored feedback: with the rerun it queued, or without one once the budget ran out. */
function feedbackReceipt(result: {
  feedbackBatchId?: string;
  jobId?: string | null;
  revisionRunId?: string | null;
}): FeedbackReceipt | ExhaustedFeedbackReceipt | undefined {
  const { feedbackBatchId, jobId, revisionRunId } = result;
  if (!feedbackBatchId) return undefined;
  if (jobId && revisionRunId)
    return {
      feedbackBatchId,
      revisionJobId: jobId,
      revisionRunId,
      revisionGeneration: jobId,
    };
  // reject_session_stage queues neither job nor run only when the budget refused the rerun.
  return jobId === null && revisionRunId === null
    ? { feedbackBatchId, executionExhausted: true }
    : undefined;
}

async function loadMutationResult(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  timing: ServerTimingCollector,
  sessionId: string,
  receipt?: FeedbackReceipt | ExhaustedFeedbackReceipt,
) {
  const { data, error } = await timing.segment("mutation.result", () =>
    querySessionPhaseState(supabase, sessionId).single(),
  );
  const result = data && !error ? await resolveSessionPhaseState(supabase, data) : null;
  if (!result) {
    if (receipt) {
      return NextResponse.json({ ...receipt, reconciliationRequired: true }, { status: 202 });
    }
    return errorResponse("reconciliation_required", "Couldn’t confirm the session action.", 500);
  }

  return NextResponse.json<SessionPhaseMutationResult>({
    ...receipt,
    ...result,
  });
}

async function checkApproverAuthorization(
  session: Parameters<typeof loadPinnedFactoryExecution>[1] & { current_stage_id: string },
  memberId: string,
  memberRole: string,
): Promise<Response | null> {
  const refuse = (reason: string) => errorResponse("forbidden", reason, 403);
  // Use the admin client to read the stage's approver list. RLS would also
  // allow this read for the current user, but using admin keeps a single code
  // path regardless of who the caller is.
  const admin = createSupabaseAdminClient();
  const pinned = await loadPinnedFactoryExecution(admin, session);
  const admittedStage = pinned?.stages.find(({ id }) => id === session.current_stage_id);
  const pinnedStage =
    admittedStage && (await withActiveApprovers(admin, session.workspace_id, admittedStage));
  const { data: stage, error } = pinned
    ? {
        data: pinnedStage && {
          anyone_can_approve: pinnedStage.anyoneCanApprove,
          approver_member_ids: pinnedStage.approverMemberIds,
          name: pinnedStage.name,
        },
        error: null,
      }
    : await admin
        .from("pipeline_stages")
        .select("anyone_can_approve, approver_member_ids, name")
        .eq("id", session.current_stage_id)
        .eq("workspace_id", session.workspace_id)
        .maybeSingle();

  if (error) return readFailure("approver lookup", error);
  if (!stage) return refuse("Stage not found.");

  if (stage.anyone_can_approve) return null;

  const approvers = stage.approver_member_ids ?? [];
  if (approvers.length > 0) {
    if (!approvers.includes(memberId)) {
      return refuse(`You are not authorized to approve the ${stage.name} stage.`);
    }
    return null;
  }

  // Nobody listed, or nobody listed is still a member: fall back to workspace owners/admins.
  if (memberRole !== "owner" && memberRole !== "admin") {
    return refuse(
      `Only workspace owners and admins can approve the ${stage.name} stage (no active approver is listed).`,
    );
  }
  return null;
}
