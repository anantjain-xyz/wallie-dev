"use client";

import { useChangeMotion } from "@/components/ui/use-change-motion";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { useListKeyboardNavigation } from "@/components/app-shell/list-keyboard-navigation";
import { ArchiveIcon } from "@/components/shared/icons/archive-icon";
import { CheckIcon } from "@/components/shared/icons/check-icon";
import { PencilIcon } from "@/components/shared/icons/pencil-icon";
import { XIcon } from "@/components/shared/icons/x-icon";
import { Spinner } from "@/components/shared/spinner";
import { ActionMenu } from "@/components/ui/action-menu";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { Status, resolveStatusDefinition } from "@/components/ui/status";
import { useOptionalToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import {
  archiveSessionFromClient,
  describeArchiveError,
  unarchiveSessionFromClient,
  updateSessionTitleFromClient,
} from "@/features/sessions/client";
import {
  SessionDetailLink,
  SessionDetailLinkPrefetchBoundary,
} from "@/features/sessions/components/session-detail-link";
import { sessionInlineStatusClass } from "@/features/sessions/components/sessions-workbench";
import {
  SessionRowActionsSheet,
  isPhoneViewport,
  type SessionRowSheetAction,
} from "@/features/sessions/list/session-row-actions-sheet";
import {
  resolveOptimisticArchive,
  resolveOptimisticTitle,
  shouldApplyArchiveResult,
  type ArchiveOverride,
  type TitleOverride,
} from "@/features/sessions/list/sessions-list-mutations";
import { useSessionsLedgerVisibility } from "@/features/sessions/list/sessions-ledger-visibility";
import type { SessionFilterKey, SessionListItem } from "@/features/sessions/types";
import { sessionDisplayStatus, stoppedRunLabel } from "@/features/sessions/display-status";
import { isUnconfirmedSessionWrite } from "@/features/sessions/write-outcome";
import { cn } from "@/lib/utils";

/** Mutation + display fields only — keep the hydrated payload off full list RPC rows. */
export type SessionRowIslandSession = Pick<
  SessionListItem,
  "archivedAt" | "id" | "number" | "phaseStatus" | "latestRunStatus" | "title" | "updatedAt"
>;

type SessionRowIslandProps = {
  connections: ReactNode;
  detailHref: string;
  factoryName?: string;
  /** Server-rendered, non-interactive PR marker for the compact meta line. */
  pullRequestIndicator?: ReactNode;
  readOnly?: boolean;
  repositoryLabel: string | null;
  scope: SessionFilterKey;
  session: SessionRowIslandSession;
  stageName: string;
  updated: ReactNode;
};

function archiveOverrideFromSession(
  session: SessionRowIslandSession,
  next: Pick<SessionRowIslandSession, "archivedAt" | "phaseStatus">,
): ArchiveOverride {
  return {
    authoritativeArchivedAt: session.archivedAt,
    authoritativeUpdatedAt: session.updatedAt,
    archivedAt: next.archivedAt,
    phaseStatus: next.phaseStatus,
  };
}

type UndoResult = Awaited<ReturnType<typeof unarchiveSessionFromClient>>;

/**
 * Rows on the page by session. An Undo notice outlives the row that raised it:
 * another scope mounts a new row for the session, and that one must change.
 */
const undoListeners = new Map<
  string,
  Set<(result: UndoResult, undoneArchivedAt: string) => void>
>();

export function SessionRowIsland({
  connections,
  detailHref,
  factoryName,
  pullRequestIndicator,
  readOnly = false,
  repositoryLabel,
  scope,
  session,
  stageName,
  updated,
}: SessionRowIslandProps) {
  const router = useRouter();
  const { dismissToast, pushToast } = useOptionalToast();
  const visibility = useSessionsLedgerVisibility();
  const hideSession = visibility?.hideSession;
  const showSession = visibility?.showSession;
  // Decided once: a session that joins an open list slides in, rows present on load do not.
  const [arrived] = useState(() => visibility?.isArrival(session.id) ?? false);
  const archiveInFlightRef = useRef(false);
  const actionsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const titleLinkRef = useRef<HTMLAnchorElement | null>(null);
  const wasEditingRef = useRef(false);
  const [titleOverride, setTitleOverride] = useState<TitleOverride | null>(null);
  const [draftTitle, setDraftTitle] = useState(session.title);
  const [archiveOverride, setArchiveOverride] = useState<ArchiveOverride | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [archivePending, setArchivePending] = useState<"archive" | "unarchive" | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archiveDialogRequested, setArchiveDialogRequested] = useState(false);
  const [actionsSheetOpen, setActionsSheetOpen] = useState(false);
  const [actionsSheetRequested, setActionsSheetRequested] = useState(false);
  const sheetActionRef = useRef<SessionRowSheetAction | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const latestSessionRef = useRef(session);
  latestSessionRef.current = session;

  const displayTitle = resolveOptimisticTitle(session, titleOverride);
  const { archivedAt, phaseStatus } = resolveOptimisticArchive(session, archiveOverride);
  // Archiving an active session parks phaseStatus at rejected before the refresh
  // settles latestRunStatus to canceled. Ignore the stale active run during that
  // window so the pill keeps showing "Not running" instead of "In progress".
  const staleActiveRunAfterArchive =
    archiveOverride?.authoritativeUpdatedAt === session.updatedAt &&
    session.phaseStatus === "in_progress" &&
    phaseStatus === "rejected";
  const displayStatus = sessionDisplayStatus({
    phaseStatus,
    latestRunStatus: staleActiveRunAfterArchive ? null : session.latestRunStatus,
  });
  const statusLabel =
    displayStatus === "canceled"
      ? stoppedRunLabel
      : displayStatus === "rejected" &&
          archiveOverride?.authoritativeUpdatedAt === session.updatedAt &&
          session.phaseStatus === "in_progress"
        ? "Not running"
        : undefined;
  const isArchived = Boolean(archivedAt);
  const visibleStatusLabel = statusLabel ?? resolveStatusDefinition(displayStatus).label;
  const hiddenFromCurrentScope =
    (scope !== "archived" && archivePending === "archive") ||
    (scope === "all" && isArchived && session.archivedAt === null) ||
    (scope === "active" && isArchived) ||
    (scope === "archived" && (archivePending === "unarchive" || !isArchived));

  useLayoutEffect(() => {
    if (!hiddenFromCurrentScope) return;
    hideSession?.(session.id);
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        document.getElementById("sessions-search")?.focus();
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      showSession?.(session.id);
    };
  }, [hiddenFromCurrentScope, hideSession, session.id, showSession]);

  useEffect(() => {
    const apply = (result: UndoResult, undoneArchivedAt: string) => {
      const latest = latestSessionRef.current;
      setArchiveOverride(
        shouldApplyArchiveResult(result, latest, undoneArchivedAt)
          ? archiveOverrideFromSession(latest, {
              archivedAt: null,
              phaseStatus: result.phaseStatus,
            })
          : null,
      );
    };
    const listeners = undoListeners.get(session.id) ?? new Set();
    undoListeners.set(session.id, listeners.add(apply));
    return () => {
      listeners.delete(apply);
      if (!listeners.size && undoListeners.get(session.id) === listeners)
        undoListeners.delete(session.id);
    };
  }, [session.id]);

  function requestArchive() {
    if (archiveInFlightRef.current || hiddenFromCurrentScope) return;

    archiveInFlightRef.current = true;
    setArchivePending("archive");
    setArchiveDialogOpen(false);
    setArchiveError(null);
    const archivePromise = archiveSessionFromClient({ sessionId: session.id });

    const pendingToastId = pushToast({
      duration: Number.POSITIVE_INFINITY,
      priority: "polite",
      title: `Archiving session #${session.number}…`,
    });

    const archivedAtAtMutationStart = latestSessionRef.current.archivedAt;

    void archivePromise
      .then((result) => {
        archiveInFlightRef.current = false;
        setArchivePending(null);
        dismissToast(pendingToastId);
        const latestSession = latestSessionRef.current;
        if (!shouldApplyArchiveResult(result, latestSession, archivedAtAtMutationStart)) {
          setArchiveOverride(null);
          return;
        }

        // Archive can return archivedAt: null when a concurrent unarchive won, or
        // when cancel parked the session active with a newer phaseStatus/updatedAt.
        if (!result.archivedAt) {
          setArchiveOverride(
            archiveOverrideFromSession(latestSession, {
              archivedAt: null,
              phaseStatus: result.phaseStatus,
            }),
          );
          pushToast({
            priority: "polite",
            title: `Session #${session.number} is not archived.`,
          });
          router.refresh();
          return;
        }

        const archivedAtResult = result.archivedAt;
        setArchiveOverride(
          archiveOverrideFromSession(latestSession, {
            archivedAt: archivedAtResult,
            phaseStatus: result.phaseStatus,
          }),
        );
        pushToast({
          action: {
            altText: `Undo archive for session #${session.number}`,
            label: "Undo",
            onClick: () => {
              if (archiveInFlightRef.current) return;
              archiveInFlightRef.current = true;
              void (async () => {
                try {
                  const undoResult = await unarchiveSessionFromClient({
                    expectedArchivedAt: archivedAtResult,
                    sessionId: session.id,
                  });
                  if (undoResult.archivedAt !== null) {
                    pushToast({
                      description: "Refresh the list to check the current archive.",
                      title: "Could not undo archive.",
                      tone: "danger",
                    });
                    router.refresh();
                    return;
                  }
                  for (const apply of undoListeners.get(session.id) ?? [])
                    apply(undoResult, archivedAtResult);
                  pushToast({
                    priority: "polite",
                    title: `Archive undone for session #${session.number}.`,
                    tone: "success",
                  });
                  // Refresh so server-owned metaTrailing / ordering catch up after undo.
                  router.refresh();
                } catch (errorValue) {
                  pushToast({
                    description: describeArchiveError(errorValue, "unarchive"),
                    priority: "assertive",
                    title: `Could not undo archive for session #${session.number}.`,
                    tone: "danger",
                  });
                  if (isUnconfirmedSessionWrite(errorValue)) router.refresh();
                } finally {
                  archiveInFlightRef.current = false;
                }
              })();
            },
          },
          duration: 7000,
          priority: "polite",
          title: `Session #${session.number} archived.`,
          description: "Undo unarchives the session. It doesn’t restart work.",
          tone: "success",
        });
      })
      .catch((errorValue) => {
        archiveInFlightRef.current = false;
        setArchivePending(null);
        dismissToast(pendingToastId);
        pushToast({
          description: describeArchiveError(errorValue, "archive"),
          priority: "assertive",
          title: isUnconfirmedSessionWrite(errorValue)
            ? `Check session #${session.number}.`
            : `Could not archive session #${session.number}.`,
          tone: "danger",
        });
        if (isUnconfirmedSessionWrite(errorValue)) router.refresh();
      });
  }

  async function unarchive() {
    if (archivePending) return;
    setArchivePending("unarchive");
    setArchiveError(null);
    const authoritativeAtStart = latestSessionRef.current;
    setArchiveOverride(
      archiveOverrideFromSession(authoritativeAtStart, {
        archivedAt: null,
        phaseStatus,
      }),
    );

    try {
      const result = await unarchiveSessionFromClient({ sessionId: session.id });
      const latestSession = latestSessionRef.current;
      if (!shouldApplyArchiveResult(result, latestSession, authoritativeAtStart.archivedAt)) {
        setArchiveOverride(null);
        return;
      }
      setArchiveOverride(
        archiveOverrideFromSession(latestSession, {
          archivedAt: result.archivedAt,
          phaseStatus: result.phaseStatus,
        }),
      );
      pushToast({
        priority: "polite",
        title: `Session #${session.number} unarchived.`,
        tone: "success",
      });
      // Refresh so server-owned ordering catch up when the row stays visible.
      // Override clears once refreshed props diverge from the keyed authoritative snapshot.
      router.refresh();
    } catch (errorValue) {
      const message = describeArchiveError(errorValue, "unarchive");
      setArchiveOverride(null);
      // Toast survives even if this island was unmounted while the last archived row was hidden.
      pushToast({
        description: message,
        priority: "assertive",
        title: `Could not unarchive session #${session.number}.`,
        tone: "danger",
      });
      setArchiveError(message);
      if (isUnconfirmedSessionWrite(errorValue)) router.refresh();
    } finally {
      setArchivePending(null);
    }
  }

  useEffect(() => {
    if (isEditing) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    } else if (wasEditingRef.current) {
      titleLinkRef.current?.focus();
    }
    wasEditingRef.current = isEditing;
  }, [isEditing]);

  function startEditing() {
    setDraftTitle(displayTitle);
    setError(null);
    setIsEditing(true);
  }

  function cancelEditing() {
    setDraftTitle(displayTitle);
    setError(null);
    setIsEditing(false);
  }

  function getErrorMessage(errorValue: unknown) {
    return errorValue instanceof Error ? errorValue.message : "Failed to update session title.";
  }

  async function saveTitle() {
    if (isSaving) {
      return;
    }

    const normalizedTitle = draftTitle.trim();

    if (!normalizedTitle) {
      setError("Enter a title.");
      return;
    }

    if (normalizedTitle === displayTitle) {
      setDraftTitle(displayTitle);
      setError(null);
      setIsEditing(false);
      return;
    }

    setIsSaving(true);
    setError(null);
    const previousOverride = titleOverride;
    const titleAtMutationStart = latestSessionRef.current.title;
    const authoritativeAtStart = latestSessionRef.current;
    setTitleOverride({
      authoritativeTitle: authoritativeAtStart.title,
      authoritativeUpdatedAt: authoritativeAtStart.updatedAt,
      title: normalizedTitle,
    });
    setIsEditing(false);

    try {
      const result = await updateSessionTitleFromClient({
        sessionId: session.id,
        title: normalizedTitle,
      });
      const latestSession = latestSessionRef.current;
      const shouldApply =
        result.updatedAt >= latestSession.updatedAt || latestSession.title === titleAtMutationStart;
      if (shouldApply) {
        setTitleOverride({
          authoritativeTitle: latestSession.title,
          authoritativeUpdatedAt: latestSession.updatedAt,
          title: result.title,
        });
        pushToast({ priority: "polite", title: "Session title updated.", tone: "success" });
        // Refresh so the server ledger reorders by updated_at and metadata catches up.
        router.refresh();
      } else {
        setTitleOverride(null);
      }
    } catch (errorValue) {
      setTitleOverride(previousOverride);
      setDraftTitle(normalizedTitle);
      setIsEditing(true);
      setError(getErrorMessage(errorValue));
    } finally {
      setIsSaving(false);
    }
  }

  function requestArchiveOrUnarchive() {
    setArchiveError(null);
    if (isArchived) {
      void unarchive();
    } else {
      setArchiveDialogRequested(true);
      setArchiveDialogOpen(true);
    }
  }

  function openActionsSheet() {
    sheetActionRef.current = null;
    setActionsSheetRequested(true);
    setActionsSheetOpen(true);
  }

  // Below `sm` the row trigger opens a bottom action sheet instead of the dropdown. The
  // viewport is read at event time, so the server-rendered trigger is the same everywhere.
  function isPhoneTriggerEvent(event: React.SyntheticEvent) {
    const trigger = actionsTriggerRef.current;
    return Boolean(trigger?.contains(event.target as Node) && isPhoneViewport());
  }

  function handleSheetClosed() {
    const action = sheetActionRef.current;
    sheetActionRef.current = null;
    if (action === "rename") {
      startEditing();
      return;
    }
    if (action === "archive" || action === "unarchive") {
      requestArchiveOrUnarchive();
      if (action === "archive") return;
    }
    const trigger = actionsTriggerRef.current;
    if (trigger?.isConnected) trigger.focus();
  }

  function handleEditSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveTitle();
  }

  const titleErrorId = useId();
  const motionRef = useChangeMotion<HTMLDivElement>(hiddenFromCurrentScope ? "hidden" : "visible");

  if (hiddenFromCurrentScope) {
    return null;
  }

  return (
    <div
      ref={motionRef}
      data-list-nav-row=""
      role="row"
      className={cn(
        "session-list-row sessions-ledger-row group",
        arrived && "ui-list-arrival",
        (isEditing || archivePending !== null || error || archiveError) &&
          "content-visibility-interacting",
      )}
    >
      <div className="sessions-ledger-cell sessions-ledger-cell-session" role="cell">
        {isEditing ? (
          <form onSubmit={handleEditSubmit}>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
              <span className="font-mono type-annotation text-muted">#{session.number}</span>
              <input
                ref={editInputRef}
                aria-label={`Session #${session.number} title`}
                aria-describedby={error ? titleErrorId : undefined}
                aria-invalid={error && !draftTitle.trim() ? true : undefined}
                className="ui-input h-8 min-w-0 flex-1 px-2 py-1 text-[14px] font-medium"
                disabled={isSaving}
                value={draftTitle}
                onChange={(event) => {
                  setDraftTitle(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelEditing();
                  }
                }}
              />
              <div className="flex items-center gap-1">
                <Tooltip content="Save title">
                  <button
                    type="submit"
                    className="ui-icon-button h-8 w-8 text-accent"
                    aria-label={`Save title for session #${session.number}`}
                    disabled={isSaving}
                  >
                    {isSaving ? (
                      <Spinner className="h-3.5 w-3.5" label="Saving title" />
                    ) : (
                      <CheckIcon className="h-3.5 w-3.5" />
                    )}
                  </button>
                </Tooltip>
                <Tooltip content="Cancel title edit">
                  <button
                    type="button"
                    className="ui-icon-button h-8 w-8"
                    aria-label={`Cancel title edit for session #${session.number}`}
                    disabled={isSaving}
                    onClick={cancelEditing}
                  >
                    <XIcon className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
              </div>
            </div>
          </form>
        ) : (
          <div className="sessions-ledger-session-summary min-w-0">
            <span className="sessions-ledger-session-number type-code text-xs text-muted">
              #{session.number}
            </span>
            <Tooltip content={displayTitle}>
              <span className="sessions-ledger-session-title-clip">
                <SessionDetailLink
                  data-list-nav-target=""
                  href={detailHref}
                  trackSessionsToDetail
                  version={`${session.updatedAt}:${session.phaseStatus}:${session.latestRunStatus ?? ""}`}
                  aria-label={`Open session #${session.number}: ${displayTitle}`}
                  className="sessions-ledger-session-title min-w-0 break-words font-semibold text-foreground hover:text-accent focus-visible:[outline-offset:-2px]!"
                  ref={titleLinkRef}
                >
                  {displayTitle}
                </SessionDetailLink>
              </span>
            </Tooltip>
            <span aria-hidden="true" className="sessions-ledger-title-age">
              {updated}
            </span>
            {factoryName ? (
              <span className="sessions-ledger-factory col-start-2 min-w-0 break-words text-xs text-muted">
                {factoryName}
              </span>
            ) : null}
            {isArchived ? (
              <Status compact className="sessions-ledger-archived" value="archived" />
            ) : null}
            {connections ? <div className="sessions-ledger-connections">{connections}</div> : null}
            <div aria-hidden="true" className="sessions-ledger-title-flow">
              <span className="font-mono">#{session.number}</span>
              {/* Archived state comes before optional metadata; its icon always stays visible. */}
              {isArchived ? <Status aria-label={undefined} compact value="archived" /> : null}
              <span className="sessions-ledger-title-flow-shrink text-foreground">{stageName}</span>
              {displayStatus === "awaiting_review" ? (
                // CSS-drawn copy of the Status pill: this aria-hidden line is
                // repeated on every row, so keep its markup small.
                <span className="sessions-ledger-title-flow-review">{visibleStatusLabel}</span>
              ) : (
                <span className="font-medium">{visibleStatusLabel}</span>
              )}
              {factoryName ? (
                <span className="sessions-ledger-title-flow-shrink sessions-ledger-title-flow-factory">
                  {factoryName}
                </span>
              ) : null}
              {pullRequestIndicator ? (
                <span className="sessions-ledger-title-flow-pr font-mono">
                  {pullRequestIndicator}
                </span>
              ) : null}
            </div>
          </div>
        )}
        {error ? (
          <p className="mt-1 text-xs leading-4 text-danger" id={titleErrorId} role="alert">
            {error}
          </p>
        ) : null}
        {archiveError ? (
          <p className="mt-1 text-xs leading-4 text-danger" role="alert">
            {archiveError}
          </p>
        ) : null}
      </div>

      <div className="sessions-ledger-cell sessions-ledger-cell-stage" role="cell">
        <span className="sessions-ledger-cell-label">Stage</span>
        <span className="sessions-ledger-cell-value type-secondary text-foreground [overflow-wrap:anywhere]">
          {stageName}
        </span>
      </div>

      <div className="sessions-ledger-cell sessions-ledger-cell-status" role="cell">
        <span className="sessions-ledger-cell-label">Status</span>
        <Status
          className={sessionInlineStatusClass}
          compact
          label={statusLabel}
          value={displayStatus}
          wallie
        />
      </div>

      <div
        className={cn(
          "sessions-ledger-cell sessions-ledger-cell-repository",
          !repositoryLabel && "sessions-ledger-cell-repository-empty",
        )}
        role="cell"
      >
        <span className="sessions-ledger-cell-label">Repository</span>
        <Tooltip content={repositoryLabel} disabled={!repositoryLabel}>
          <span className="block min-w-0 truncate type-secondary text-muted">
            {repositoryLabel ?? "—"}
          </span>
        </Tooltip>
      </div>

      <div className="sessions-ledger-cell sessions-ledger-cell-updated" role="cell">
        <span className="sessions-ledger-cell-label">Updated</span>
        <span className="block type-label font-normal text-muted">{updated}</span>
      </div>

      <div
        className="sessions-ledger-cell sessions-ledger-cell-actions"
        role="cell"
        // Capture runs before the dropdown trigger's own handlers; preventing default on
        // pointer down and on the opening keys keeps the dropdown closed while the phone
        // sheet opens. The click is left alone: the dropdown ignores it, and the trigger's
        // tooltip needs it to cancel the hover delay, or it opens over the sheet and takes
        // the reader's Escape.
        onClickCapture={(event) => {
          if (isPhoneTriggerEvent(event)) openActionsSheet();
        }}
        onKeyDownCapture={(event) => {
          if (!["Enter", " ", "ArrowDown"].includes(event.key)) return;
          if (!isPhoneTriggerEvent(event)) return;
          event.preventDefault();
          openActionsSheet();
        }}
        onPointerDownCapture={(event) => {
          if (isPhoneTriggerEvent(event)) event.preventDefault();
        }}
      >
        {!isEditing && !readOnly ? (
          <>
            <ActionMenu
              className="h-8 w-8 shrink-0"
              disabled={isSaving || archivePending !== null}
              label={`Actions for session #${session.number}`}
              ref={actionsTriggerRef}
            >
              {/* The title tooltip never opens on touch; show the full title here. */}
              <DropdownMenuLabel className="hidden max-w-72 text-[13px] leading-5 font-medium normal-case tracking-normal break-words text-foreground pointer-coarse:block">
                {displayTitle}
              </DropdownMenuLabel>
              <DropdownMenuItem onSelect={startEditing}>
                <PencilIcon className="h-3.5 w-3.5" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem className="text-danger" onSelect={requestArchiveOrUnarchive}>
                <ArchiveIcon className="h-3.5 w-3.5" />
                {isArchived ? "Unarchive" : "Archive"} session
              </DropdownMenuItem>
            </ActionMenu>
            {actionsSheetRequested ? (
              <SessionRowActionsSheet
                isArchived={isArchived}
                onClosed={handleSheetClosed}
                onOpenChange={setActionsSheetOpen}
                onSelect={(action) => {
                  sheetActionRef.current = action;
                  setActionsSheetOpen(false);
                }}
                open={actionsSheetOpen}
                sessionNumber={session.number}
                title={displayTitle}
              />
            ) : null}
            {archiveDialogRequested || archiveDialogOpen || archivePending === "archive" ? (
              <DestructiveConfirmationDialog
                actionLabel="Archive session"
                description="Any running or queued work will stop. Undo unarchives the session but won’t restart work."
                onConfirm={requestArchive}
                onOpenChange={setArchiveDialogOpen}
                open={archiveDialogOpen}
                pending={archivePending === "archive"}
                pendingLabel="Archiving…"
                restoreFocusRef={actionsTriggerRef}
                title={`Archive session #${session.number}?`}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

const SESSIONS_LIST_NAVIGATION_LABELS = { next: "Next session", previous: "Previous session" };

export function SessionsLedger({ children }: { children: ReactNode }) {
  const rowGroupRef = useRef<HTMLDivElement>(null);
  useListKeyboardNavigation({
    containerRef: rowGroupRef,
    labels: SESSIONS_LIST_NAVIGATION_LABELS,
    sourceId: "sessions-ledger",
  });
  return (
    <SessionDetailLinkPrefetchBoundary>
      <div className="ui-sheet sessions-ledger" role="table" aria-label="Sessions">
        <div role="row" className="sessions-ledger-header">
          <div role="columnheader">Session</div>
          <div role="columnheader">Stage</div>
          <div role="columnheader">Status</div>
          <div role="columnheader">Repository</div>
          <div role="columnheader">Updated</div>
          <div role="columnheader" className="sr-only">
            Actions
          </div>
        </div>
        <div ref={rowGroupRef} role="rowgroup" className="divide-y divide-border">
          {children}
        </div>
      </div>
    </SessionDetailLinkPrefetchBoundary>
  );
}
