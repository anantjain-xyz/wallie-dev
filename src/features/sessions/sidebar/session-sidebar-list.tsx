"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { ArchiveIcon } from "@/components/shared/icons/archive-icon";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { PinIcon } from "@/components/shared/icons/pin-icon";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import { useOptionalToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import {
  archiveSessionFromClient,
  describeArchiveError,
  pinSessionFromClient,
  unarchiveSessionFromClient,
  unpinSessionFromClient,
} from "@/features/sessions/client";
import {
  isUnconfirmedSessionWrite,
  SessionWriteResponseError,
  sessionWriteRejection,
} from "@/features/sessions/write-outcome";
import { workspaceSessionDetailPath } from "@/lib/routes";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";
import { cn } from "@/lib/utils";

import { SessionSidebarContext } from "./session-sidebar-context";
import type { SessionSidebarWorkspace } from "./session-sidebar-nav";
import type { SidebarSession, SidebarSessionList } from "./session-sidebar-order";
import {
  createSessionSidebarSubscription,
  type SessionSidebarSnapshot,
} from "./session-sidebar-subscription";

const LOADING: SessionSidebarSnapshot = {
  list: null,
  loadingMore: false,
  loadMoreFailed: false,
  showAll: false,
  status: "loading",
};
const subscribeNothing = () => () => {};

/** The shell placeholder (session-sidebar-nav.tsx), until the first read. */
function SessionSidebarSkeleton() {
  return <div className="ui-session-skeleton" />;
}
const getLoading = () => LOADING;

/** The given subscription (fixtures, tests) or one of its own for the workspace. */
function useSessionSidebar({ id: workspaceId, slug: workspaceSlug }: SessionSidebarWorkspace) {
  const injected = useContext(SessionSidebarContext);
  const config = useSupabasePublicConfig();
  // Creating one has no side effects; it connects only once started.
  const own = useMemo(
    () =>
      injected ? null : createSessionSidebarSubscription({ config, workspaceId, workspaceSlug }),
    [config, injected, workspaceId, workspaceSlug],
  );
  useEffect(() => own?.start(), [own]);
  const subscription = injected ?? own;
  const snapshot = useSyncExternalStore(
    subscription?.subscribe ?? subscribeNothing,
    subscription?.getSnapshot ?? getLoading,
    subscription?.getServerSnapshot ?? getLoading,
  );
  return subscription ? { ...subscription, ...snapshot } : null;
}

export function recentsCollapsedKey(workspaceSlug: string) {
  return `wallie:sidebar:recents-collapsed:${workspaceSlug}`;
}

function readCollapsed(workspaceSlug: string) {
  try {
    return window.localStorage.getItem(recentsCollapsedKey(workspaceSlug)) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(workspaceSlug: string, collapsed: boolean) {
  try {
    if (collapsed) window.localStorage.setItem(recentsCollapsedKey(workspaceSlug), "1");
    else window.localStorage.removeItem(recentsCollapsedKey(workspaceSlug));
  } catch {
    // Private mode or a full quota: the choice lasts until reload.
  }
}

export function sessionRowTitle(session: SidebarSession) {
  return session.title.trim() || `Session #${session.number}`;
}

function SessionRow({
  current,
  forceActions,
  href,
  onArchive,
  onTogglePin,
  session,
}: {
  current: boolean;
  forceActions?: boolean;
  href: string;
  onArchive: (session: SidebarSession) => void;
  onTogglePin: (session: SidebarSession) => void;
  session: SidebarSession;
}) {
  const pinned = Boolean(session.pinnedAt);
  const pinLabel = `${pinned ? "Unpin" : "Pin"} session #${session.number}`;
  return (
    <li
      className="ui-session-row"
      data-actions-visible={forceActions ? "" : undefined}
      data-session-row={session.id}
    >
      <Tooltip content={sessionRowTitle(session)}>
        <Link
          aria-current={current ? "page" : undefined}
          className={cn(
            "ui-shell-nav-link ui-session-link w-full min-w-0",
            current && "ui-shell-nav-link-active",
          )}
          href={href}
          prefetch={false}
        >
          <LinkPendingHint />
          {pinned ? <PinIcon className="ui-session-pinned size-3.5 shrink-0" filled /> : null}
          <span className="truncate">{sessionRowTitle(session)}</span>
        </Link>
      </Tooltip>
      <span className="ui-session-actions">
        <Tooltip content={pinned ? "Unpin" : "Pin"}>
          <button
            aria-label={pinLabel}
            className="ui-session-action"
            data-session-pin=""
            onClick={() => onTogglePin(session)}
            type="button"
          >
            <PinIcon className="size-3.5" filled={pinned} />
          </button>
        </Tooltip>
        <Tooltip content="Archive">
          <button
            aria-label={`Archive session #${session.number}`}
            className="ui-session-action"
            data-session-archive=""
            onClick={() => onArchive(session)}
            type="button"
          >
            <ArchiveIcon className="size-3.5" />
          </button>
        </Tooltip>
      </span>
    </li>
  );
}

export type SessionSidebarViewProps = {
  collapsed: boolean;
  /** A row that shows its actions without hover (fixtures and screenshots). */
  forceActionsFor?: string;
  list: SidebarSessionList | null;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  onArchive: (session: SidebarSession) => void;
  /** Shows every session (again after a failed load) or only the preview. */
  onShowAll: (showAll: boolean) => void;
  onToggleCollapsed: () => void;
  onTogglePin: (session: SidebarSession) => void;
  pathname: string;
  showAll: boolean;
  /** False while showing the last list after a failed re-read. */
  verified: boolean;
  workspaceSlug: string;
};

/** How many sessions show before Show all, so the destinations below stay in view. */
export const SESSIONS_PREVIEW = 10;

/**
 * The rows under the Sessions destination, whose row is their heading: pins
 * first (marked with a pin), then recents. Pins always show; recents fill the
 * preview up. Renders right after the Sessions link, and the toggle sits at the
 * end of its row. Expanded, the list grows and the sidebar scrolls.
 */
export function SessionSidebarView({
  collapsed,
  forceActionsFor,
  list,
  loadingMore,
  loadMoreFailed,
  onArchive,
  onShowAll,
  onToggleCollapsed,
  onTogglePin,
  pathname,
  showAll,
  verified,
  workspaceSlug,
}: SessionSidebarViewProps) {
  const row = (session: SidebarSession) => {
    const href = workspaceSessionDetailPath(workspaceSlug, session.number);
    return (
      <SessionRow
        current={pathname === href || pathname.startsWith(`${href}/`)}
        forceActions={forceActionsFor === session.id}
        href={href}
        key={session.id}
        onArchive={onArchive}
        onTogglePin={onTogglePin}
        session={session}
      />
    );
  };
  const preview = Math.max(0, SESSIONS_PREVIEW - (list?.pinned.length ?? 0));
  const recent = (showAll ? list?.recent : list?.recent.slice(0, preview)) ?? [];
  const more = list && (list.hasMore || list.recent.length > recent.length);
  return (
    <>
      <button
        aria-expanded={!collapsed}
        aria-label="Session list"
        className="ui-session-action ui-session-toggle"
        onClick={onToggleCollapsed}
        type="button"
      >
        <ChevronDownIcon
          className={cn("size-3.5 transition-transform", collapsed && "-rotate-90")}
        />
      </button>
      {/* Unmounted rather than hidden: the navigation's highlight follows added and removed rows. */}
      {collapsed ? null : !list ? (
        <SessionSidebarSkeleton />
      ) : (
        <div
          aria-label="Sessions"
          className="ui-session-nav"
          data-session-nav=""
          data-verified={verified ? undefined : "false"}
          role="group"
        >
          {list.pinned.length ? <ul aria-label="Pinned">{list.pinned.map(row)}</ul> : null}
          {recent.length ? (
            <ul aria-label="Recents">{recent.map(row)}</ul>
          ) : list.pinned.length ? null : (
            <p className="ui-session-empty">No active sessions</p>
          )}
          {more ? (
            <button
              className="ui-shell-nav-link ui-session-more"
              disabled={loadingMore}
              onClick={() => onShowAll(true)}
              type="button"
            >
              {loadingMore
                ? "Loading…"
                : loadMoreFailed
                  ? "Couldn’t load all. Try again"
                  : "Show all"}
            </button>
          ) : null}
          {showAll && list.recent.length > preview ? (
            <button
              className="ui-shell-nav-link ui-session-more"
              onClick={() => onShowAll(false)}
              type="button"
            >
              Show less
            </button>
          ) : null}
        </div>
      )}
    </>
  );
}

/**
 * The live list: the workspace subscription's sessions with Pin/Unpin and
 * Archive on each row. Both act at once and roll back if the server refuses;
 * archive offers Undo, and asks first when work is still running.
 */
export function SessionSidebarList({ workspace }: { workspace: SessionSidebarWorkspace }) {
  const state = useSessionSidebar(workspace);
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const { pushToast } = useOptionalToast();
  const workspaceSlug = state?.workspaceSlug ?? "";
  const [collapsedBySlug, setCollapsedBySlug] = useState<Record<string, boolean>>({});
  const collapsed =
    collapsedBySlug[workspaceSlug] ?? (workspaceSlug ? readCollapsed(workspaceSlug) : false);
  const [confirming, setConfirming] = useState<SidebarSession | null>(null);

  if (!state) return <SessionSidebarSkeleton />;
  // Without Supabase (or outside a workspace) there is no list to show.
  if (state.status === "unavailable") return null;
  const sidebar = state;

  function togglePin(session: SidebarSession) {
    const pin = !session.pinnedAt;
    const handle = sidebar.applyOverride(session.id, {
      kind: "place",
      session: { ...session, pinnedAt: pin ? new Date().toISOString() : null },
    });
    (pin ? pinSessionFromClient : unpinSessionFromClient)({ sessionId: session.id }).then(
      () => handle.confirm(),
      (error: unknown) => {
        handle.revert();
        const atPinLimit = error instanceof SessionWriteResponseError && error.code === "pin_limit";
        pushToast({
          description: atPinLimit
            ? "You can pin up to 50 sessions. Unpin one first."
            : (sessionWriteRejection(error) ?? "Try again in a moment."),
          priority: "assertive",
          title: `Could not ${pin ? "pin" : "unpin"} session #${session.number}.`,
          tone: "danger",
        });
        if (isUnconfirmedSessionWrite(error)) sidebar.refresh();
      },
    );
  }

  function undoArchive(session: SidebarSession, archivedAt: string) {
    const handle = sidebar.applyOverride(session.id, { kind: "place", session });
    unarchiveSessionFromClient({ expectedArchivedAt: archivedAt, sessionId: session.id }).then(
      (result) => {
        if (result.archivedAt !== null) {
          handle.revert();
          pushToast({ priority: "assertive", title: "Could not undo archive.", tone: "danger" });
          sidebar.refresh();
          return;
        }
        handle.confirm();
        // The open page (the Sessions list, the session itself) reads from the server.
        router.refresh();
        pushToast({
          priority: "polite",
          title: `Archive undone for session #${session.number}.`,
          tone: "success",
        });
      },
      (error: unknown) => {
        handle.revert();
        pushToast({
          description: describeArchiveError(error, "unarchive"),
          priority: "assertive",
          title: `Could not undo archive for session #${session.number}.`,
          tone: "danger",
        });
        if (isUnconfirmedSessionWrite(error)) {
          sidebar.refresh();
          router.refresh();
        }
      },
    );
  }

  function archive(session: SidebarSession) {
    const handle = sidebar.applyOverride(session.id, { kind: "hide" });
    archiveSessionFromClient({ sessionId: session.id }).then(
      (result) => {
        if (!result.archivedAt) {
          handle.revert();
          pushToast({ priority: "polite", title: `Session #${session.number} is not archived.` });
          sidebar.refresh();
          return;
        }
        handle.confirm();
        // The open page (the Sessions list, the session itself) reads from the server.
        router.refresh();
        const archivedAt = result.archivedAt;
        pushToast({
          action: {
            altText: `Undo archive for session #${session.number}`,
            label: "Undo",
            onClick: () => undoArchive(session, archivedAt),
          },
          description: "Undo unarchives the session. It doesn’t restart work.",
          duration: 7000,
          priority: "polite",
          title: `Archived session #${session.number}`,
          tone: "success",
        });
      },
      (error: unknown) => {
        handle.revert();
        pushToast({
          description: describeArchiveError(error, "archive"),
          priority: "assertive",
          title: isUnconfirmedSessionWrite(error)
            ? `Check session #${session.number}.`
            : `Could not archive session #${session.number}.`,
          tone: "danger",
        });
        if (isUnconfirmedSessionWrite(error)) {
          sidebar.refresh();
          router.refresh();
        }
      },
    );
  }

  return (
    <>
      <SessionSidebarView
        collapsed={collapsed}
        list={state.list}
        loadingMore={state.loadingMore}
        loadMoreFailed={state.loadMoreFailed}
        onArchive={(session) =>
          // Archiving stops queued and running work, so those cases ask first, as the
          // ledger does. A rejected session can hold a queued rerun or retry.
          session.phaseStatus === "in_progress" || session.phaseStatus === "rejected"
            ? setConfirming(session)
            : archive(session)
        }
        onShowAll={state.setShowAll}
        onToggleCollapsed={() => {
          writeCollapsed(workspaceSlug, !collapsed);
          setCollapsedBySlug((current) => ({ ...current, [workspaceSlug]: !collapsed }));
        }}
        onTogglePin={togglePin}
        pathname={pathname}
        showAll={state.showAll}
        verified={state.status === "ready"}
        workspaceSlug={workspaceSlug}
      />
      {confirming ? (
        <DestructiveConfirmationDialog
          actionLabel="Archive session"
          description="Any running or queued work will stop. Undo unarchives the session but won’t restart work."
          onConfirm={() => {
            archive(confirming);
            setConfirming(null);
          }}
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          open
          pending={false}
          pendingLabel="Archiving…"
          title={`Archive session #${confirming.number}?`}
        />
      ) : null}
    </>
  );
}
