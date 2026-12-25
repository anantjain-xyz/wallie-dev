import { Suspense } from "react";
import { notFound } from "next/navigation";

import { WorkspaceScopeHandoff } from "@/components/app-shell/workspace-scope-context";
import { loadWorkspaceResourceScope } from "@/components/app-shell/workspace-scope.server";
import { MarkdownContent } from "@/components/shared/markdown-content";
import {
  mayContainEvidenceLinks,
  renderMarkdown,
} from "@/components/shared/markdown-content.server";
import { containsOutlineHeading } from "@/components/shared/markdown-headings";
import {
  SessionActivity,
  SessionActivityFallback,
} from "@/features/sessions/detail/session-activity";
import { loadSessionDetailPageData } from "@/features/sessions/detail/data";
import { loadApprovalSummary } from "@/features/sessions/review/approval-summary";
import { SessionDetailPageClient } from "@/features/sessions/detail/session-detail-page-client";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import { parseSessionBrowseReturn } from "@/lib/sessions/browse-return";
import { workspaceSessionDetailPath } from "@/lib/routes";
import {
  parseSessionReviewTarget,
  sessionReviewQuery,
  type ExactSessionReviewTarget,
  type RequestedSessionReviewTarget,
} from "@/lib/sessions/review-link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { loadArtifactEvidenceLinks } from "@/lib/validation-evidence/artifact-links";

type SessionDetailPageProps = {
  params: Promise<{
    sessionNumber: string;
    workspaceSlug: string;
  }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

async function loadExactReview(
  data: Awaited<ReturnType<typeof loadSessionDetailPageData>>,
  requested: RequestedSessionReviewTarget,
) {
  const supabase = await createSupabaseServerClient();
  const { workspaceId, sessionId } = data.activityContext;
  let lookup = supabase
    .from("session_artifacts")
    .select("id, stage_id, stage_slug, version, artifact_json, created_at")
    .eq("workspace_id", workspaceId)
    .eq("session_id", sessionId)
    .eq("id", requested.artifactId)
    .eq("stage_slug", requested.stageSlug)
    .eq("version", requested.artifactVersion);
  if (requested.stageId) lookup = lookup.eq("stage_id", requested.stageId);
  const { data: artifact, error } = await lookup.maybeSingle();
  if (error) throw new Error("Could not read the exact review artifact.");
  if (!artifact?.stage_id) notFound();

  if (requested.clarificationId) {
    const { data: question, error: questionError } = await supabase
      .from("session_specification_clarifications")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("session_id", sessionId)
      .eq("stage_id", artifact.stage_id)
      .eq("artifact_id", artifact.id)
      .eq("artifact_version", artifact.version)
      .eq("id", requested.clarificationId)
      .maybeSingle();
    if (questionError) throw new Error("Could not read the exact clarification.");
    if (!question) notFound();
  }

  const target: ExactSessionReviewTarget = { ...requested, stageId: artifact.stage_id };
  return {
    target,
    artifact: {
      id: artifact.id,
      stageSlug: artifact.stage_slug,
      version: artifact.version,
      payload: artifact.artifact_json,
      createdAt: artifact.created_at,
    },
  };
}

async function loadDisplayedArtifact(
  data: Awaited<ReturnType<typeof loadSessionDetailPageData>>,
  requested: RequestedSessionReviewTarget | null,
) {
  const exactReview = requested ? await loadExactReview(data, requested) : null;
  const latestArtifact =
    exactReview?.artifact ??
    data.review.session.artifacts.find(
      (artifact) => artifact.id === data.review.session.currentArtifactId,
    ) ??
    null;
  const evidenceLinks =
    latestArtifact?.id &&
    typeof latestArtifact.payload === "string" &&
    mayContainEvidenceLinks(latestArtifact.payload)
      ? await loadArtifactEvidenceLinks({
          supabase: await createSupabaseServerClient(),
          ...data.activityContext,
          artifactId: latestArtifact.id,
        })
      : undefined;
  return { evidenceLinks, exactReview, latestArtifact };
}

/**
 * Read the summary that gates Approve with the page, so the decision is ready at
 * hydration instead of after a client round trip. The client still rechecks it in the
 * background, and approval re-validates the review revision under the lock. Any failure
 * falls back to that client fetch.
 */
async function loadInitialApprovalReview(
  data: Awaited<ReturnType<typeof loadSessionDetailPageData>>,
) {
  const { session } = data.review;
  if (
    !data.canReview ||
    data.hasFailedRun ||
    session.archivedAt ||
    session.phaseStatus !== "awaiting_review" ||
    !session.currentArtifactId
  )
    return null;
  try {
    const supabase = await createSupabaseServerClient();
    // Capture the token before the count: concurrent changes invalidate approval.
    const { data: row, error } = await supabase
      .from("sessions")
      .select("id, workspace_id, artifact_review_revision")
      .eq("id", session.id)
      .maybeSingle();
    if (error || !row) return null;
    const value = await loadApprovalSummary(supabase, row, { includeBlockingTarget: true });
    return { artifactId: session.currentArtifactId, value };
  } catch {
    return null;
  }
}

export default async function SessionDetailPage({ params, searchParams }: SessionDetailPageProps) {
  const { sessionNumber, workspaceSlug } = await params;
  const query = (await searchParams) ?? {};
  const browseReturn = parseSessionBrowseReturn(workspaceSlug, query.returnTo);
  const request = parseSessionReviewTarget(query);
  if (request.kind === "invalid") notFound();
  // The scope snapshot needs only the workspace context and factory options,
  // so start both now instead of after the session data, exact review and
  // evidence links resolve. Both loaders are request-cached, so the awaited
  // scope call below reuses these promises. The session data still decides login,
  // onboarding and not-found outcomes first, so a rejection here is only
  // surfaced if the page gets that far.
  Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
  ]).catch(() => undefined);
  const data =
    request.kind === "exact"
      ? await loadSessionDetailPageData(workspaceSlug, sessionNumber, {
          ...sessionReviewQuery(request.target),
          returnTo: browseReturn?.href,
        })
      : await loadSessionDetailPageData(
          workspaceSlug,
          sessionNumber,
          browseReturn ? { returnTo: browseReturn.href } : undefined,
        );
  const [{ exactReview, latestArtifact, evidenceLinks }, snapshot, initialApprovalReview] =
    await Promise.all([
      loadDisplayedArtifact(data, request.kind === "exact" ? request.target : null),
      loadWorkspaceResourceScope({
        factoryId: data.factoryId,
        pathname: workspaceSessionDetailPath(workspaceSlug, sessionNumber),
        workspaceSlug,
      }),
      loadInitialApprovalReview(data),
    ]);
  const initialNow = new Date().toISOString();
  const initialFormattedArtifactKey = latestArtifact
    ? `${data.review.session.id}:${latestArtifact.stageSlug}:${latestArtifact.id ? `id:${latestArtifact.id}` : latestArtifact.version}`
    : null;
  const initialArtifactHtml =
    latestArtifact && typeof latestArtifact.payload === "string"
      ? renderMarkdown(latestArtifact.payload, true, evidenceLinks).bodyHtml
      : null;
  const initialFormattedArtifact =
    initialArtifactHtml === null ? null : <MarkdownContent html={initialArtifactHtml} />;

  return (
    <>
      <WorkspaceScopeHandoff snapshot={snapshot} />
      <SessionDetailPageClient
        browseReturn={browseReturn}
        activity={
          <Suspense fallback={<SessionActivityFallback />}>
            <SessionActivity
              archivedAt={data.review.session.archivedAt}
              context={data.activityContext}
              initialNow={initialNow}
              workspaceSlug={data.review.workspaceSlug}
            />
          </Suspense>
        }
        archivedFactory={
          snapshot.scope.kind === "factory" && snapshot.scope.factory.status === "archived"
        }
        canReview={data.canReview}
        failedStageSlug={data.failedStageSlug}
        hasFailedRun={data.hasFailedRun}
        initialApprovalReview={initialApprovalReview}
        latestRun={data.latestRun}
        initialData={
          snapshot.scope.kind === "factory"
            ? { ...data.review, factoryName: undefined }
            : data.review
        }
        initialNow={initialNow}
        initialFormattedArtifact={initialFormattedArtifact}
        initialFormattedArtifactKey={initialFormattedArtifactKey}
        initialArtifactHasHeadings={
          initialArtifactHtml !== null && containsOutlineHeading(initialArtifactHtml)
        }
        initialExactReviewTarget={exactReview?.target}
        repository={data.repository}
        workflowInspection={data.workflowInspection ?? undefined}
      />
    </>
  );
}
