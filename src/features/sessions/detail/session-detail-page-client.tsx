"use client";

import dynamic from "next/dynamic";
import {
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";

import { Button } from "@/components/ui/button";
import { PAGE_HEADER_TITLE_CLASS, PageContainer } from "@/components/ui/page-shell";
import { ArchiveIcon } from "@/components/shared/icons/archive-icon";
import { Spinner } from "@/components/shared/spinner";
import { VisibleInteractionBoundary } from "@/components/telemetry/visible-interaction-boundary";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import {
  SessionExecutionProvider,
  useStageExecution,
} from "@/features/sessions/detail/execution-summary";
import { useOptionalToast } from "@/components/ui/toast";
import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";
import {
  archiveSessionFromClient,
  describeArchiveError,
  isExhaustedFeedbackReceipt,
  isSessionPhaseMutationResult,
  loadSessionStateFromClient,
  unarchiveSessionFromClient,
  updateSessionTitleFromClient,
} from "@/features/sessions/client";
import {
  ARTIFACT_ID_PARAM,
  ARTIFACT_STAGE_PARAM,
  ARTIFACT_VERSION_PARAM,
  ArtifactPanel,
} from "@/features/sessions/detail/artifact-panel";
import type {
  SessionReviewData,
  SessionReviewRepository,
  SessionReviewSession,
} from "@/features/sessions/detail/data";
import { SessionRefreshContext } from "@/features/sessions/detail/session-refresh-context";
import { useRealtimeRecovery } from "@/features/wallie/realtime-recovery-context";
import {
  RECORDING_EVIDENCE_PARAM,
  SCREENSHOT_EVIDENCE_PARAM,
} from "@/features/wallie/browser-evidence-contracts";
import { RecoveryDeferredError } from "@/features/wallie/realtime-recovery";
import { resolveReviewMode } from "@/features/sessions/detail/review-mode";
import { SessionActivityArchivedAtProvider } from "@/features/sessions/detail/session-activity-client";
import { SessionDetailHeader, sessionMetaStatus } from "./session-detail-header";
import { SESSION_CONTEXT_ID, SessionInspector } from "./session-inspector";
import { ArchivedRetentionActions } from "./archived-retention-actions";
import { useApprovalReview, type ApprovalReview } from "./use-approval-review";
import { useReviewEvidence } from "./use-review-evidence";
import { useSessionPrMerge } from "./use-session-pr-merge";
import { SessionStageWorkspace } from "./session-stage-workspace";
import {
  ArtifactTableOfContents,
  ArtifactTableOfContentsPlaceholder,
} from "./artifact-table-of-contents";
import { SESSION_REVIEW_DECISION_ID, SessionReviewHandoff } from "./session-review-handoff";
import { SessionSpecificationControl, useSessionSpecification } from "./session-specification";
import { SessionActivityPresentationProvider } from "./session-activity-presentation";
import { SessionCompletionSummary } from "@/features/sessions/detail/session-completion-summary";
import { SessionPullRequestBanner } from "@/features/sessions/detail/session-pull-request-banner";
import { SessionReviewRepairs } from "@/features/sessions/detail/session-review-repairs";
import { SessionReviewEvidenceView } from "@/features/sessions/detail/session-review-evidence";
import { isWallieRunActiveStatus } from "@/features/wallie/utils";
import {
  SessionReviewBar,
  type SessionFeedbackActionOutcome,
  type SessionFeedbackSubmission,
  type SessionReviewArtifact,
} from "@/features/sessions/detail/session-review-bar";
import type { DisplayedArtifactIdentity } from "./artifact-panel";
import {
  buildStageTimeline,
  StageTimeline,
  stageTimelineDisplayLabel,
} from "@/features/sessions/detail/stage-timeline";
import type {
  SessionMutationErrorResponse,
  SessionMutationStage,
  ExhaustedFeedbackReceipt,
  SessionPhaseMutationResult,
} from "@/features/sessions/mutation-contracts";
import {
  SessionWriteResponseError,
  isUnconfirmedSessionWrite,
  sessionWriteRejection,
} from "@/features/sessions/write-outcome";
import {
  reconcileSessionRecoverySnapshot,
  mergeArtifactRealtimeRow,
  mergeCompletionRealtimeRow,
  mergeSessionRealtimeRow,
  removeArtifactRealtimeRow,
  removeCompletionRealtimeRow,
  removePullRequestRealtimeRow,
} from "@/features/sessions/detail/realtime";
import {
  applySessionMutationPatch,
  compareSessionTimestamps,
  reconcileSessionMutationPatch,
  rollbackSessionMutationPatch,
  runOptimisticMutation,
  sameCompletionStage,
  type SessionMutationPatch,
} from "@/features/sessions/optimistic";
import type { SessionArtifactSummary } from "@/features/sessions/types";
import type { MarkdownHeading } from "@/components/shared/markdown-headings";
import reviewLayout from "./session-review-layout.module.css";
import { sessionReviewReadOnlyReason } from "@/features/sessions/review/comment-access";
import { publishArtifactFeedbackSubmission } from "@/features/sessions/review/submission-events";
import type { Database, Tables } from "@/lib/supabase/database.types";

import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";
import { withoutSessionPrefetchParam } from "@/lib/performance/session-prefetch";
import { workspaceSessionDetailPath, workspaceSessionsPath } from "@/lib/routes";
import type { ExactSessionReviewTarget } from "@/lib/sessions/review-link";
import type { parseSessionBrowseReturn } from "@/lib/sessions/browse-return";
import { finishInteraction, startInteraction } from "@/lib/telemetry/interaction-rum";
import { cn } from "@/lib/utils";

import { newerStageExecution, parseStageExecution, type StageExecution } from "./stage-execution";

// Opened from the phone header's Details control; loaded on first open.
const SessionDetailsSheet = dynamic(() =>
  import("./session-details-sheet").then(({ SessionDetailsSheet }) => SessionDetailsSheet),
);

// Only run-focused stages show it; review pages don't ship it.
const SessionStageStatus = dynamic(() =>
  import("./session-stage-status").then(({ SessionStageStatus }) => SessionStageStatus),
);

type FeedbackReceipt = {
  feedbackBatchId: string;
  revisionJobId: string;
  revisionRunId: string;
  revisionGeneration: string;
};

type AcceptedFeedbackReceipt = (FeedbackReceipt | ExhaustedFeedbackReceipt) & {
  reconciliationRequired: true;
};

type FeedbackAnswer = Partial<FeedbackReceipt> & {
  executionExhausted?: boolean;
  reconciliationRequired?: boolean;
};

function isFeedbackReceipt(receipt: Partial<FeedbackReceipt> | null): receipt is FeedbackReceipt {
  return (
    receipt !== null &&
    [receipt.feedbackBatchId, receipt.revisionJobId, receipt.revisionRunId].every(
      (id) => typeof id === "string" && id.length > 0,
    ) &&
    receipt.revisionGeneration === receipt.revisionJobId
  );
}

function isAcceptedFeedbackReceipt(
  receipt: FeedbackAnswer | null,
): receipt is AcceptedFeedbackReceipt {
  return (
    receipt?.reconciliationRequired === true &&
    (isFeedbackReceipt(receipt) || isExhaustedFeedbackReceipt(receipt))
  );
}

function describeReviewRejection(error: unknown, action: "approve" | "reject") {
  if (error instanceof SessionWriteResponseError) {
    switch (error.code) {
      case "stale_version":
        return action === "approve"
          ? "This review changed. Refresh the review before approving."
          : "The artifact or review changed. Check the latest version before sending feedback.";
      case "pr_readiness":
        return "Delivery readiness isn’t confirmed. Refresh verification before approving.";
      case "blocking_review":
        return "Resolve or supersede open blocking requests before approving.";
      case "scope_revision":
        return "Request a scope revision with acceptance criteria supported by the retained evidence.";
      case "unanswered_clarification":
        return "Answer this question before approving the specification.";
      case "workflow_starting":
        return "The workflow is still starting. Refresh this review after it starts, then approve.";
      case "workflow_started":
        return "This preparation is already part of the workflow. To revise it, start a new session.";
      case "archived":
        return "This archived session is read-only.";
      case "invalid_input":
        if (action === "reject") return "Check your note and selected threads before sending.";
        break;
    }
  }
  return sessionWriteRejection(error) ?? "Refresh the review before trying again.";
}

type SessionDetailPageClientProps = {
  activity: ReactNode;
  /** The server refuses workflow changes in an archived factory. */
  archivedFactory?: boolean;
  browseReturn?: ReturnType<typeof parseSessionBrowseReturn>;
  canReview?: boolean;
  failedStageSlug?: string | null;
  hasFailedRun?: boolean;
  latestRun?: StageExecution | null;
  /** The approval summary read with the HTML, so the decision needs no fetch to enable. */
  initialApprovalReview?: { artifactId: string; value: ApprovalReview } | null;
  initialData: SessionReviewData;
  initialExactReviewTarget?: ExactSessionReviewTarget | null;
  initialFormattedArtifact: ReactNode | null;
  initialFormattedArtifactKey: string | null;
  /** Reserves the outline rail in server HTML; the outline itself is read from the DOM. */
  initialArtifactHasHeadings?: boolean;
  initialNow?: string;
  repository?: SessionReviewRepository | null;
  workflowInspection?: WorkflowInspectionHeader;
};

type ArchiveUndoVersion = {
  archivedAt: string;
};

function isCurrentArchiveVersion(
  session: Pick<SessionReviewSession, "archivedAt">,
  version: ArchiveUndoVersion,
) {
  return session.archivedAt === version.archivedAt;
}

function stageIndex(pipeline: SessionReviewSession["pipeline"], stageSlug: string): number {
  return pipeline.stages.findIndex((stage) => stage.slug === stageSlug);
}

function mergeSessionReviewStage(
  session: SessionReviewSession,
  stage: SessionMutationStage,
): SessionReviewSession {
  const existingStage = session.pipeline.stages.find((current) => current.id === stage.id);
  if (
    existingStage?.description === stage.description &&
    existingStage.name === stage.name &&
    existingStage.position === stage.position &&
    existingStage.slug === stage.slug
  ) {
    return session;
  }

  const stages = session.pipeline.stages
    .filter((current) => current.id !== stage.id)
    .concat(stage)
    .sort((left, right) => left.position - right.position);

  return { ...session, pipeline: { stages } };
}

export function reconcilePhaseMutationResult(
  session: SessionReviewSession,
  result: SessionPhaseMutationResult,
): SessionReviewSession {
  return reconcileSessionMutationPatch(mergeSessionReviewStage(session, result.currentStage), {
    archivedAt: result.archivedAt,
    currentArtifactId: result.currentArtifactId ?? null,
    currentArtifactVersion: result.artifactVersion,
    currentStageId: result.currentStageId,
    phaseStatus: result.phaseStatus,
    rejectionCount: result.rejectionCount,
    updatedAt: result.updatedAt,
  });
}

function exactReviewStatus(
  target: ExactSessionReviewTarget,
  isCurrent: boolean,
  isOpen: boolean,
  specification: ReturnType<typeof useSessionSpecification> | null,
  approval: ReturnType<typeof useApprovalReview>,
) {
  if (!isOpen) return "closed";
  if (!isCurrent) return "stale";
  if (approval.confirmedRevision !== null && approval.confirmedRevision !== target.reviewRevision)
    return "stale";

  if (target.clarificationId) {
    if (!specification) return "stale";
    const { clarification, status, reviewable } = specification.view;
    const matchesTarget =
      clarification?.id === target.clarificationId &&
      clarification.artifactId === target.artifactId &&
      clarification.artifactVersion === target.artifactVersion &&
      clarification.status === "pending" &&
      clarification.reviewRevision === target.reviewRevision;
    if (status === "checking") return matchesTarget ? "checking_clarification" : "checking";
    if (status === "error") return "clarification_error";
    if (clarification?.id === target.clarificationId && clarification.status !== "pending")
      return "closed";
    return matchesTarget && reviewable ? "clarification" : "stale";
  }

  if (specification && !specification.canReview) {
    return specification.view.status === "ready" ? "stale" : specification.view.status;
  }
  if (approval.confirmedRevision !== null) return "review";
  return approval.error ? "error" : "checking";
}

export function SessionDetailPageClient(props: SessionDetailPageClientProps) {
  // An intent prefetch is opened under its own key. Drop the key before the
  // first paint; a null state has the router adopt the address, so a later
  // refresh requests the plain session page.
  useLayoutEffect(() => {
    const address = withoutSessionPrefetchParam(window.location.href, window.location.origin);
    if (address) window.history.replaceState(null, "", address);
  }, []);
  const target = props.initialExactReviewTarget;
  const key = target
    ? `${props.initialData.session.id}:${target.stageId}:${target.artifactId}:${target.artifactVersion}:${target.reviewRevision}:${target.clarificationId ?? ""}`
    : props.initialData.session.id;
  return (
    <SessionExecutionProvider key={key}>
      <SessionDetailContent {...props} />
    </SessionExecutionProvider>
  );
}

function SessionDetailContent({
  activity,
  archivedFactory = false,
  browseReturn,
  canReview = true,
  failedStageSlug: initialFailedStageSlug = null,
  hasFailedRun: initialHasFailedRun = false,
  latestRun: initialLatestRun = null,
  initialApprovalReview = null,
  initialData,
  initialExactReviewTarget: exactTarget,
  initialFormattedArtifact,
  initialFormattedArtifactKey,
  initialArtifactHasHeadings = false,
  initialNow,
  repository = null,
  workflowInspection,
}: SessionDetailPageClientProps) {
  const renderNow = initialNow ?? "1970-01-01T00:00:00.000Z";
  const router = useRouter();
  const searchParams = useSearchParams();
  const { pushToast } = useOptionalToast();
  const supabaseConfig = useSupabasePublicConfig();
  const getSupabase = useCallback(
    () => loadSupabaseBrowserClient(supabaseConfig),
    [supabaseConfig],
  );
  const { recovery } = useRealtimeRecovery();
  const [session, setSession] = useState(initialData.session);
  const latestSessionRef = useRef(session);
  latestSessionRef.current = session;
  // The session as the server last reported it, without optimistic changes: what a refused
  // write rolls back to, even when a confirmed value equals the optimistic one.
  const confirmedSessionRef = useRef(initialData.session);
  // A title receipt says nothing about the session's other fields, so it keeps its own version.
  const titleReceiptRef = useRef<{ title: string; updatedAt: string } | null>(null);
  function confirmSession(update: (current: SessionReviewSession) => SessionReviewSession) {
    confirmedSessionRef.current = update(confirmedSessionRef.current);
    setSession(update);
  }
  /** Keep a saved title when a row or snapshot read before the save arrives after it. */
  function savedTitle(title: string, updatedAt: string) {
    const receipt = titleReceiptRef.current;
    return receipt && compareSessionTimestamps(updatedAt, receipt.updatedAt) < 0
      ? receipt.title
      : title;
  }
  const applySnapshot = useEffectEvent(
    (
      baseline: SessionReviewSession,
      incoming: SessionReviewSession,
      changes: Parameters<typeof reconcileSessionRecoverySnapshot>[3],
    ) => {
      const snapshot = { ...incoming, title: savedTitle(incoming.title, incoming.updatedAt) };
      if (compareSessionTimestamps(snapshot.updatedAt, confirmedSessionRef.current.updatedAt) >= 0)
        confirmedSessionRef.current = snapshot;
      const recovered = reconcileSessionRecoverySnapshot(
        baseline,
        latestSessionRef.current,
        snapshot,
        changes,
      );
      setSession(recovered);
      return recovered;
    },
  );
  function rollbackSession(optimisticPatch: SessionMutationPatch) {
    const confirmed = {
      ...confirmedSessionRef.current,
      rejectionCount: confirmedSessionRef.current.rejectionCount ?? 0,
    };
    const confirmedPatch = Object.fromEntries(
      Object.keys(optimisticPatch).map((key) => [
        key,
        confirmed[key as keyof SessionReviewSession],
      ]),
    ) as SessionMutationPatch;
    setSession((current) => rollbackSessionMutationPatch(current, optimisticPatch, confirmedPatch));
  }
  const creatorDisplayName = initialData.creatorDisplayName;
  const [stageSelection, setSelectedStageSlug] = useState<string>(() => {
    const fromUrl = searchParams.get(ARTIFACT_STAGE_PARAM);
    if (fromUrl && initialData.session.pipeline.stages.some((stage) => stage.slug === fromUrl)) {
      return fromUrl;
    }
    return initialData.session.currentStageSlug;
  });
  const selectedStageSlug = exactTarget?.stageSlug ?? stageSelection;
  // useSearchParams keeps the loaded query after our replaceState writes, so track which
  // stage its artifact selection belongs to and drop it for good once that stage is left.
  const linkedQuery = searchParams.toString();
  const [artifactLink, setArtifactLink] = useState<{ query: string; stageSlug: string | null }>(
    () => ({
      query: linkedQuery,
      stageSlug: searchParams.get(ARTIFACT_STAGE_PARAM) ?? selectedStageSlug,
    }),
  );
  if (artifactLink.query !== linkedQuery) {
    setArtifactLink({
      query: linkedQuery,
      stageSlug: searchParams.get(ARTIFACT_STAGE_PARAM) ?? selectedStageSlug,
    });
  } else if (artifactLink.stageSlug !== null && artifactLink.stageSlug !== selectedStageSlug) {
    setArtifactLink({ query: linkedQuery, stageSlug: null });
  }
  const artifactLinkApplies = artifactLink.stageSlug === selectedStageSlug;
  const [canApprove, setCanApprove] = useState(canReview);
  const [hasFailedRun, setHasFailedRun] = useState(initialHasFailedRun);
  const [failedStageSlug, setFailedStageSlug] = useState<string | null>(initialFailedStageSlug);
  const [latestRun, setLatestRun] = useState(initialLatestRun);
  const currentRun = useStageExecution(session.id, latestRun);
  const stoppableRunId =
    currentRun && currentRun.stageId === session.currentStageId ? currentRun.id : null;
  const publishingPullRequest =
    session.phaseStatus === "in_progress" &&
    currentRun?.stageId === session.currentStageId &&
    currentRun.status === "success";
  const stopIntent = useRef<{ sessionId: string; expectedRunId: string; requestId: string } | null>(
    null,
  );
  const [pendingPhaseAction, setPendingPhaseAction] = useState<{
    action: "approve" | "reject";
    rejectedArtifact: SessionReviewArtifact | null;
  } | null>(null);
  const phaseActionPending = pendingPhaseAction?.action ?? null;
  const [approvalHandoff, setApprovalHandoff] = useState<{
    artifactId: string;
    stageName: string;
    nextStageId: string | null;
    updatedAt: string;
  } | null>(null);
  const [phaseActionError, setPhaseActionError] = useState<string | null>(null);
  const [stopPending, setStopPending] = useState(false);
  const [archivePending, setArchivePending] = useState<"archive" | "unarchive" | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const archiveFocusRef = useRef<HTMLButtonElement | null>(null);
  const [viewingHistoricalArtifact, setViewingHistoricalArtifact] = useState(false);
  const [displayedArtifact, setDisplayedArtifact] = useState<DisplayedArtifactIdentity | null>(
    null,
  );
  const [artifactHeadings, setArtifactHeadings] = useState<readonly MarkdownHeading[]>([]);
  const archiveUndoVersionRef = useRef<ArchiveUndoVersion | null>(null);
  const pullRequestUpdatedAtRef = useRef(new Map<string, string>());
  const capabilitiesEffectSkipRef = useRef(true);
  const appliedSnapshotRef = useRef(initialData.session);
  const refreshBaselineRef = useRef<SessionReviewSession | null>(null);
  const refreshChangesRef = useRef({
    artifacts: new Set<string>(),
    phaseCompletions: new Set<string>(),
    pullRequests: new Set<string>(),
  });
  const recoveryBaselineRef = useRef<SessionReviewSession | null>(null);
  const recoveryChangesRef = useRef({
    artifacts: new Set<string>(),
    phaseCompletions: new Set<string>(),
    pullRequests: new Set<string>(),
  });
  const refreshInFlightRef = useRef(false);
  const [refreshPending, startRefresh] = useTransition();
  const [postMutationRefreshRequested, setPostMutationRefreshRequested] = useState(false);
  const mountedRef = useRef(false);
  const queuedMutationRefreshRef = useRef(false);
  const actionPending = phaseActionPending !== null || archivePending !== null || stopPending;
  const refreshSession = useCallback(() => {
    if (refreshInFlightRef.current || actionPending) return;
    refreshInFlightRef.current = true;
    refreshBaselineRef.current = latestSessionRef.current;
    refreshChangesRef.current = {
      artifacts: new Set(),
      phaseCompletions: new Set(),
      pullRequests: new Set(),
    };
    startRefresh(() => router.refresh());
  }, [actionPending, router]);
  useEffect(() => {
    if (!refreshPending) refreshInFlightRef.current = false;
  }, [refreshPending]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // The global Undo toast can outlive this detail page.
      if (queuedMutationRefreshRef.current) {
        queuedMutationRefreshRef.current = false;
        router.refresh();
      }
    };
  }, [router]);
  useEffect(() => {
    if (!postMutationRefreshRequested || actionPending || refreshPending) return;
    queuedMutationRefreshRef.current = false;
    setPostMutationRefreshRequested(false);
    refreshSession();
  }, [actionPending, postMutationRefreshRequested, refreshPending, refreshSession]);

  const confirmedAdvance =
    approvalHandoff?.nextStageId === session.currentStageId &&
    session.phaseStatus === "in_progress" &&
    !session.archivedAt
      ? approvalHandoff
      : null;
  const advancedRun =
    confirmedAdvance &&
    currentRun?.stageId === session.currentStageId &&
    compareSessionTimestamps(currentRun.updatedAt, confirmedAdvance.updatedAt) >= 0
      ? currentRun
      : null;
  const queuedStageId =
    confirmedAdvance && (!advancedRun || advancedRun.status === "queued")
      ? session.currentStageId
      : undefined;
  const pendingRejectedArtifact = pendingPhaseAction?.rejectedArtifact;
  const stageTimeline = useMemo(
    () =>
      buildStageTimeline(
        pendingRejectedArtifact?.artifactId === session.currentArtifactId &&
          pendingRejectedArtifact?.stageId === session.currentStageId &&
          !session.archivedAt
          ? { ...session, phaseStatus: "awaiting_review" }
          : session,
        {
          failedStageSlug,
          currentRun: queuedStageId && !advancedRun ? null : currentRun,
          queuedStageId,
        },
      ),
    [advancedRun, failedStageSlug, currentRun, pendingRejectedArtifact, queuedStageId, session],
  );
  const stageNames = useMemo(
    () => Object.fromEntries(session.pipeline.stages.map(({ slug, name }) => [slug, name])),
    [session.pipeline.stages],
  );

  const selectedStage = session.pipeline.stages.find((s) => s.slug === selectedStageSlug) ?? null;
  const selectedStageName = selectedStage?.name ?? selectedStageSlug;
  const currentStageName = stageNames[session.currentStageSlug] ?? session.currentStageSlug;
  const nextStage =
    session.pipeline.stages[stageIndex(session.pipeline, session.currentStageSlug) + 1];

  const artifactsByStage = useMemo(() => {
    const map = new Map<string, SessionArtifactSummary[]>();
    for (const artifact of session.artifacts) {
      const list = map.get(artifact.stageSlug) ?? [];
      list.push(artifact);
      map.set(artifact.stageSlug, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => b.version - a.version);
    }
    return map;
  }, [session.artifacts]);

  const activeArtifacts = artifactsByStage.get(selectedStageSlug) ?? [];
  const latestArtifact =
    selectedStageSlug === session.currentStageSlug
      ? (activeArtifacts.find((artifact) => artifact.id === session.currentArtifactId) ?? null)
      : (activeArtifacts[0] ?? null);
  const selectedStageIsCurrent = selectedStageSlug === session.currentStageSlug;
  const reviewArtifact: SessionReviewArtifact | null =
    selectedStageIsCurrent &&
    displayedArtifact?.id &&
    displayedArtifact.id === session.currentArtifactId &&
    displayedArtifact.version === session.currentArtifactVersion &&
    selectedStage &&
    selectedStage.id === session.currentStageId &&
    displayedArtifact.stageSlug === selectedStage.slug
      ? {
          artifactId: displayedArtifact.id,
          stageId: selectedStage.id,
          version: displayedArtifact.version,
        }
      : null;
  const selectedStageIsSpecification = Boolean(
    selectedStage && selectedStage.id === session.specificationStageId,
  );
  const specificationArtifact =
    session.specificationStageId === session.currentStageId &&
    !session.archivedAt &&
    (session.phaseStatus === "awaiting_review" || session.phaseStatus === "rejected") &&
    session.currentArtifactId &&
    session.currentArtifactVersion
      ? {
          sessionId: session.id,
          stageId: session.currentStageId,
          artifactId: session.currentArtifactId,
          artifactVersion: session.currentArtifactVersion,
          phaseStatus: session.phaseStatus,
        }
      : null;
  const specification = useSessionSpecification(specificationArtifact);
  const exactTargetIsCurrent = Boolean(
    exactTarget &&
    !session.archivedAt &&
    !hasFailedRun &&
    session.phaseStatus === "awaiting_review" &&
    session.currentStageId === exactTarget.stageId &&
    session.currentStageSlug === exactTarget.stageSlug &&
    session.currentArtifactId === exactTarget.artifactId &&
    session.currentArtifactVersion === exactTarget.artifactVersion,
  );
  const runIsFocus =
    selectedStageIsCurrent &&
    phaseActionPending === null &&
    (session.phaseStatus === "in_progress" ||
      session.phaseStatus === "rejected" ||
      (hasFailedRun && session.phaseStatus !== "approved") ||
      stopPending);
  const pinnedEvidenceArtifact =
    artifactLinkApplies &&
    (searchParams.get(SCREENSHOT_EVIDENCE_PARAM) === "1" ||
      searchParams.get(RECORDING_EVIDENCE_PARAM) === "1") &&
    Boolean(searchParams.get(ARTIFACT_ID_PARAM));
  // A finished run publishing its PR may be held until checks settle; the
  // banner reads that hold from the same evidence.
  const reviewEvidence = useReviewEvidence(
    (
      exactTarget
        ? exactTargetIsCurrent
        : !runIsFocus || pinnedEvidenceArtifact || publishingPullRequest
    )
      ? session.id
      : undefined,
  );
  const verification = reviewEvidence.value;
  const verificationState = verification?.approvalGated
    ? verification.refresh.status === "pending" || verification.refresh.status === "claimed"
      ? "checking"
      : verification.evaluation.state
    : undefined;
  const approvalReview = useApprovalReview(
    (
      exactTarget
        ? exactTargetIsCurrent
        : canApprove &&
          selectedStageIsCurrent &&
          !viewingHistoricalArtifact &&
          !session.archivedAt &&
          !hasFailedRun &&
          session.phaseStatus === "awaiting_review"
    )
      ? session.id
      : undefined,
    exactTarget?.artifactId ?? reviewArtifact?.artifactId,
    verificationState === undefined
      ? undefined
      : JSON.stringify([verification?.sourceObservationId, verificationState]),
    initialApprovalReview
      ? {
          scope: `${initialData.session.id}:${initialApprovalReview.artifactId}`,
          value: initialApprovalReview.value,
        }
      : null,
  );
  const refreshReview = () => {
    void approvalReview.refresh();
    void reviewEvidence.refresh();
  };
  const exactReviewState = exactTarget
    ? exactReviewStatus(
        exactTarget,
        exactTargetIsCurrent,
        !session.archivedAt && !hasFailedRun && session.phaseStatus === "awaiting_review",
        selectedStageIsSpecification ? specification : null,
        approvalReview,
      )
    : null;
  const exactReadOnly =
    exactReviewState !== null &&
    exactReviewState !== "review" &&
    exactReviewState !== "clarification";
  const specificationExhausted =
    session.phaseStatus === "rejected" &&
    specification.view.clarification?.status === "answered" &&
    specification.view.clarification.executionExhausted;
  const selectedStagePosition = stageIndex(session.pipeline, selectedStageSlug);
  const currentStagePosition = stageIndex(session.pipeline, session.currentStageSlug);
  const shouldLoadLatestArtifact =
    selectedStagePosition < currentStagePosition ||
    (selectedStageIsCurrent && (session.currentArtifactVersion ?? 0) > 0);

  const reviewMode = resolveReviewMode({
    archivedAt: session.archivedAt,
    canApprove,
    hasFailedRun,
    phaseStatus: session.phaseStatus,
    selectedStageIsCurrent,
  });
  // Optimistic rejection flips phaseStatus before the network settles.
  // Keep the reviewable pending surface so Stop/dialog cannot race the action.
  // Historical version selections disable approve/reject — those actions always
  // target session.currentArtifactVersion, not the on-screen older body.
  const reviewIdentityUnavailable =
    session.phaseStatus === "awaiting_review" && !session.currentArtifactId;
  const pendingKeepsReviewable = phaseActionPending !== null;
  const stickyReviewMode =
    viewingHistoricalArtifact && (reviewMode.kind === "reviewable" || pendingKeepsReviewable)
      ? ({
          kind: "historical_version",
          reason: "Older version. Choose Latest under Versions to review.",
        } as const)
      : pendingKeepsReviewable
        ? ({ canApprove, kind: "reviewable" } as const)
        : reviewMode.kind === "reviewable" && reviewIdentityUnavailable
          ? ({
              kind: "unavailable",
              reason:
                "Couldn’t confirm the current artifact. Refresh this session before reviewing.",
            } as const)
          : reviewMode;

  const artifactAvailable =
    Boolean(exactTarget) ||
    pinnedEvidenceArtifact ||
    latestArtifact !== null ||
    shouldLoadLatestArtifact;
  const stageFocus =
    runIsFocus && !exactTarget && !pinnedEvidenceArtifact
      ? "run"
      : artifactAvailable
        ? "artifact"
        : "empty";
  const showsSpecificationControl =
    exactReviewState === "clarification" ||
    exactReviewState === "checking_clarification" ||
    (!exactTarget &&
      ((selectedStageIsSpecification && specificationExhausted) ||
        (stageFocus === "artifact" &&
          selectedStageIsSpecification &&
          specificationArtifact &&
          stickyReviewMode.kind === "reviewable" &&
          !phaseActionPending &&
          !specification.canReview)));
  const decisionMode =
    stageFocus === "artifact" &&
    (!exactTarget ||
      (exactReviewState === "review" && Boolean(reviewArtifact)) ||
      phaseActionPending)
      ? stickyReviewMode
      : ({ kind: "running" } as const);
  const prMerge = useSessionPrMerge(
    session.id,
    `${session.currentStageId}:${session.phaseStatus}:${session.currentArtifactId ?? ""}`,
  );
  // The server answers for the current stage only; a historical stage never merges.
  const approvalMerges =
    !nextStage && selectedStageIsCurrent && prMerge?.mergesOnFinalApproval === true;
  // Promise no merge only once the server has said approval won't merge; while
  // that answer is loading or unreadable, approve_session_stage may still queue one.
  const approvalMergeKnown = !selectedStageIsCurrent || prMerge !== null;
  const approvalEffect = nextStage
    ? `Approval queues ${nextStage.name}.`
    : approvalMerges
      ? "Approval completes this session and squash-merges its pull request at the reviewed commit."
      : approvalMergeKnown
        ? "Approval completes this session and may archive it. It doesn’t merge or deploy."
        : "Approval completes this session and may archive it.";
  const reviewVersion =
    exactTarget?.artifactVersion ??
    (displayedArtifact?.stageSlug === selectedStageSlug ? displayedArtifact.version : undefined);
  const artifactTitle =
    reviewVersion === undefined ? selectedStageName : `${selectedStageName} v${reviewVersion}`;
  const artifactNamedAbove =
    stageFocus === "artifact" &&
    Boolean(
      exactTarget ||
      showsSpecificationControl ||
      (selectedStageIsCurrent && (session.phaseStatus === "awaiting_review" || phaseActionPending)),
    );
  const confirmedHandoff =
    !phaseActionPending &&
    (selectedStageIsCurrent || exactTarget) &&
    approvalHandoff &&
    (confirmedAdvance ||
      (approvalHandoff.nextStageId === null && session.phaseStatus === "approved"))
      ? approvalHandoff
      : null;
  const reviewTitle =
    reviewVersion === undefined ? `${selectedStageName} review` : `Review ${artifactTitle}`;
  let handoff: Parameters<typeof SessionReviewHandoff>[0] = {};
  if (confirmedHandoff) {
    const approved = `${confirmedHandoff.stageName} approved`;
    const next = queuedStageId
      ? `${currentStageName} queued.`
      : session.phaseStatus === "approved"
        ? session.archivedAt
          ? "Session complete and archived."
          : "Session complete."
        : undefined;
    handoff = {
      title: exactTarget ? artifactTitle : approved,
      status: exactTarget ? [`${approved}.`, next].filter(Boolean).join(" ") : next,
      confirmation: `${confirmedHandoff.artifactId}:${confirmedHandoff.updatedAt}`,
    };
  } else if (phaseActionPending && artifactNamedAbove) {
    handoff = {
      title: reviewTitle,
      status: phaseActionPending === "approve" ? "Approving…" : "Sending feedback…",
      jumpLabel: decisionMode.kind === "reviewable" ? "Jump to decision" : undefined,
    };
  } else if (exactReadOnly) {
    const clarificationError = exactReviewState === "clarification_error";
    handoff = {
      title: artifactTitle,
      status:
        exactReviewState === "closed"
          ? "This review is no longer open."
          : exactReviewState === "stale"
            ? "This link points to an older review."
            : clarificationError
              ? "Couldn’t verify this clarification."
              : exactReviewState === "error"
                ? "Couldn’t verify this review link."
                : "Checking this review link…",
      onRetry: clarificationError
        ? () => void specification.refresh()
        : exactReviewState === "error"
          ? () => {
              if (selectedStageIsSpecification && specification.view.status === "error")
                void specification.refresh();
              else void approvalReview.refresh();
            }
          : undefined,
      retryLabel: clarificationError ? "Reload clarification" : undefined,
    };
  } else if (showsSpecificationControl) {
    const pendingClarification = specification.view.clarification?.status === "pending";
    handoff = {
      title: pendingClarification ? `Clarification for ${artifactTitle}` : artifactTitle,
      status: pendingClarification
        ? "Answer this question before approving the specification."
        : undefined,
      jumpLabel: pendingClarification ? "Jump to clarification" : undefined,
    };
  } else if (artifactNamedAbove && viewingHistoricalArtifact) {
    handoff = {
      title: artifactTitle,
      status: "Older version. Choose Latest under Versions to review.",
    };
  } else if (artifactNamedAbove && session.archivedAt) {
    handoff = { title: artifactTitle, status: "This archived session is read-only." };
  } else if (artifactNamedAbove && decisionMode.kind === "failed") {
    handoff = { title: artifactTitle, status: "The latest run failed. Review is paused." };
  } else if (artifactNamedAbove || (selectedStageIsCurrent && reviewIdentityUnavailable)) {
    handoff = { title: reviewTitle };
    if (decisionMode.kind === "reviewable" && reviewArtifact)
      handoff.jumpLabel = "Jump to decision";
    if (stickyReviewMode.kind === "unavailable") {
      handoff.status = stickyReviewMode.reason;
      if (!artifactAvailable) {
        handoff.onRetry = refreshSession;
        handoff.retryLabel = "Refresh session";
      }
    } else if (displayedArtifact && !reviewArtifact && decisionMode.kind === "reviewable")
      handoff.status = "This output doesn’t match the current review. Reload before acting.";
  }
  if (
    exactTarget &&
    exactReadOnly &&
    !phaseActionPending &&
    exactReviewState !== "checking_clarification"
  ) {
    handoff.recoveryHref = workspaceSessionDetailPath(initialData.workspaceSlug, session.number, {
      returnTo: browseReturn?.href,
    });
    if (exactReviewState === "closed") handoff.recoveryLabel = "Open current session";
    if (confirmedHandoff) handoff.detail = "This review is no longer open.";
  }

  function handleSelectStage(stageSlug: string) {
    if (stageSlug === selectedStageSlug || exactTarget) return;
    setSelectedStageSlug(stageSlug);
    setViewingHistoricalArtifact(false);
  }

  const urlStageSlugRef = useRef(selectedStageSlug);
  useEffect(() => {
    if (exactTarget || urlStageSlugRef.current === selectedStageSlug) return;
    urlStageSlugRef.current = selectedStageSlug;
    // Stage selection must survive refresh even when no artifact viewer is mounted.
    const url = new URL(window.location.href);
    url.searchParams.delete(ARTIFACT_VERSION_PARAM);
    url.searchParams.delete(ARTIFACT_ID_PARAM);
    if (selectedStageIsCurrent) url.searchParams.delete(ARTIFACT_STAGE_PARAM);
    else url.searchParams.set(ARTIFACT_STAGE_PARAM, selectedStageSlug);
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, [exactTarget, selectedStageIsCurrent, selectedStageSlug]);

  useEffect(() => {
    // A recovery response can arrive while an optimistic action or a newer
    // Realtime event is updating this page. Never roll either back with RSC.
    if (phaseActionPending || archivePending || stopPending) return;
    if (appliedSnapshotRef.current === initialData.session) return;
    const baseline = refreshBaselineRef.current ?? appliedSnapshotRef.current;
    const changes = refreshChangesRef.current;
    refreshChangesRef.current = {
      artifacts: new Set(),
      phaseCompletions: new Set(),
      pullRequests: new Set(),
    };
    refreshBaselineRef.current = null;
    appliedSnapshotRef.current = initialData.session;
    const current = latestSessionRef.current;
    const recovered = applySnapshot(baseline, initialData.session, changes);
    if (initialData.session.currentStageId === recovered.currentStageId) {
      setCanApprove(canReview);
      if (initialData.session.phaseStatus === recovered.phaseStatus) {
        setHasFailedRun(initialHasFailedRun);
        setFailedStageSlug(initialFailedStageSlug);
        setLatestRun((current) => newerStageExecution(current, initialLatestRun));
      }
    }
    setSelectedStageSlug((currentSlug) => {
      const stageStillExists = recovered.pipeline.stages.some(
        (stage) => stage.slug === currentSlug,
      );
      return stageStillExists && currentSlug !== current.currentStageSlug
        ? currentSlug
        : recovered.currentStageSlug;
    });
  }, [
    archivePending,
    canReview,
    initialData.session,
    initialFailedStageSlug,
    initialHasFailedRun,
    initialLatestRun,
    phaseActionPending,
    stopPending,
  ]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    // Skip the mount pass — RSC already supplied canApprove / hasFailedRun.
    // Recompute when the current stage or phase status changes (Realtime / local).
    if (capabilitiesEffectSkipRef.current) {
      capabilitiesEffectSkipRef.current = false;
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    // Wait out in-flight phase actions so we don't race the mutation request.
    if (phaseActionPending !== null) {
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    const phaseStatusAtFetch = session.phaseStatus;

    void fetch(`/api/sessions/${session.id}/review-capabilities`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as {
          stageId?: string;
          canApprove?: boolean;
          failedStageSlug?: string | null;
          hasFailedRun?: boolean;
          latestRun?: unknown;
        } | null;
        if (!response.ok || !body || cancelled) return;
        if (body.stageId !== session.currentStageId) {
          setCanApprove(false);
          recovery.retry();
          return;
        }
        if (typeof body.canApprove === "boolean") setCanApprove(body.canApprove);
        setLatestRun((current) =>
          newerStageExecution(current, parseStageExecution(body.latestRun)),
        );
        // Generating / awaiting_review clear failure UI immediately (sibling effect).
        // Ignore a stale error run so refetch-on-phaseStatus cannot resurrect it.
        if (phaseStatusAtFetch === "in_progress" || phaseStatusAtFetch === "awaiting_review") {
          setHasFailedRun(false);
          setFailedStageSlug(null);
          return;
        }
        if (typeof body.hasFailedRun === "boolean") setHasFailedRun(body.hasFailedRun);
        if ("failedStageSlug" in body) setFailedStageSlug(body.failedStageSlug ?? null);
      })
      .catch(() => {
        // Keep the last known capabilities; review actions still authorize server-side.
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [phaseActionPending, recovery, session.currentStageId, session.id, session.phaseStatus]);

  useEffect(() => {
    if (session.phaseStatus === "in_progress" || session.phaseStatus === "awaiting_review") {
      setHasFailedRun(false);
      setFailedStageSlug(null);
    }
  }, [session.phaseStatus]);

  const handleSessionRealtimeUpdate = useEffectEvent((row: Tables<"sessions">) => {
    const stageIsKnown = session.pipeline.stages.some((stage) => stage.id === row.current_stage_id);
    if (!stageIsKnown && compareSessionTimestamps(row.updated_at, session.updatedAt) >= 0) {
      const previousCurrentStageSlug = session.currentStageSlug;
      void loadSessionStateFromClient({ sessionId: session.id })
        .then((result) => {
          confirmSession((current) => reconcilePhaseMutationResult(current, result));
          setSelectedStageSlug((currentSlug) =>
            currentSlug === previousCurrentStageSlug ? result.currentStage.slug : currentSlug,
          );
        })
        .catch((error) => {
          pushToast({
            description:
              error instanceof Error ? error.message : "Could not reconcile the updated stage.",
            priority: "assertive",
            title: "Could not sync stage.",
            tone: "danger",
          });
        });
      return;
    }

    let previousCurrentStageSlug: string | null = null;
    let nextCurrentStageSlug: string | null = null;

    const confirmedRow = { ...row, title: savedTitle(row.title, row.updated_at) };
    confirmedSessionRef.current = mergeSessionRealtimeRow(
      confirmedSessionRef.current,
      confirmedRow,
    );
    setSession((currentSession) => {
      previousCurrentStageSlug = currentSession.currentStageSlug;
      const nextSession = mergeSessionRealtimeRow(currentSession, confirmedRow);

      nextCurrentStageSlug = nextSession.currentStageSlug;
      return nextSession;
    });

    setSelectedStageSlug((currentSlug) =>
      previousCurrentStageSlug && nextCurrentStageSlug && currentSlug === previousCurrentStageSlug
        ? nextCurrentStageSlug
        : currentSlug,
    );
  });

  const handleArtifactRealtimeUpdate = useEffectEvent((row: Tables<"session_artifacts">) => {
    setSession((currentSession) => mergeArtifactRealtimeRow(currentSession, row));
  });

  const handleCompletionRealtimeUpdate = useEffectEvent(
    (row: Tables<"session_phase_completions">) => {
      setSession((currentSession) => mergeCompletionRealtimeRow(currentSession, row));
    },
  );

  const catchUpSession = useEffectEvent(async (signal: AbortSignal) => {
    if (actionPending || refreshInFlightRef.current) throw new RecoveryDeferredError();
    const baseline = latestSessionRef.current;
    recoveryBaselineRef.current = baseline;
    const changes = {
      artifacts: new Set<string>(),
      phaseCompletions: new Set<string>(),
      pullRequests: new Set<string>(),
    };
    recoveryChangesRef.current = changes;
    // Recovery only runs after a realtime gap, so its parser (and the schema
    // library behind it) loads on demand instead of with the page.
    let recovery: typeof import("./recovery-snapshot") | null = null;
    try {
      const supabase = await getSupabase();
      if (signal.aborted) return;
      recovery = await import("./recovery-snapshot");
      if (signal.aborted) return;
      const result = await recovery.loadSessionRecoverySnapshot({
        supabase,
        workspaceSlug: initialData.workspaceSlug,
        sessionNumber: baseline.number,
        sessionId: baseline.id,
        signal,
      });
      if (signal.aborted) return;
      if (recoveryIsBusy()) throw new RecoveryDeferredError();
      const current = latestSessionRef.current;
      const recovered = applySnapshot(baseline, result.review.session, changes);
      if (
        result.review.session.currentStageId === recovered.currentStageId &&
        result.review.session.phaseStatus === recovered.phaseStatus
      ) {
        setCanApprove(result.canApprove);
        setHasFailedRun(result.hasFailedRun);
        setFailedStageSlug(result.failedStageSlug);
        setLatestRun((current) => newerStageExecution(current, result.latestRun));
      }
      setSelectedStageSlug((slug) =>
        recovered.pipeline.stages.some((stage) => stage.slug === slug) &&
        slug !== current.currentStageSlug
          ? slug
          : recovered.currentStageSlug,
      );
    } catch (error) {
      if (!signal.aborted && recovery && error instanceof recovery.SessionRecoveryAccessError) {
        leaveUnavailableSession();
      }
      throw error;
    } finally {
      if (recoveryBaselineRef.current === baseline) recoveryBaselineRef.current = null;
    }
  });
  const recoveryIsBusy = useEffectEvent(() => actionPending || refreshInFlightRef.current);

  const leaveUnavailableSession = useEffectEvent(() =>
    router.replace(workspaceSessionsPath(initialData.workspaceSlug)),
  );

  const trackRecoveryChange = useEffectEvent(
    (kind: "artifacts" | "phaseCompletions" | "pullRequests", ...keys: string[]) => {
      if (refreshBaselineRef.current)
        keys.forEach((key) => refreshChangesRef.current[kind].add(key));
      if (recoveryBaselineRef.current)
        keys.forEach((key) => recoveryChangesRef.current[kind].add(key));
    },
  );

  useEffect(
    () =>
      recovery.register({
        key: `session:${session.id}`,
        role: "session",
        required: true,
        refresh: (signal) => catchUpSession(signal),
        subscribe: (onStatus, isCurrent) => {
          const createChannel = (supabase: SupabaseClient<Database>) =>
            supabase
              .channel(`session-detail:${session.id}`)
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: `id=eq.${session.id}`,
                  schema: "public",
                  table: "sessions",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  if (payload.eventType === "DELETE") {
                    leaveUnavailableSession();
                    return;
                  }

                  handleSessionRealtimeUpdate(payload.new as Tables<"sessions">);
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: `session_id=eq.${session.id}`,
                  schema: "public",
                  table: "session_artifacts",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  if (payload.eventType === "DELETE") {
                    const deleted = payload.old as Pick<Tables<"session_artifacts">, "id"> &
                      Partial<Pick<Tables<"session_artifacts">, "stage_slug" | "version">>;
                    trackRecoveryChange(
                      "artifacts",
                      deleted.id,
                      `${deleted.stage_slug}:${deleted.version}`,
                    );
                    setSession((current) => removeArtifactRealtimeRow(current, deleted));
                    return;
                  }

                  const row = payload.new as Tables<"session_artifacts">;
                  trackRecoveryChange("artifacts", row.id, `${row.stage_slug}:${row.version}`);
                  handleArtifactRealtimeUpdate(payload.new as Tables<"session_artifacts">);
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: `session_id=eq.${session.id}`,
                  schema: "public",
                  table: "session_phase_completions",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  if (payload.eventType === "DELETE") {
                    const deleted = payload.old as Pick<Tables<"session_phase_completions">, "id"> &
                      Partial<Pick<Tables<"session_phase_completions">, "stage_slug">>;
                    trackRecoveryChange(
                      "phaseCompletions",
                      deleted.id,
                      ...(deleted.stage_slug ? [deleted.stage_slug] : []),
                    );
                    setSession((current) => removeCompletionRealtimeRow(current, deleted));
                    return;
                  }

                  const row = payload.new as Tables<"session_phase_completions">;
                  trackRecoveryChange("phaseCompletions", row.id, row.stage_id ?? row.stage_slug);
                  handleCompletionRealtimeUpdate(
                    payload.new as Tables<"session_phase_completions">,
                  );
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: `session_id=eq.${session.id}`,
                  schema: "public",
                  table: "session_pull_requests",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  const row = (payload.eventType === "DELETE" ? payload.old : payload.new) as Pick<
                    Tables<"session_pull_requests">,
                    "id" | "pull_request_number" | "pull_request_url" | "updated_at"
                  >;
                  trackRecoveryChange("pullRequests", row.id);
                  setSession((current) => {
                    const existing = current.pullRequests.find(
                      (pullRequest) => pullRequest.id === row.id,
                    );

                    if (payload.eventType === "DELETE") {
                      pullRequestUpdatedAtRef.current.delete(row.id);
                      return removePullRequestRealtimeRow(current, row);
                    }

                    const previousUpdatedAt = pullRequestUpdatedAtRef.current.get(row.id);
                    if (
                      previousUpdatedAt &&
                      compareSessionTimestamps(row.updated_at, previousUpdatedAt) <= 0
                    ) {
                      return current;
                    }

                    const pullRequests = current.pullRequests.filter(
                      (pullRequest) => pullRequest.id !== row.id,
                    );
                    pullRequestUpdatedAtRef.current.set(row.id, row.updated_at);
                    if (
                      existing?.pullRequestNumber === row.pull_request_number &&
                      existing.pullRequestUrl === row.pull_request_url
                    ) {
                      return current;
                    }

                    pullRequests.push({
                      id: row.id,
                      pullRequestNumber: row.pull_request_number,
                      pullRequestUrl: row.pull_request_url,
                    });

                    return { ...current, pullRequests };
                  });
                },
              );
          return subscribeDeferredAuthenticatedChannel(
            getSupabase,
            createChannel,
            onStatus,
            isCurrent,
          );
        },
      }),
    [getSupabase, initialData.workspaceSlug, recovery, session.id],
  );

  async function handlePhaseAction(
    action: "approve" | "reject",
    artifact: SessionReviewArtifact | null,
    feedbackText?: string,
    feedbackSubmission?: SessionFeedbackSubmission,
    expectedReviewRevision?: number,
  ): Promise<SessionFeedbackActionOutcome> {
    if (actionPending) return "rejected";
    if (viewingHistoricalArtifact) return "rejected";
    if (
      exactTarget &&
      (exactReviewState !== "review" ||
        reviewArtifact?.artifactId !== exactTarget.artifactId ||
        artifact?.artifactId !== exactTarget.artifactId ||
        artifact.stageId !== exactTarget.stageId ||
        artifact.version !== exactTarget.artifactVersion ||
        (action === "approve"
          ? expectedReviewRevision !== exactTarget.reviewRevision ||
            !canApprove ||
            approvalReview.value?.blockingCount !== 0 ||
            Boolean(
              approvalReview.value.delivery?.required &&
              approvalReview.value.delivery.state !== "ready",
            )
          : feedbackSubmission?.expectedReviewRevision !== exactTarget.reviewRevision))
    )
      return "rejected";
    if (!artifact) {
      pushToast({
        title: "Review unavailable.",
        description: "Refresh this session to load the artifact before reviewing it.",
        priority: "assertive",
        tone: "danger",
      });
      return "rejected";
    }

    if (action === "reject") {
      if (!feedbackText?.trim() && !feedbackSubmission?.selectedThreadIds.length) {
        return "rejected";
      }
    }

    const reviewStillCurrent =
      artifact.artifactId === reviewArtifact?.artifactId &&
      artifact.stageId === reviewArtifact.stageId &&
      artifact.version === reviewArtifact.version &&
      (!latestArtifact?.id || latestArtifact.id === artifact.artifactId);
    if (!reviewStillCurrent || session.phaseStatus !== "awaiting_review" || session.archivedAt)
      return "rejected";
    setPendingPhaseAction({
      action,
      rejectedArtifact:
        action === "reject" &&
        reviewStillCurrent &&
        session.phaseStatus === "awaiting_review" &&
        selectedStageIsCurrent &&
        !session.archivedAt &&
        !exactReadOnly
          ? artifact
          : null,
    });
    setPhaseActionError(null);
    setApprovalHandoff(null);
    startInteraction(action, "/w/[workspaceSlug]/sessions/[sessionNumber]");

    const previousStageSlug = session.currentStageSlug;
    const optimisticPatch: SessionMutationPatch = {
      phaseStatus: "rejected",
      rejectionCount: (session.rejectionCount ?? 0) + 1,
    };

    let savedWithoutRerun = false;
    try {
      await runOptimisticMutation({
        optimistic: () => {
          if (action === "reject")
            setSession((current) => applySessionMutationPatch(current, optimisticPatch));
          // Keep the reviewed artifact and pending controls visible until the action settles.
          // A successful commit selects the next stage below.
        },
        mutate: async () => {
          const response = await fetch(`/api/sessions/${session.id}/phase-action`, {
            body: JSON.stringify({
              action,
              expectedReviewRevision: action === "approve" ? expectedReviewRevision : undefined,
              artifactId: artifact.artifactId,
              feedbackText: action === "reject" ? feedbackText?.trim() : undefined,
              feedbackSubmission: action === "reject" ? feedbackSubmission : undefined,
              stageId: artifact.stageId,
              version: artifact.version,
            }),
            headers: { "Content-Type": "application/json" },
            method: "POST",
          });
          const body = (await response.json().catch(() => null)) as
            | (Partial<SessionPhaseMutationResult> &
                FeedbackAnswer &
                Partial<SessionMutationErrorResponse>)
            | null;

          if (!response.ok)
            throw new SessionWriteResponseError(response.status, body?.reason ?? body?.code);
          if (
            action === "reject" &&
            feedbackSubmission &&
            response.status === 202 &&
            isAcceptedFeedbackReceipt(body)
          )
            return body;
          if (!isSessionPhaseMutationResult(body) || body.id !== session.id) {
            throw new Error("Action response was invalid.");
          }
          if (
            action === "reject" &&
            feedbackSubmission &&
            !isFeedbackReceipt(body) &&
            !isExhaustedFeedbackReceipt(body)
          ) {
            throw new Error("The response did not confirm the feedback submission.");
          }
          if (
            action === "approve" &&
            body.phaseStatus !== "approved" &&
            body.currentStageId === artifact.stageId
          ) {
            throw new Error("The response did not confirm approval.");
          }
          return body;
        },
        commit: (result) => {
          savedWithoutRerun = action === "reject" && isExhaustedFeedbackReceipt(result);
          if (action === "reject" && feedbackSubmission && result.feedbackBatchId) {
            publishArtifactFeedbackSubmission({
              sessionId: session.id,
              artifactId: artifact.artifactId,
              batchId: result.feedbackBatchId,
            });
          }
          if (isAcceptedFeedbackReceipt(result)) {
            queuedMutationRefreshRef.current = true;
            setPostMutationRefreshRequested(true);
            return;
          }
          const confirmedApproval =
            action === "approve" &&
            (result.phaseStatus === "approved" || result.currentStageId !== artifact.stageId);
          if (confirmedApproval) {
            setApprovalHandoff({
              artifactId: artifact.artifactId,
              stageName: selectedStageName,
              nextStageId: result.phaseStatus === "approved" ? null : result.currentStageId,
              updatedAt: result.updatedAt,
            });
          }
          confirmSession((current) => {
            const reconciled = reconcilePhaseMutationResult(current, result);
            if (
              !confirmedApproval ||
              compareSessionTimestamps(result.updatedAt, current.updatedAt) < 0
            )
              return reconciled;
            const completion = {
              completedAt: result.updatedAt,
              stageId: artifact.stageId,
              stageSlug: previousStageSlug,
            };
            return reconciled.phaseCompletions.some((entry) =>
              sameCompletionStage(entry, completion),
            )
              ? reconciled
              : applySessionMutationPatch(reconciled, { phaseCompletion: completion });
          });
          setSelectedStageSlug((currentSlug) =>
            currentSlug === previousStageSlug ? result.currentStage.slug : currentSlug,
          );
        },
        rollback: () => {
          if (action === "reject") rollbackSession(optimisticPatch);
        },
      });

      finishInteraction(action, "success");
      pushToast({
        priority: "polite",
        ...(savedWithoutRerun
          ? {
              description: "The execution budget is exhausted, so no rerun was queued.",
              title: "Feedback saved.",
              tone: "neutral" as const,
            }
          : {
              title: action === "approve" ? "Review approved." : "Changes queued.",
              tone: "success" as const,
            }),
      });
      return "accepted";
    } catch (error) {
      finishInteraction(action, "error");
      if (exactTarget) {
        void approvalReview.refresh();
        if (selectedStageIsSpecification) void specification.refresh();
      }
      const unconfirmed = isUnconfirmedSessionWrite(error);
      const description = unconfirmed
        ? action === "approve"
          ? "Refresh this session before trying again."
          : undefined
        : describeReviewRejection(error, action);
      const title =
        action === "approve"
          ? unconfirmed
            ? "Approval not confirmed."
            : "Couldn’t approve this review."
          : unconfirmed
            ? "Rerun not confirmed."
            : "Could not queue changes.";
      if (action === "reject" && !unconfirmed) setPhaseActionError(description ?? title);
      pushToast({
        description,
        priority: "assertive",
        title,
        tone: "danger",
        ...(action === "approve" && unconfirmed
          ? {
              action: {
                label: "Refresh session",
                altText: "Refresh this session to check approval",
                onClick: () => {
                  refreshSession();
                  refreshReview();
                },
              },
            }
          : {}),
      });
      return unconfirmed ? "unconfirmed" : "rejected";
    } finally {
      setPendingPhaseAction(null);
    }
  }

  function handleTitleSubmitted(title: string) {
    setSession((current) => applySessionMutationPatch(current, { title }));
  }

  function handleTitleSaved(title: string, updatedAt: string) {
    const newest = titleReceiptRef.current;
    if (newest && compareSessionTimestamps(updatedAt, newest.updatedAt) < 0) return;
    if (
      compareSessionTimestamps(updatedAt, confirmedSessionRef.current.updatedAt) < 0 &&
      latestSessionRef.current.title !== title
    )
      return; // A newer row already replaced this title.
    titleReceiptRef.current = { title, updatedAt };
    confirmSession((current) => applySessionMutationPatch(current, { title }));
  }

  async function handleStopRun() {
    if (archivePending !== null || phaseActionPending !== null || stopPending || !stoppableRunId)
      return;
    const previousIntent = stopIntent.current;
    const intent =
      previousIntent?.sessionId === session.id && previousIntent.expectedRunId === stoppableRunId
        ? previousIntent
        : { sessionId: session.id, expectedRunId: stoppableRunId, requestId: crypto.randomUUID() };
    stopIntent.current = intent;
    setStopPending(true);
    const optimisticPatch: SessionMutationPatch = { phaseStatus: "rejected" };

    try {
      await runOptimisticMutation({
        optimistic: () =>
          setSession((current) => applySessionMutationPatch(current, optimisticPatch)),
        mutate: async () => {
          const response = await fetch(`/api/sessions/${session.id}/cancel`, {
            headers: { "Content-Type": "application/json" },
            method: "POST",
            body: JSON.stringify({
              requestId: intent.requestId,
              expectedRunId: intent.expectedRunId,
            }),
          });
          const body = (await response.json().catch(() => null)) as
            | (Partial<SessionPhaseMutationResult> & { code?: string })
            | null;
          if (!response.ok) throw new SessionWriteResponseError(response.status, body?.code);
          if (!isSessionPhaseMutationResult(body) || body.id !== session.id) {
            throw new Error("Stop response was invalid.");
          }
          return body;
        },
        commit: (result) =>
          confirmSession((current) => reconcilePhaseMutationResult(current, result)),
        rollback: () => rollbackSession(optimisticPatch),
      });
      if (stopIntent.current === intent) stopIntent.current = null;
    } catch (error) {
      const unconfirmed = isUnconfirmedSessionWrite(error);
      const stale = error instanceof SessionWriteResponseError && error.status === 409;
      pushToast({
        description: unconfirmed
          ? "Refresh before trying again."
          : stale
            ? "This run changed. Refresh the session before trying again."
            : (sessionWriteRejection(error) ?? "Refresh the session before trying again."),
        priority: "assertive",
        title: unconfirmed ? "Run stop not confirmed." : "Couldn’t stop this run.",
        tone: "danger",
        ...(unconfirmed || stale
          ? {
              action: {
                label: "Refresh session",
                altText: "Refresh this session to check the run",
                onClick: refreshSession,
              },
            }
          : {}),
      });
    } finally {
      setStopPending(false);
    }
  }

  const archiveStopsWork =
    session.phaseStatus === "in_progress" ||
    (currentRun !== null && isWallieRunActiveStatus(currentRun.status));

  async function handleArchive(stopsWork: boolean) {
    if (archivePending !== null || phaseActionPending !== null || stopPending) return;
    archiveUndoVersionRef.current = null;
    setArchiveError(null);
    setArchivePending("archive");
    const optimisticPatch: SessionMutationPatch = {
      archivedAt: new Date().toISOString(),
      ...(session.phaseStatus === "in_progress" ? { phaseStatus: "rejected" as const } : {}),
    };

    try {
      const result = await runOptimisticMutation({
        optimistic: () =>
          setSession((current) => applySessionMutationPatch(current, optimisticPatch)),
        mutate: () => archiveSessionFromClient({ sessionId: session.id }),
        commit: (result) =>
          confirmSession((current) =>
            reconcileSessionMutationPatch(current, {
              archivedAt: result.archivedAt,
              phaseStatus: result.phaseStatus,
              updatedAt: result.updatedAt,
            }),
          ),
        rollback: () => rollbackSession(optimisticPatch),
      });
      setArchiveDialogOpen(false);
      if (!result.archivedAt) {
        pushToast({
          priority: "polite",
          title: `Session #${session.number} is not archived.`,
        });
        return;
      }
      const undoVersion = {
        archivedAt: result.archivedAt,
      } satisfies ArchiveUndoVersion;
      archiveUndoVersionRef.current = undoVersion;
      pushToast({
        action: {
          altText: `Undo archive for session #${session.number}`,
          label: "Undo",
          onClick: () => {
            if (
              archiveUndoVersionRef.current !== undoVersion ||
              !isCurrentArchiveVersion(latestSessionRef.current, undoVersion)
            ) {
              return;
            }
            void handleUnarchive(undoVersion.archivedAt, true);
          },
        },
        duration: 7000,
        priority: "polite",
        title: `Session #${session.number} archived.`,
        description: stopsWork
          ? "Undo unarchives the session. It doesn’t restart the run."
          : undefined,
        tone: "success",
      });
    } catch (error) {
      const message = describeArchiveError(error, "archive");
      setArchiveError(message);
      pushToast({
        description: message,
        priority: "assertive",
        title: isUnconfirmedSessionWrite(error)
          ? "Check the archive."
          : "Couldn’t archive session.",
        tone: "danger",
      });
    } finally {
      setArchivePending(null);
    }
  }

  async function handleUnarchive(expectedArchivedAt?: string, refreshActiveRoute = false) {
    if (phaseActionPending !== null || archivePending !== null) return;
    archiveUndoVersionRef.current = null;
    const currentSession = latestSessionRef.current;
    setArchiveError(null);
    setArchivePending("unarchive");
    const optimisticPatch: SessionMutationPatch = { archivedAt: null };

    try {
      const result = await runOptimisticMutation({
        optimistic: () =>
          setSession((current) => applySessionMutationPatch(current, optimisticPatch)),
        mutate: () =>
          unarchiveSessionFromClient({ expectedArchivedAt, sessionId: currentSession.id }),
        commit: (result) =>
          confirmSession((current) =>
            reconcileSessionMutationPatch(current, {
              archivedAt: result.archivedAt,
              phaseStatus: result.phaseStatus,
              updatedAt: result.updatedAt,
            }),
          ),
        rollback: () => rollbackSession(optimisticPatch),
      });
      if (result.archivedAt !== null) return;
      pushToast({
        priority: "polite",
        title: `Session #${currentSession.number} unarchived.`,
        tone: "success",
      });
      if (refreshActiveRoute) {
        if (mountedRef.current) {
          queuedMutationRefreshRef.current = true;
          setPostMutationRefreshRequested(true);
        } else {
          router.refresh();
        }
      }
    } catch (error) {
      const message = describeArchiveError(error, "unarchive");
      setArchiveError(message);
      pushToast({
        description: message,
        priority: "assertive",
        title: isUnconfirmedSessionWrite(error)
          ? "Check the archive."
          : "Couldn’t unarchive session.",
        tone: "danger",
      });
    } finally {
      setArchivePending(null);
    }
  }

  const archiveActions = session.archivedAt ? (
    <div className="mt-3 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <ArchivedRetentionActions
          initialStatus={
            initialData.retainedContent
              ? {
                  archivedAt: session.archivedAt,
                  erasedAt: initialData.retainedContent.erasedAt,
                  canErase:
                    initialData.retainedContent.canManage &&
                    archivePending === null &&
                    phaseActionPending === null,
                }
              : undefined
          }
          key={session.id + session.archivedAt}
          onErased={() => {
            archiveUndoVersionRef.current = null;
          }}
          sessionId={session.id}
        >
          <Button
            ref={archiveFocusRef}
            type="button"
            className="ui-button gap-1.5"
            disabled={archivePending !== null || phaseActionPending !== null}
            onClick={() => void handleUnarchive()}
          >
            {archivePending !== null ? (
              <>
                <Spinner />
                {archivePending === "archive" ? "Archiving…" : "Unarchiving…"}
              </>
            ) : (
              "Unarchive session"
            )}
          </Button>
        </ArchivedRetentionActions>
      </div>
      {archiveError ? <span className="text-xs text-danger">{archiveError}</span> : null}
    </div>
  ) : (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <Tooltip content="Archive session">
          <button
            ref={archiveFocusRef}
            type="button"
            className="ui-icon-button"
            aria-label="Archive session"
            aria-busy={archivePending === "archive" || undefined}
            disabled={archivePending !== null || phaseActionPending !== null || stopPending}
            onClick={() => {
              setArchiveError(null);
              if (archiveStopsWork) setArchiveDialogOpen(true);
              else void handleArchive(false);
            }}
          >
            {archivePending === "archive" ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <ArchiveIcon className="h-3.5 w-3.5" />
            )}
          </button>
        </Tooltip>
      </div>
      {archiveError ? <span className="text-xs text-danger">{archiveError}</span> : null}
    </div>
  );

  const currentTimelineEntry = stageTimeline.find(
    (entry) => entry.stage.id === session.currentStageId,
  );
  const showsStageStatus =
    stageFocus === "run" &&
    !session.archivedAt &&
    (session.phaseStatus === "in_progress" || session.phaseStatus === "rejected");
  const headerStatus = currentTimelineEntry
    ? sessionMetaStatus(
        currentTimelineEntry.stage.name,
        stageTimelineDisplayLabel(currentTimelineEntry, Boolean(session.archivedAt)),
        // The stage status block leads with "<stage> · Changes requested" for a rejected stage.
        showsStageStatus && session.phaseStatus === "rejected" ? "Changes requested" : null,
      )
    : undefined;
  const readOnlyReason = sessionReviewReadOnlyReason(session);
  const artifactViewer = artifactAvailable ? (
    <ArtifactPanel
      currentArtifactId={selectedStageIsCurrent ? (session.currentArtifactId ?? null) : undefined}
      emptyText={
        selectedStageIsSpecification
          ? "No specification recorded for this stage."
          : "No artifact recorded for this stage."
      }
      exactArtifact={exactTarget}
      ignoreUrlArtifact={!artifactLinkApplies}
      initialFormattedArtifact={initialFormattedArtifact}
      initialFormattedArtifactKey={initialFormattedArtifactKey}
      initialNow={renderNow}
      isAwaitingReview={selectedStageIsCurrent && session.phaseStatus === "awaiting_review"}
      isDrafting={false}
      latestArtifact={latestArtifact}
      loadLatest={Boolean(exactTarget) || pinnedEvidenceArtifact || shouldLoadLatestArtifact}
      onViewingHistoricalChange={setViewingHistoricalArtifact}
      onDisplayedArtifactChange={setDisplayedArtifact}
      onHeadingsChange={setArtifactHeadings}
      onRefreshSession={refreshSession}
      persistStageInUrl={!selectedStageIsCurrent}
      readOnlyReason={readOnlyReason ?? (exactReadOnly ? "historical_review" : null)}
      rejectionCount={selectedStageIsCurrent ? (session.rejectionCount ?? 0) : undefined}
      sessionId={session.id}
      sessionTitle={session.title}
      specification={selectedStageIsSpecification}
      stageSlug={selectedStageSlug}
      versionNamedAbove={artifactNamedAbove && reviewVersion !== undefined}
    />
  ) : null;
  const artifactToc =
    artifactHeadings.length > 0 ? (
      <ArtifactTableOfContents headings={artifactHeadings} />
    ) : initialArtifactHasHeadings ? (
      <ArtifactTableOfContentsPlaceholder />
    ) : null;
  const stopControl = exactTarget ? null : !session.archivedAt &&
    !publishingPullRequest &&
    (session.phaseStatus === "in_progress" || stopPending) &&
    phaseActionPending === null ? (
    <Button
      type="button"
      className="ui-button text-danger"
      disabled={stopPending || archivePending !== null || !stoppableRunId}
      onClick={() => void handleStopRun()}
    >
      <ActionButtonLabel idle="Stop run" pending={stopPending} pendingLabel="Stopping…" />
    </Button>
  ) : !session.archivedAt &&
    session.phaseStatus === "rejected" &&
    phaseActionPending === null &&
    archivePending === null ? undefined : null;

  function keepFocusedContentAboveDecision(event: FocusEvent<HTMLDivElement>) {
    const target = event.target;
    if (!event.currentTarget.contains(target)) return;
    const bar = document.getElementById(SESSION_REVIEW_DECISION_ID);
    if (!bar?.classList.contains(reviewLayout.decision) || bar.contains(target)) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== target) return;
      const style = getComputedStyle(bar);
      if (
        (style.position !== "sticky" && style.position !== "fixed") ||
        style.insetBlockEnd === "auto" ||
        style.visibility !== "visible"
      )
        return;
      const content = target.getBoundingClientRect();
      const decision = bar.getBoundingClientRect();
      const focusBottom = Math.min(content.bottom, content.top + 80);
      if (
        content.right > decision.left &&
        content.left < decision.right &&
        focusBottom > decision.top &&
        content.top < decision.bottom
      ) {
        window.scrollBy({
          behavior: "instant",
          top: focusBottom - decision.top + 8,
        });
      }
    });
  }

  return (
    <div className={reviewLayout.surface} onFocusCapture={keepFocusedContentAboveDecision}>
      <PageContainer className="px-3 pb-6 pt-4 sm:pt-7">
        <VisibleInteractionBoundary action="sessions_to_detail" />
        <SessionDetailHeader
          actions={session.archivedAt ? null : archiveActions}
          browseReturn={browseReturn}
          factoryName={initialData.factoryName}
          metaAction={
            <SessionDetailsControl
              creatorDisplayName={creatorDisplayName}
              initialNow={renderNow}
              repository={repository}
              session={session}
            />
          }
          sessionNumber={session.number}
          status={headerStatus}
          workspaceSlug={initialData.workspaceSlug}
          title={
            <EditableSessionTitle
              onTitleRejected={(title) => rollbackSession({ title })}
              onTitleSaved={handleTitleSaved}
              onTitleSubmitted={handleTitleSubmitted}
              sessionId={session.id}
              sessionNumber={session.number}
              title={session.title}
            />
          }
        />
        <DestructiveConfirmationDialog
          actionDisabled={Boolean(session.archivedAt) || phaseActionPending !== null || stopPending}
          actionLabel="Stop work and archive"
          description="This stops active work and cancels queued work. Unarchiving won’t restart this run."
          errorMessage={archiveError}
          onConfirm={() => void handleArchive(true)}
          onOpenChange={setArchiveDialogOpen}
          open={archiveDialogOpen}
          pending={archivePending === "archive"}
          pendingLabel="Stopping and archiving…"
          restoreFocusRef={archiveFocusRef}
          title={`Stop work and archive session #${session.number}?`}
        />
        <SessionPullRequestBanner
          canOpenReview={canApprove && !exactReadOnly}
          delivery={verification}
          onReviewOpened={() => void reviewEvidence.refresh()}
          publishingPullRequest={publishingPullRequest}
          repositoryFullName={repository?.fullName ?? null}
          session={session}
        />
        {verification?.requirements.deliveryMode === "code" && !exactReadOnly ? (
          <SessionReviewRepairs
            refreshKey={[
              session.phaseStatus,
              session.currentArtifactId ?? "",
              verification.reviewHold?.status ?? "",
              verification.reviewHold?.outcome ?? "",
            ].join(":")}
            sessionId={session.id}
          />
        ) : null}
        <SessionCompletionSummary
          // Undefined until the server answers, so nothing is promised either way.
          mergeRequest={prMerge ? prMerge.request : undefined}
          session={session}
        />
        <div className="mb-3 flex min-w-0 items-center gap-3">
          <StageTimeline
            onSelect={handleSelectStage}
            archived={Boolean(session.archivedAt)}
            selectionDisabled={Boolean(exactTarget)}
            selectedStageSlug={selectedStageSlug}
            timeline={stageTimeline}
          />
          <SessionContextLink className="max-sm:hidden" />
        </div>
        <SessionStageWorkspace
          stageName={selectedStageName}
          stageSlug={selectedStageSlug}
          specification={selectedStageIsSpecification}
          focus={stageFocus}
          emptyText={
            selectedStagePosition > currentStagePosition
              ? "This stage has not started yet."
              : "No output was recorded for this stage."
          }
          artifact={artifactViewer}
          status={
            showsStageStatus ? (
              <SessionStageStatus
                feedback={{
                  initialNow: renderNow,
                  refreshKey: `${session.rejectionCount ?? ""}:${session.currentArtifactId ?? ""}`,
                  stageSlug: session.currentStageSlug,
                }}
                phaseStatus={session.phaseStatus}
                sessionId={session.id}
                stageId={session.currentStageId}
                stageName={currentStageName}
              />
            ) : undefined
          }
          reviewHeader={handoff.title ? <SessionReviewHandoff {...handoff} /> : undefined}
          toc={artifactToc}
          context={
            <SessionInspector
              archiveActions={session.archivedAt ? archiveActions : undefined}
              creatorDisplayName={creatorDisplayName}
              initialNow={renderNow}
              repository={repository}
              returnTo={browseReturn?.href}
              session={session}
              workflowInspection={
                workflowInspection
                  ? {
                      header: workflowInspection,
                      readOnly: archivedFactory,
                      workspaceSlug: initialData.workspaceSlug,
                    }
                  : undefined
              }
              workspaceSlug={initialData.workspaceSlug}
            />
          }
          decision={
            <SessionReviewBar
              sessionId={session.id}
              approvalReview={approvalReview}
              verificationState={verificationState}
              deliveryEvidenceAvailable={verification?.requirements.deliveryMode === "code"}
              onRefreshReview={refreshReview}
              stageNames={stageNames}
              exactReviewRevision={exactTarget?.reviewRevision}
              approveLabel={
                approvalMerges
                  ? `Approve ${selectedStageName} and merge the pull request`
                  : `Approve ${selectedStageName}`
              }
              approveText={approvalMerges ? "Approve and merge" : undefined}
              approveDescription={approvalEffect}
              mode={
                showsSpecificationControl || (decisionMode.kind !== "reviewable" && handoff.status)
                  ? { kind: "running" }
                  : decisionMode
              }
              onApprove={(artifact, revision) =>
                void handlePhaseAction("approve", artifact, undefined, undefined, revision)
              }
              onReject={(feedback, artifact, submission) =>
                handlePhaseAction("reject", artifact, feedback, submission)
              }
              requestError={phaseActionError}
              reviewArtifact={reviewArtifact}
              phaseActionPending={phaseActionPending}
              stageName={selectedStageName}
            />
          }
          evidence={
            stageFocus === "run" || exactReadOnly ? null : (
              <SessionReviewEvidenceView
                evidence={reviewEvidence}
                historical={!selectedStageIsCurrent || viewingHistoricalArtifact}
                initialNow={renderNow}
                onBlockingChange={refreshReview}
                sessionId={session.id}
              />
            )
          }
          reviewControls={
            showsSpecificationControl ? (
              <div
                className="scroll-mt-20 focus-visible:outline-accent"
                id={SESSION_REVIEW_DECISION_ID}
                tabIndex={-1}
              >
                <SessionSpecificationControl
                  canAnswer={
                    Boolean(reviewArtifact) &&
                    !actionPending &&
                    (!exactTarget || exactReviewState === "clarification")
                  }
                  onAccepted={(receipt, artifactId) => {
                    if (receipt.feedbackBatchId) {
                      publishArtifactFeedbackSubmission({
                        sessionId: session.id,
                        artifactId,
                        batchId: receipt.feedbackBatchId,
                      });
                    }
                    queuedMutationRefreshRef.current = true;
                    setPostMutationRefreshRequested(true);
                  }}
                  refresh={async () => {
                    refreshSession();
                    await specification.refresh();
                  }}
                  sessionId={session.id}
                  view={specification.view}
                />
              </div>
            ) : null
          }
          activity={
            <SessionRefreshContext.Provider
              value={{ refresh: refreshSession, pending: refreshPending || actionPending }}
            >
              <SessionActivityPresentationProvider
                value={{
                  currentStage: {
                    id: session.currentStageId,
                    name: currentStageName,
                    phaseStatus: session.phaseStatus,
                  },
                  reviewIdentityUnavailable,
                  retryUnavailableReason: specificationExhausted
                    ? "The specification’s execution budget is exhausted."
                    : undefined,
                  stopControl,
                }}
              >
                <SessionActivityArchivedAtProvider archivedAt={session.archivedAt}>
                  {activity}
                </SessionActivityArchivedAtProvider>
              </SessionActivityPresentationProvider>
            </SessionRefreshContext.Provider>
          }
        />
      </PageContainer>
    </div>
  );
}

/** Phone-only header control that opens the session metadata as a bottom sheet. */
function SessionDetailsControl(
  props: Omit<
    ComponentProps<typeof SessionDetailsSheet>,
    "onOpenChange" | "open" | "restoreFocusRef"
  >,
) {
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="inline-flex min-h-11 shrink-0 items-center rounded-content px-1 text-xs font-medium text-muted hover:text-foreground focus-visible:outline-accent sm:hidden"
        onClick={() => {
          setRequested(true);
          setOpen(true);
        }}
      >
        Details
      </button>
      {requested ? (
        <SessionDetailsSheet
          {...props}
          onOpenChange={setOpen}
          open={open}
          restoreFocusRef={triggerRef}
        />
      ) : null}
    </>
  );
}

function SessionContextLink({ className }: { className?: string }) {
  return (
    <a
      className={cn(
        "inline-flex min-h-11 shrink-0 items-center rounded-content text-xs font-medium text-muted hover:text-foreground hover:underline focus-visible:outline-accent",
        className,
      )}
      href={`#${SESSION_CONTEXT_ID}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const context = document.getElementById(SESSION_CONTEXT_ID);
        if (!context) return;
        event.preventDefault();
        context.focus({ preventScroll: true });
        context.scrollIntoView({ block: "start", behavior: "instant" });
      }}
    >
      Session context
    </a>
  );
}

function EditableSessionTitle({
  onTitleRejected,
  onTitleSaved,
  onTitleSubmitted,
  sessionId,
  sessionNumber,
  title,
}: {
  onTitleRejected: (title: string) => void;
  onTitleSaved: (title: string, updatedAt: string) => void;
  onTitleSubmitted: (title: string) => void;
  sessionId: string;
  sessionNumber: number;
  title: string;
}) {
  const { pushToast } = useOptionalToast();
  const [draftTitle, setDraftTitle] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextBlurSaveRef = useRef(false);

  useEffect(() => {
    if (!isEditing) return;
    editInputRef.current?.focus();
  }, [isEditing]);

  useEffect(() => {
    if (!isEditing) return;
    editInputRef.current?.select();
  }, [isEditing]);

  function startEditing() {
    skipNextBlurSaveRef.current = false;
    setDraftTitle(title);
    setError(null);
    setIsEditing(true);
  }

  function cancelEditing() {
    skipNextBlurSaveRef.current = true;
    setDraftTitle(title);
    setError(null);
    setIsEditing(false);
  }

  async function saveTitle() {
    if (isSaving) return;

    const normalizedTitle = draftTitle.trim();

    if (!normalizedTitle) {
      setError("Enter a title.");
      return;
    }

    if (normalizedTitle === title) {
      setError(null);
      setIsEditing(false);
      return;
    }

    setIsSaving(true);
    setError(null);
    setIsEditing(false);
    onTitleSubmitted(normalizedTitle);

    try {
      const result = await updateSessionTitleFromClient({
        sessionId,
        title: normalizedTitle,
      });
      setDraftTitle(result.title);
      onTitleSaved(result.title, result.updatedAt);
      pushToast({ priority: "polite", title: "Session title updated.", tone: "success" });
    } catch (errorValue) {
      onTitleRejected(normalizedTitle);
      setIsEditing(true);
      setError(
        errorValue instanceof Error ? errorValue.message : "Failed to update session title.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  if (isEditing) {
    return (
      <div className="flex flex-col gap-2">
        {/* Keep a stable heading name for assistive tech while the visible title is an input. */}
        <h1 className="sr-only">{title}</h1>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            ref={editInputRef}
            aria-label={`Session #${sessionNumber} title`}
            aria-describedby={error ? `session-${sessionNumber}-title-error` : undefined}
            className="ui-input h-11 min-w-0 w-full px-3 py-1.5 text-[20px] font-semibold sm:text-[22px]"
            disabled={isSaving}
            value={draftTitle}
            onBlur={() => {
              if (skipNextBlurSaveRef.current) {
                skipNextBlurSaveRef.current = false;
                return;
              }
              void saveTitle();
            }}
            onChange={(event) => {
              setDraftTitle(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancelEditing();
              }
            }}
          />
        </div>
        {error ? (
          <p
            className="text-xs leading-4 text-danger"
            id={`session-${sessionNumber}-title-error`}
            role="alert"
          >
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <h1 className={cn(PAGE_HEADER_TITLE_CLASS, "min-w-0 max-sm:text-lg max-sm:leading-6")}>
      <button
        type="button"
        aria-busy={isSaving}
        className="max-w-full cursor-text max-sm:line-clamp-2 rounded-content text-left text-inherit outline-none transition-colors hover:text-accent focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-wait disabled:opacity-70"
        disabled={isSaving}
        onClick={startEditing}
      >
        {title}
        {isSaving ? <Spinner className="ml-2 align-middle text-muted" /> : null}
      </button>
    </h1>
  );
}
