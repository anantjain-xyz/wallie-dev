import "server-only";

import {
  serializeSessionReviewData,
  type SessionDetailRpcPayload,
  type SessionAttachmentRpcRow,
} from "./review-data";
export { serializeSessionReviewData } from "./review-data";

import { notFound, redirect } from "next/navigation";

import type { SessionConnectionPullRequest } from "@/features/sessions/components/session-connections";
import type {
  SessionArtifactSummary,
  SessionPhaseCompletion,
  SessionPhaseStatus,
} from "@/features/sessions/types";
import type { WallieSessionRepository } from "@/features/wallie/types";
import { loadWorkflowInspectionHeader } from "@/lib/factory-workflows/inspection";
import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";
import type { MonitoringIncidentEvidence } from "@/lib/factory-monitoring/contracts";
import { loginPath, onboardingWorkspacePath, workspaceSessionDetailPath } from "@/lib/routes";
import { verifySupabaseAuthIdentity } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  approximatePayloadSizeBytes,
  type ServerTimingCollector,
  withServerTiming,
} from "@/lib/server-timing";
import { loadSessionReviewCapabilities } from "@/features/sessions/detail/review-capabilities";
import type { StageExecution } from "./stage-execution";

/**
 * Seeded session #18 was 10,603 bytes at the detail RPC before member and
 * activity data were added to the client boundary. Keep the critical review
 * contract below 4.5 KiB on that seed (a 57% reduction from the RPC alone).
 */
export const SESSION_REVIEW_PAYLOAD_TARGET_BYTES = 4_500;

export type SessionReviewStage = {
  description: string;
  id: string;
  name: string;
  position: number;
  slug: string;
};

export type SessionReviewPipeline = {
  stages: SessionReviewStage[];
};

export type SessionPromptAttachment = {
  contentType: string;
  fileName: string;
  id: string;
  position: number;
  sizeBytes: number;
};

export type SessionReviewSession = {
  archivedAt: string | null;
  artifacts: SessionArtifactSummary[];
  attachments: SessionPromptAttachment[];
  createdAt: string;
  currentArtifactId?: string | null;
  currentArtifactVersion: number | null;
  currentStageId: string;
  currentStageSlug: string;
  id: string;
  linearIssueId: string | null;
  linearIssueUrl: string | null;
  monitoring?: MonitoringIncidentEvidence;
  number: number;
  phaseCompletions: SessionPhaseCompletion[];
  phaseStatus: SessionPhaseStatus;
  pipeline: SessionReviewPipeline;
  promptMd: string;
  pullRequests: SessionConnectionPullRequest[];
  specificationStageId?: string | null;
  /** Client-only reconciliation metadata populated by mutation/realtime responses. */
  rejectionCount?: number;
  title: string;
  updatedAt: string;
};

/** The only session-detail data serialized into the critical client surface. */
export type SessionReviewData = {
  creatorDisplayName: string | null;
  factoryName?: string;
  retainedContent?: { canManage: boolean; erasedAt: string | null };
  session: SessionReviewSession;
  workspaceSlug: string;
};

export type SessionActivityContext = {
  repository: WallieSessionRepository | null;
  sessionGithubRepositoryId: string | null;
  sessionId: string;
  workspaceId: string;
};

export type SessionReviewRepository = {
  defaultBranch: string | null;
  fullName: string;
  htmlUrl: string;
};

export type SessionDetailPageData = {
  activityContext: SessionActivityContext;
  canReview: boolean;
  factoryId: string | null;
  failedStageSlug: string | null;
  hasFailedRun: boolean;
  latestRun: StageExecution | null;
  repository: SessionReviewRepository | null;
  review: SessionReviewData;
  workflowInspection: WorkflowInspectionHeader | null;
};

type SessionDetailRpcAccessMiss = {
  access: {
    hasAnyWorkspace: boolean;
  };
};

type SessionDetailRpcResult = SessionDetailRpcAccessMiss | SessionDetailRpcPayload;

type SessionReviewReturnQuery = Record<string, string | number | undefined>;

export async function loadSessionDetailPageData(
  workspaceSlug: string,
  sessionNumberValue: string,
  reviewReturnQuery?: SessionReviewReturnQuery,
): Promise<SessionDetailPageData> {
  const sessionNumber = Number(sessionNumberValue);
  if (!Number.isInteger(sessionNumber) || sessionNumber < 1) {
    notFound();
  }

  return withServerTiming(
    "sessions.detail.review",
    {
      sessionNumber,
      workspaceSlug,
    },
    (timing) =>
      loadSessionDetailPageDataWithTiming(workspaceSlug, sessionNumber, timing, reviewReturnQuery),
  );
}

async function loadSessionDetailPageDataWithTiming(
  workspaceSlug: string,
  sessionNumber: number,
  timing: ServerTimingCollector,
  reviewReturnQuery?: SessionReviewReturnQuery,
): Promise<SessionDetailPageData> {
  const supabase = await createSupabaseServerClient();
  // Verify the session JWT locally (JWKS) like the workspace layout does,
  // instead of a getUser() round trip to Supabase Auth. Trade-off: a revoked
  // session stays usable here until its access token expires (jwt_expiry).
  const [
    { identity: user },
    { data: rpcData, error: rpcError },
    { data: attachmentData, error: attachmentError },
  ] = await Promise.all([
    timing.segment(
      "auth.verify-claims",
      () => verifySupabaseAuthIdentity(supabase),
      (result) => ({
        authUserRequests: result.authUserRequests,
        claimsVerifications: result.claimsVerifications,
        method: result.method,
        rows: result.identity ? 1 : 0,
      }),
    ),
    timing.segment(
      "session-detail-rpc",
      () =>
        supabase.rpc("get_session_detail_page", {
          target_session_number: sessionNumber,
          target_workspace_slug: workspaceSlug,
        }),
      (result) => ({
        payloadBytes: approximatePayloadSizeBytes(result.data),
        rows: result.data ? 1 : 0,
      }),
    ),
    timing.segment(
      "session-attachments",
      () =>
        supabase.rpc("get_session_prompt_attachments", {
          target_session_number: sessionNumber,
          target_workspace_slug: workspaceSlug,
        }),
      (result) => ({ rows: result.data?.length ?? 0 }),
    ),
  ]);

  if (!user) {
    redirect(
      loginPath(workspaceSessionDetailPath(workspaceSlug, sessionNumber, reviewReturnQuery)),
    );
  }

  if (rpcError) throw rpcError;
  if (attachmentError) throw attachmentError;
  if (!rpcData) notFound();

  const payload = rpcData as SessionDetailRpcResult;
  if ("access" in payload) {
    if (!payload.access.hasAnyWorkspace) {
      redirect(onboardingWorkspacePath());
    }

    notFound();
  }

  if (!payload.session || !payload.activity) notFound();

  const review = serializeSessionReviewData(
    payload,
    (attachmentData ?? []) as SessionAttachmentRpcRow[],
  );
  const repository = serializeSessionReviewRepository(payload.activity.repository);
  const [capabilities, erasure, workflowInspection] = await Promise.all([
    timing.segment("review.authorization", () =>
      loadSessionReviewCapabilities({
        includeFactoryScope: true,
        memberUserId: user.id,
        sessionId: payload.session.id,
        stageId: payload.session.currentStageId,
        supabase,
        workspaceId: payload.activity.workspaceId,
      }),
    ),
    payload.session.archivedAt
      ? supabase.rpc("get_session_retained_content_erasure", {
          target_workspace_id: payload.activity.workspaceId,
          target_session_id: payload.session.id,
        })
      : null,
    timing.segment("workflow-inspection-header", () =>
      loadWorkflowInspectionHeader(supabase, payload.session.id),
    ),
  ]);
  if (capabilities.factoryName) review.factoryName = capabilities.factoryName;
  const erasedAt = erasure?.data?.erased_at ?? null;
  if (capabilities.canManageRetainedContent || erasedAt) {
    review.retainedContent = { canManage: capabilities.canManageRetainedContent, erasedAt };
  }

  await timing.segment("review-contract", () => review, {
    payloadBytes: approximatePayloadSizeBytes(review),
    targetBytes: SESSION_REVIEW_PAYLOAD_TARGET_BYTES,
  });

  return {
    activityContext: {
      repository: payload.activity.repository,
      sessionGithubRepositoryId: payload.activity.sessionGithubRepositoryId,
      sessionId: payload.activity.sessionId,
      workspaceId: payload.activity.workspaceId,
    },
    canReview: capabilities.canApprove,
    factoryId: capabilities.factoryId ?? null,
    failedStageSlug: capabilities.failedStageSlug,
    hasFailedRun: capabilities.hasFailedRun,
    latestRun: capabilities.latestRun,
    repository,
    review,
    workflowInspection,
  };
}

function serializeSessionReviewRepository(
  repository: WallieSessionRepository | null,
): SessionReviewRepository | null {
  if (!repository) return null;
  return {
    defaultBranch: repository.defaultBranch,
    fullName: repository.fullName,
    htmlUrl: repository.htmlUrl,
  };
}
