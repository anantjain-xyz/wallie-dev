"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";

import {
  useOptionalWorkspaceShortcuts,
  useRegisterShortcuts,
} from "@/components/app-shell/workspace-shortcuts-context";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, useDialogDrawerDocked } from "@/components/ui/dialog";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { ControlTooltip } from "@/components/ui/tooltip";
import { useApprovalReview, type ApprovalReviewDelivery } from "./use-approval-review";
import type { BlockingReviewTarget } from "./blocking-review-target";
import { formatDeliveryBlocker, readinessStateLabel } from "./review-evidence-presentation";
import { SESSION_REVIEW_DECISION_ID } from "./session-review-handoff";
import type { ReviewMode } from "@/features/sessions/detail/review-mode";
import type {
  ArtifactReviewThread,
  ReviewCursor,
  ReviewThreadListPayload,
} from "@/features/sessions/review/types";
import { sessionSubmitShortcutHint } from "@/features/sessions/session-submit-shortcut";
import { cn } from "@/lib/utils";
import reviewLayout from "./session-review-layout.module.css";

const FEEDBACK_MAX = 4_000;
/** Read by the review layout to keep page content clear of the phone-pinned bar. */
export const DECISION_BLOCK_SIZE_PROPERTY = "--session-decision-block-size";

/** Publish the decision bar's rendered height while it is mounted. */
function reserveDecisionSpace(node: HTMLElement | null) {
  if (!node || typeof ResizeObserver === "undefined") return;
  const root = document.documentElement;
  const observer = new ResizeObserver(([entry]) => {
    const size = entry?.borderBoxSize?.[0]?.blockSize ?? node.getBoundingClientRect().height;
    root.style.setProperty(DECISION_BLOCK_SIZE_PROPERTY, `${Math.ceil(size)}px`);
  });
  observer.observe(node);
  return () => {
    observer.disconnect();
    root.style.removeProperty(DECISION_BLOCK_SIZE_PROPERTY);
  };
}
const THREAD_MAX = 20;
const subscribeToNothing = () => () => undefined;

// The Request changes form only appears after a tap; load it then.
const SessionFeedbackSheet = dynamic(() =>
  import("./session-feedback-sheet").then((module) => module.SessionFeedbackSheet),
);

const BlockingArtifactReviewPanel = dynamic(() =>
  import("@/features/sessions/review/review-panel").then((module) => module.ArtifactReviewPanel),
);

export type SessionReviewArtifact = { artifactId: string; stageId: string; version: number };
export type SessionFeedbackSubmission = {
  requestId: string;
  expectedReviewRevision: number;
  selectedThreadIds: string[];
};
export type SessionFeedbackActionOutcome = "accepted" | "rejected" | "unconfirmed";
export type FeedbackReviewSnapshot = ReviewThreadListPayload & {
  reviewRevision: number;
  submittedThreadRevisions: Record<string, number>;
};

function reviewDeliveryState(
  delivery: ApprovalReviewDelivery | null | undefined,
  verificationState?: ApprovalReviewDelivery["state"],
) {
  if (verificationState !== undefined) {
    return delivery?.required && delivery.state === verificationState ? delivery.state : "checking";
  }
  return delivery?.required ? delivery.state : null;
}

type SessionReviewBarProps = {
  sessionId?: string;
  approvalReview?: ReturnType<typeof useApprovalReview>;
  verificationState?: ApprovalReviewDelivery["state"];
  deliveryEvidenceAvailable?: boolean;
  onRefreshReview?: () => void;
  stageNames?: Readonly<Record<string, string>>;
  exactReviewRevision?: number;
  approveLabel: string;
  /** Visible button text; "Approve and merge" when final approval merges the PR. */
  approveText?: string;
  approveDescription?: string;
  mode: ReviewMode;
  onApprove: (artifact: SessionReviewArtifact | null, expectedReviewRevision?: number) => void;
  onReject: (
    feedback: string,
    artifact: SessionReviewArtifact | null,
    submission?: SessionFeedbackSubmission,
  ) => Promise<SessionFeedbackActionOutcome>;
  requestError?: string | null;
  reviewArtifact: SessionReviewArtifact | null;
  phaseActionPending: "approve" | "reject" | null;
  stageName?: string;
};

export function SessionReviewBar({
  sessionId,
  approvalReview: suppliedApprovalReview,
  verificationState,
  deliveryEvidenceAvailable,
  onRefreshReview,
  stageNames,
  exactReviewRevision,
  approveLabel,
  approveText = "Approve",
  approveDescription,
  mode,
  onApprove,
  onReject,
  reviewArtifact,
  phaseActionPending,
  requestError,
  stageName = "this stage",
}: SessionReviewBarProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  // Keeps the lazily loaded form mounted after its first open so it can animate out.
  const [feedbackSheetRequested, setFeedbackSheetRequested] = useState(false);
  const [blockingTarget, setBlockingTarget] = useState<BlockingReviewTarget | null>(null);
  const blockerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const refreshTriggerRef = useRef<HTMLButtonElement | null>(null);
  const blockerLabel = (target: BlockingReviewTarget) =>
    `${stageNames?.[target.stageSlug] ?? "Earlier stage"} · Version ${target.artifactVersion}`;
  const [feedbackDraft, setFeedbackDraft] = useState("");
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [unconfirmedKey, setUnconfirmedKey] = useState<string | null>(null);
  const [reviewSnapshot, setReviewSnapshot] = useState<FeedbackReviewSnapshot | null>(null);
  const reviewSnapshotRef = useRef<FeedbackReviewSnapshot | null>(null);
  const [selectedThreadIds, setSelectedThreadIds] = useState<string[]>([]);
  const selectedThreadsRef = useRef<string[]>([]);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewChanged, setReviewChanged] = useState(false);
  const [preview, setPreview] = useState<{ key: string; text: string } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewSequence = useRef(0);
  const drawerDocked = useDialogDrawerDocked();
  const acceptedReviewUpdateRef = useRef<string | null>(null);
  const approveDescriptionId = useId();
  const decisionHeadingId = useId();
  const feedbackRef = useRef<HTMLTextAreaElement | null>(null);
  const feedbackTitleRef = useRef<HTMLSpanElement | null>(null);
  const rejectInFlightRef = useRef(false);
  const rejectionArtifactRef = useRef<SessionReviewArtifact | null>(null);
  const rejectionStageRef = useRef(stageName);
  const requestChangesTriggerRef = useRef<HTMLButtonElement | null>(null);
  const approveButtonRef = useRef<HTMLButtonElement | null>(null);
  const approvalFocusRef = useRef<HTMLButtonElement | null>(null);
  const reviewLoadSequence = useRef(0);
  const reviewController = useRef<AbortController | null>(null);
  const requestMemory = useRef(new Map<string, string>());
  const currentApprovalReview = useApprovalReview(
    !suppliedApprovalReview && mode.kind === "reviewable" && mode.canApprove
      ? sessionId
      : undefined,
    reviewArtifact?.artifactId,
  );
  const approvalReview = suppliedApprovalReview ?? currentApprovalReview;
  const firstBlocker = approvalReview.value?.blockingTarget;
  const blockingCount = approvalReview.value?.blockingCount ?? 0;
  const refreshReview = onRefreshReview ?? (() => void approvalReview.refresh());
  const exactReviewClosed =
    exactReviewRevision !== undefined &&
    (mode.kind !== "reviewable" || approvalReview.value?.reviewRevision !== exactReviewRevision);
  // Server-owned PR delivery readiness gates only a configured final approval.
  // A missing evaluation is decided by the approval RPC, which fails closed.
  const delivery = approvalReview.value?.delivery ?? null;
  const deliveryState = reviewDeliveryState(delivery, verificationState);
  const deliveryBlocker = delivery?.blockers.find(
    (blocker) => blocker.code !== "artifact_blocking_feedback_open",
  );
  const artifactUnverified = Boolean(sessionId) && !reviewArtifact;
  const approvalBlocked =
    exactReviewClosed ||
    (Boolean(sessionId) &&
      (artifactUnverified ||
        !approvalReview.value ||
        blockingCount > 0 ||
        (deliveryState !== null && deliveryState !== "ready")));
  const phaseActionBusy = phaseActionPending !== null;
  const artifactChanged =
    dialogOpen &&
    (reviewArtifact?.artifactId !== rejectionArtifactRef.current?.artifactId ||
      reviewArtifact?.stageId !== rejectionArtifactRef.current?.stageId ||
      reviewArtifact?.version !== rejectionArtifactRef.current?.version);
  const reviewUnavailable = mode.kind !== "reviewable" && !phaseActionBusy;
  // A docked drawer leaves the stage timeline and version history in reach. Browsing them is
  // not the artifact changing: the review is still there to come back to.
  const browsingAway =
    artifactChanged && !reviewArtifact
      ? mode.kind === "other_stage"
        ? "stage"
        : mode.kind === "historical_version"
          ? "version"
          : null
      : null;
  const commentsChanged =
    reviewChanged ||
    (reviewSnapshot !== null &&
      (approvalReview.value?.reviewRevision ?? 0) > reviewSnapshot.reviewRevision);
  const previewKey = JSON.stringify([
    rejectionArtifactRef.current,
    reviewSnapshot?.reviewRevision,
    [...selectedThreadIds].sort(),
    feedbackDraft.trim(),
  ]);
  const replaysUnconfirmed = unconfirmedKey === previewKey && !commentsChanged && !artifactChanged;
  const displayedError =
    requestError ??
    feedbackError ??
    (replaysUnconfirmed && !reviewUnavailable && !exactReviewClosed
      ? "Rerun not confirmed. Your draft is still here. Retry the same submission."
      : null);
  const submitShortcutHint = useSyncExternalStore(
    subscribeToNothing,
    () => sessionSubmitShortcutHint(navigator.platform),
    () => null,
  );
  const shortcutsEnabled = useOptionalWorkspaceShortcuts()?.enabled ?? true;
  const requestChangesEnabled =
    mode.kind === "reviewable" && !(phaseActionBusy || artifactUnverified || exactReviewClosed);
  const showRequestChangesShortcut = requestChangesEnabled && shortcutsEnabled;
  const canApproveStage = mode.kind === "reviewable" && mode.canApprove;
  const approveEnabled = canApproveStage && !(phaseActionBusy || approvalBlocked);
  const showApproveShortcut = approveEnabled && shortcutsEnabled;
  const triggerApprove = useCallback(() => {
    if (!canApproveStage || phaseActionBusy || approvalBlocked) return;
    if (approveButtonRef.current && document.activeElement === approveButtonRef.current) {
      approvalFocusRef.current = approveButtonRef.current;
    }
    if (sessionId) onApprove(reviewArtifact, approvalReview.value?.reviewRevision);
    else onApprove(reviewArtifact);
  }, [
    approvalBlocked,
    approvalReview.value?.reviewRevision,
    canApproveStage,
    onApprove,
    phaseActionBusy,
    reviewArtifact,
    sessionId,
  ]);
  const openRequestChanges = useCallback(() => {
    if (dialogOpen) {
      // Already docked beside the artifact: the shortcut returns to the note.
      feedbackRef.current?.focus({ preventScroll: true });
      return;
    }
    const previous = rejectionArtifactRef.current;
    if (
      previous?.artifactId !== reviewArtifact?.artifactId ||
      previous?.stageId !== reviewArtifact?.stageId ||
      previous?.version !== reviewArtifact?.version
    ) {
      reviewSnapshotRef.current = null;
      selectedThreadsRef.current = [];
      acceptedReviewUpdateRef.current = null;
      setReviewSnapshot(null);
      setSelectedThreadIds([]);
      setReviewChanged(false);
      setSelectionNotice(
        feedbackDraft
          ? "Draft kept from the earlier artifact. Check it against this version before sending."
          : null,
      );
    }
    setFeedbackError(null);
    rejectionArtifactRef.current = reviewArtifact ? { ...reviewArtifact } : null;
    rejectionStageRef.current = stageName;
    setFeedbackSheetRequested(true);
    setDialogOpen(true);
  }, [dialogOpen, feedbackDraft, reviewArtifact, stageName]);
  const reviewShortcuts = useMemo<RegisteredShortcut[]>(
    () => [
      ...(canApproveStage
        ? [
            {
              ariaKeyShortcuts: "a",
              // A docked drawer hides the decision and keeps shortcuts live beside it: never
              // approve from a stray key while the reviewer is writing or reading a thread.
              enabled: approveEnabled && !dialogOpen && !blockingTarget,
              id: "approve-stage",
              keys: ["A"],
              label: approveLabel,
              onTrigger: triggerApprove,
              section: "page" as const,
              sequence: ["a"],
            },
          ]
        : []),
      {
        ariaKeyShortcuts: "r",
        // One drawer at a time: a docked blocking request keeps shortcuts live beside it.
        enabled: requestChangesEnabled && !blockingTarget,
        id: "request-changes",
        keys: ["R"],
        label: "Request changes",
        onTrigger: openRequestChanges,
        section: "page",
        sequence: ["r"],
      },
    ],
    [
      approveEnabled,
      approveLabel,
      blockingTarget,
      canApproveStage,
      dialogOpen,
      openRequestChanges,
      requestChangesEnabled,
      triggerApprove,
    ],
  );
  useRegisterShortcuts("session-review-bar", reviewShortcuts);

  async function previewFeedback() {
    const artifact = rejectionArtifactRef.current;
    const revision = reviewSnapshotRef.current?.reviewRevision;
    if (!sessionId || !artifact || revision === undefined) return;
    const sequence = ++previewSequence.current;
    setPreviewLoading(true);
    setFeedbackError(null);
    try {
      const response = await fetch(`/api/sessions/${sessionId}/feedback-batches/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artifactId: artifact.artifactId,
          version: artifact.version,
          expectedReviewRevision: revision,
          selectedThreadIds,
          note: feedbackDraft,
        }),
      });
      const result = await response.json();
      if (response.status === 409) void loadReview();
      if (!response.ok || typeof result.renderedFeedback !== "string")
        throw new Error("Couldn’t preview feedback. Your draft is still here.");
      if (sequence === previewSequence.current)
        setPreview({ key: previewKey, text: result.renderedFeedback });
    } catch (cause) {
      if (sequence === previewSequence.current)
        setFeedbackError(
          cause instanceof Error ? cause.message : "Couldn’t preview feedback. Draft kept.",
        );
    } finally {
      if (sequence === previewSequence.current) setPreviewLoading(false);
    }
  }

  const loadReview = useCallback(
    async (cursor: ReviewCursor | null = null, acceptUpdatedReview = false) => {
      const artifact = rejectionArtifactRef.current;
      if (!sessionId || !artifact) return;
      const sequence = ++reviewLoadSequence.current;
      reviewController.current?.abort();
      const controller = new AbortController();
      reviewController.current = controller;
      setReviewLoading(true);
      setReviewError(null);
      try {
        const query = new URLSearchParams({
          artifactId: artifact.artifactId,
          includeUnresolved: "true",
        });
        if (cursor) {
          query.set("cursorCreatedAt", cursor.createdAt);
          query.set("cursorId", cursor.id);
        }
        const response = await fetch(`/api/sessions/${sessionId}/reviews?${query}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => null)) as FeedbackReviewSnapshot | null;
        if (!response.ok) throw new Error("Couldn’t load inline comments.");
        if (
          !payload ||
          !("threads" in payload) ||
          !Array.isArray(payload.threads) ||
          !Number.isSafeInteger(payload.reviewRevision) ||
          payload.reviewRevision < 0
        )
          throw new Error("Could not confirm this review. Refresh comments before submitting.");
        if (controller.signal.aborted || sequence !== reviewLoadSequence.current) return;
        if (exactReviewRevision !== undefined && payload.reviewRevision !== exactReviewRevision) {
          setReviewChanged(true);
          return;
        }
        const current = reviewSnapshotRef.current;
        if (current && payload.reviewRevision < current.reviewRevision)
          throw new Error("Couldn’t confirm the current comments.");
        if (
          current &&
          payload.reviewRevision !== current.reviewRevision &&
          (cursor || !acceptUpdatedReview)
        ) {
          setReviewChanged(true);
          return;
        }
        const threads = new Map(payload.threads.map((thread) => [thread.id, thread]));
        if (current?.reviewRevision === payload.reviewRevision) {
          payload.nextCursor = cursor ? payload.nextCursor : current.nextCursor;
          payload.threads = [
            ...new Map(
              [...current.threads, ...payload.threads].map((thread) => [thread.id, thread]),
            ).values(),
          ];
          payload.mappings = { ...current.mappings, ...payload.mappings };
          payload.submittedThreadRevisions = {
            ...current.submittedThreadRevisions,
            ...payload.submittedThreadRevisions,
          };
        } else if (current && acceptUpdatedReview) {
          const selected = current.threads.filter((thread) =>
            selectedThreadsRef.current.includes(thread.id),
          );
          const missing = await Promise.all(
            selected
              .filter((thread) => !threads.has(thread.id))
              .map(async ({ id }) => {
                const response = await fetch(`/api/sessions/${sessionId}/reviews/${id}`, {
                  cache: "no-store",
                  signal: controller.signal,
                });
                if (response.status === 404) return null;
                if (!response.ok) throw new Error("Couldn’t refresh selected threads.");
                return (await response.json()) as {
                  thread: ArtifactReviewThread;
                  submittedThreadRevision: number | null;
                };
              }),
          );
          if (controller.signal.aborted || sequence !== reviewLoadSequence.current) return;
          for (const result of missing) {
            if (!result || result.thread.status !== "open") continue;
            const thread = result.thread;
            threads.set(thread.id, thread);
            payload.threads.push(thread);
            const mapping = current.mappings?.[thread.id];
            if (mapping) (payload.mappings ??= {})[thread.id] = mapping;
            if (result.submittedThreadRevision !== null)
              payload.submittedThreadRevisions[thread.id] = result.submittedThreadRevision;
          }
          const kept = selected
            .filter((thread) => {
              const updated = threads.get(thread.id);
              return updated?.status === "open" && updated.revision === thread.revision;
            })
            .map((thread) => thread.id);
          selectedThreadsRef.current = kept;
          setSelectedThreadIds(kept);
          setSelectionNotice(
            kept.length === selected.length
              ? null
              : "Threads that changed or closed are no longer selected.",
          );
        }
        if (acceptUpdatedReview) setReviewChanged(false);
        reviewSnapshotRef.current = payload;
        setReviewSnapshot(payload);
      } catch (error) {
        if (!controller.signal.aborted && sequence === reviewLoadSequence.current)
          setReviewError(
            error instanceof Error ? error.message : "Could not load inline comments.",
          );
      } finally {
        if (!controller.signal.aborted && sequence === reviewLoadSequence.current)
          setReviewLoading(false);
      }
    },
    [exactReviewRevision, sessionId],
  );

  const refreshDialogOnFocus = useEffectEvent(() => {
    if (
      phaseActionBusy ||
      artifactChanged ||
      reviewUnavailable ||
      reviewLoading ||
      rejectInFlightRef.current
    )
      return;
    void loadReview();
  });

  useEffect(() => {
    if (!dialogOpen || !sessionId) return;
    void loadReview();
    const refresh = () => refreshDialogOnFocus();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      reviewLoadSequence.current += 1;
      reviewController.current?.abort();
    };
  }, [dialogOpen, loadReview, sessionId]);

  // Docked beside the artifact, the reviewer is usually the one moving the review forward:
  // every inline comment they add changes its revision. Fold those updates in instead of
  // asking them to acknowledge their own work. Threads that changed are still deselected with
  // a notice, and each update is folded in once, so a review that cannot be confirmed falls
  // back to the explicit check a modal sheet always uses.
  const acceptReviewUpdate = useEffectEvent(() => void loadReview(null, true));
  const latestReviewRevision = approvalReview.value?.reviewRevision;
  const snapshotReviewRevision = reviewSnapshot?.reviewRevision;
  const acceptsReviewUpdates =
    drawerDocked && dialogOpen && Boolean(sessionId) && exactReviewRevision === undefined;
  useLayoutEffect(() => {
    if (!acceptsReviewUpdates || !commentsChanged || snapshotReviewRevision === undefined) return;
    if (reviewLoading || reviewError || phaseActionBusy || artifactChanged || reviewUnavailable)
      return;
    const update = `${snapshotReviewRevision}:${latestReviewRevision}`;
    if (acceptedReviewUpdateRef.current === update) return;
    acceptedReviewUpdateRef.current = update;
    acceptReviewUpdate();
  }, [
    acceptsReviewUpdates,
    artifactChanged,
    commentsChanged,
    latestReviewRevision,
    phaseActionBusy,
    reviewError,
    reviewLoading,
    reviewUnavailable,
    snapshotReviewRevision,
  ]);

  useLayoutEffect(() => {
    if (phaseActionBusy || !approvalFocusRef.current) return;
    const button = approvalFocusRef.current;
    approvalFocusRef.current = null;
    if (document.activeElement !== document.body) return;
    const target =
      button.isConnected && !button.disabled
        ? button
        : document.getElementById("session-run-activity");
    target?.focus({ preventScroll: true });
  }, [phaseActionBusy]);

  // An open drawer outlives the mode it was opened in: a reviewer can browse another stage or
  // version beside it, and its draft must still be there when they come back.
  const drawerOpen = dialogOpen || Boolean(blockingTarget);

  if (!drawerOpen && (mode.kind === "other_stage" || mode.kind === "completed")) {
    return null;
  }

  if (
    !drawerOpen &&
    (mode.kind === "archived" ||
      mode.kind === "canceled" ||
      mode.kind === "unauthorized" ||
      mode.kind === "failed" ||
      mode.kind === "unavailable" ||
      mode.kind === "historical_version")
  ) {
    return (
      <div className="ui-sheet mt-4 px-4 py-3" role="status">
        <p className="text-sm text-muted">{mode.reason}</p>
      </div>
    );
  }

  if (!drawerOpen && mode.kind === "running") {
    return null;
  }

  async function submitReject() {
    if (phaseActionBusy || exactReviewClosed || rejectInFlightRef.current) return;
    const trimmed = feedbackDraft.trim();
    const reviewRevision = reviewSnapshotRef.current?.reviewRevision;
    if (artifactChanged || reviewUnavailable) return;
    if (
      sessionId &&
      (reviewLoading || commentsChanged || reviewError || reviewRevision === undefined)
    ) {
      setFeedbackError("Refresh comments before submitting. Note kept.");
      return;
    }
    if (!trimmed && selectedThreadIds.length === 0) {
      setFeedbackError(
        sessionId
          ? "Write a note or select at least one inline thread."
          : "Feedback is required. Whitespace-only notes are not accepted.",
      );
      feedbackRef.current?.focus();
      return;
    }
    if (Array.from(trimmed).length > FEEDBACK_MAX) {
      setFeedbackError(`Use ${FEEDBACK_MAX.toLocaleString()} characters or fewer.`);
      feedbackRef.current?.focus();
      return;
    }

    setFeedbackError(null);
    rejectInFlightRef.current = true;
    try {
      let submission: SessionFeedbackSubmission | undefined;
      if (sessionId) {
        const ids = [...selectedThreadIds].sort();
        const fingerprint = JSON.stringify([
          rejectionArtifactRef.current,
          reviewRevision,
          ids,
          trimmed,
        ]);
        if (!requestMemory.current.has(fingerprint))
          requestMemory.current.set(fingerprint, crypto.randomUUID());
        submission = {
          requestId: requestMemory.current.get(fingerprint)!,
          expectedReviewRevision: reviewRevision!,
          selectedThreadIds: ids,
        };
      }
      const outcome = submission
        ? await onReject(trimmed, rejectionArtifactRef.current, submission)
        : await onReject(trimmed, rejectionArtifactRef.current);
      if (outcome === "accepted") {
        setUnconfirmedKey(null);
        setFeedbackDraft("");
        selectedThreadsRef.current = [];
        setSelectedThreadIds([]);
        setSelectionNotice(null);
        requestMemory.current.clear();
        setDialogOpen(false);
      } else if (outcome === "unconfirmed") {
        setUnconfirmedKey(previewKey);
        void loadReview();
      } else {
        if (replaysUnconfirmed) setUnconfirmedKey(null);
        void loadReview();
      }
    } catch {
      setUnconfirmedKey(previewKey);
    } finally {
      rejectInFlightRef.current = false;
    }
  }

  // While the artifact or its review comments are being confirmed the actions
  // are disabled. The check is announced without a row of its own, so nothing
  // moves when it finishes; only an error or a blocker adds the notice.
  const reviewChecked = mode.kind === "reviewable" && !phaseActionBusy;
  const checkingStatus = !reviewChecked
    ? null
    : artifactUnverified
      ? "Checking the displayed artifact…"
      : mode.canApprove && sessionId && !approvalReview.value && !approvalReview.error
        ? "Checking review comments…"
        : null;
  const showsDecisionNotice =
    reviewChecked &&
    !artifactUnverified &&
    mode.canApprove &&
    Boolean(sessionId) &&
    (Boolean(approvalReview.error) ||
      (Boolean(approvalReview.value) &&
        (blockingCount > 0 || (deliveryState !== null && deliveryState !== "ready"))));

  const feedbackArtifact = rejectionArtifactRef.current;
  const feedbackVersion = feedbackArtifact
    ? `${rejectionStageRef.current} v${feedbackArtifact.version}`
    : null;

  return (
    <>
      <section
        aria-labelledby={decisionHeadingId}
        id={mode.kind === "reviewable" ? SESSION_REVIEW_DECISION_ID : undefined}
        ref={reserveDecisionSpace}
        tabIndex={-1}
        inert={drawerOpen}
        data-drawer-open={drawerOpen ? "" : undefined}
        data-visual-viewport=""
        className={cn(
          reviewLayout.decision,
          "min-w-0 pt-2",
          "pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]",
          "pb-[max(0.75rem,env(safe-area-inset-bottom))]",
          drawerOpen && "invisible",
        )}
      >
        <h2
          className={cn(
            "sr-only text-sm font-semibold text-foreground",
            reviewLayout.decisionHeading,
          )}
          id={decisionHeadingId}
        >
          Stage decision
        </h2>
        {showsDecisionNotice ? (
          <div className="mb-2 flex flex-wrap items-center gap-x-3 text-xs text-muted [overflow-wrap:anywhere]">
            {approvalReview.error || blockingCount > 0 ? (
              <span role="status">
                {approvalReview.error ??
                  `Resolve ${blockingCount} blocking request${blockingCount === 1 ? "" : "s"} before approving.`}
              </span>
            ) : null}
            {firstBlocker ? (
              <button
                ref={blockerTriggerRef}
                type="button"
                className="min-h-11 text-left text-accent underline underline-offset-2 focus-visible:outline-accent sm:min-h-8"
                onClick={() => setBlockingTarget(firstBlocker)}
              >
                Open blocking request{" "}
                <span className="text-muted">({blockerLabel(firstBlocker)})</span>
              </button>
            ) : null}
            {approvalReview.error || (blockingCount > 0 && !firstBlocker) ? (
              <button
                ref={refreshTriggerRef}
                type="button"
                className="min-h-11 text-left text-accent underline underline-offset-2 focus-visible:outline-accent sm:min-h-8"
                onClick={(event) => {
                  event.currentTarget.closest("section")?.focus({ preventScroll: true });
                  void approvalReview.refresh();
                }}
              >
                {approvalReview.error ? "Reload comments" : "Find blocking request"}
              </button>
            ) : null}
            {deliveryState && deliveryState !== "ready" ? (
              <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-3">
                <span className="max-w-full" role="status">
                  GitHub delivery readiness:{" "}
                  {deliveryState === "checking"
                    ? "Checking…"
                    : `${readinessStateLabel(deliveryState)}.`}
                  {deliveryState !== "checking" && deliveryBlocker
                    ? ` ${formatDeliveryBlocker(deliveryBlocker)}`
                    : null}
                </span>
                {deliveryEvidenceAvailable ? (
                  <a
                    className="inline-flex min-h-11 items-center text-accent hover:underline focus-visible:outline-accent sm:min-h-8"
                    href="#review-evidence"
                  >
                    View GitHub evidence
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        <div
          className={cn(
            "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end sm:gap-4",
            reviewLayout.decisionActions,
          )}
        >
          {checkingStatus ? (
            <span className="sr-only" role="status">
              {checkingStatus}
            </span>
          ) : null}
          {mode.kind === "reviewable" && mode.canApprove ? (
            approveDescription ? (
              <p className="min-w-0 text-xs leading-5 text-foreground [overflow-wrap:anywhere]">
                {reviewArtifact ? (
                  <>
                    <span className="font-semibold">
                      {stageName} v{reviewArtifact.version}
                    </span>
                    <span aria-hidden="true"> · </span>
                  </>
                ) : null}
                <span id={approveDescriptionId}>{approveDescription}</span>
              </p>
            ) : null
          ) : (
            <p className="min-w-0 text-xs leading-5 text-muted" role="status">
              You can request changes. A stage approver must approve.
            </p>
          )}
          {/* `lg:px-3` keeps both decisions on one row of the 20rem desktop rail. */}
          <div
            className={cn(
              "gap-2 sm:flex sm:shrink-0 sm:flex-wrap",
              mode.kind === "reviewable" && mode.canApprove ? "grid grid-cols-2" : "flex",
            )}
          >
            <Button
              ref={requestChangesTriggerRef}
              type="button"
              aria-keyshortcuts={showRequestChangesShortcut ? "r" : undefined}
              className="ui-button min-h-11 min-w-0 whitespace-normal focus-visible:outline-accent sm:min-h-9 lg:px-3"
              disabled={phaseActionBusy || artifactUnverified || exactReviewClosed}
              onClick={openRequestChanges}
            >
              Request changes
              {showRequestChangesShortcut ? (
                <ShortcutHint className="ms-1.5" keys={["R"]} tone="on-control" />
              ) : null}
            </Button>
            {mode.kind === "reviewable" && mode.canApprove ? (
              <ControlTooltip content={checkingStatus} disabled={!checkingStatus}>
                <Button
                  ref={approveButtonRef}
                  type="button"
                  aria-keyshortcuts={showApproveShortcut ? "a" : undefined}
                  aria-label={phaseActionPending === "approve" ? undefined : approveLabel}
                  aria-describedby={approveDescription ? approveDescriptionId : undefined}
                  className="ui-button-primary min-h-11 min-w-0 whitespace-normal focus-visible:outline-accent sm:min-h-9 lg:px-3"
                  disabled={phaseActionBusy || approvalBlocked}
                  onClick={triggerApprove}
                >
                  <ActionButtonLabel
                    idle={
                      <>
                        <span>{approveText}</span>
                        {showApproveShortcut ? (
                          <ShortcutHint keys={["A"]} tone="on-primary" />
                        ) : null}
                      </>
                    }
                    pending={phaseActionPending === "approve"}
                    pendingLabel="Approving…"
                  />
                </Button>
              </ControlTooltip>
            ) : null}
          </div>
        </div>
      </section>

      <Dialog
        open={Boolean(blockingTarget)}
        onOpenChange={(open) => !open && setBlockingTarget(null)}
      >
        {blockingTarget && sessionId ? (
          <DialogContent
            title="Blocking request"
            description={blockerLabel(blockingTarget)}
            variant="drawer"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (
                blockerTriggerRef.current ??
                refreshTriggerRef.current ??
                document.getElementById(SESSION_REVIEW_DECISION_ID)
              )?.focus();
            }}
          >
            <BlockingArtifactReviewPanel
              syncLocation={false}
              sessionId={sessionId}
              artifactId={blockingTarget.artifactId}
              artifactVersion={blockingTarget.artifactVersion}
              initialThreadId={blockingTarget.threadId}
              historical={blockingTarget.artifactId !== reviewArtifact?.artifactId}
              anchor={null}
              onClearAnchor={() => undefined}
              onBlockingChange={refreshReview}
            />
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (phaseActionBusy && !open) return;
          setDialogOpen(open);
          if (!open) setFeedbackError(null);
        }}
      >
        {dialogOpen || feedbackSheetRequested ? (
          <SessionFeedbackSheet
            artifactChanged={artifactChanged}
            browsingAway={browsingAway}
            commentsChanged={commentsChanged}
            commentsUpdating={acceptsReviewUpdates && commentsChanged && reviewLoading}
            displayedError={displayedError}
            exactReviewClosed={exactReviewClosed}
            exactReviewRevision={exactReviewRevision}
            feedbackDraft={feedbackDraft}
            feedbackMax={FEEDBACK_MAX}
            feedbackRef={feedbackRef}
            feedbackTitleRef={feedbackTitleRef}
            feedbackVersion={feedbackVersion}
            onClose={() => setDialogOpen(false)}
            onDraftChange={(value) => {
              setFeedbackDraft(value);
              if (feedbackError) setFeedbackError(null);
            }}
            onLoadMore={(cursor) => void loadReview(cursor)}
            onPreview={() => void previewFeedback()}
            onReloadComments={() => {
              setFeedbackError(null);
              void loadReview(null, commentsChanged && exactReviewRevision === undefined);
            }}
            onRestoreFocus={() => {
              const trigger = requestChangesTriggerRef.current;
              (trigger && !trigger.disabled
                ? trigger
                : document.getElementById("session-run-activity")
              )?.focus({ preventScroll: true });
            }}
            onSubmit={() => void submitReject()}
            onToggleThread={(threadId, checked) => {
              if (checked && selectedThreadIds.length >= THREAD_MAX) {
                setFeedbackError(`Select at most ${THREAD_MAX} threads per revision.`);
                return;
              }
              const ids = checked
                ? [...selectedThreadsRef.current, threadId]
                : selectedThreadsRef.current.filter((id) => id !== threadId);
              selectedThreadsRef.current = ids;
              setSelectedThreadIds(ids);
              setFeedbackError(null);
            }}
            phaseActionBusy={phaseActionBusy}
            phaseActionPending={phaseActionPending}
            previewLoading={previewLoading}
            previewText={
              preview?.key === previewKey &&
              !commentsChanged &&
              !reviewError &&
              !artifactChanged &&
              !reviewUnavailable
                ? preview.text
                : null
            }
            rejectionArtifactId={rejectionArtifactRef.current?.artifactId}
            replaysUnconfirmed={replaysUnconfirmed}
            reviewError={reviewError}
            reviewLoading={reviewLoading}
            reviewSnapshot={reviewSnapshot}
            reviewUnavailable={reviewUnavailable}
            selectedThreadIds={selectedThreadIds}
            selectionNotice={selectionNotice}
            sessionId={sessionId}
            stageName={rejectionStageRef.current}
            submitShortcutHint={submitShortcutHint}
            threadMax={THREAD_MAX}
          />
        ) : null}
      </Dialog>
    </>
  );
}
