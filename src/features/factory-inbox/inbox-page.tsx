"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { iconClassName } from "@/components/shared/icons/icon";
import { TimeDisplay } from "@/components/shared/time-display";
import { useListKeyboardNavigation } from "@/components/app-shell/list-keyboard-navigation";
import { useRegisterShortcuts } from "@/components/app-shell/workspace-shortcuts-context";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { EmptyState } from "@/components/ui/page-sections";
import { PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import {
  sessionInlineStatusClass,
  SessionsWorkbench,
} from "@/features/sessions/components/sessions-workbench";
import { useRealtimeRecovery } from "@/features/wallie/realtime-recovery-context";
import { useOptionalPendingInbox } from "@/features/factory-inbox/inbox-pending-context";
import {
  factoryInboxSchema,
  type FactoryInbox,
  type FactoryInboxItem,
  type FactoryInboxKind,
} from "@/lib/factories/inbox-schema";
import {
  workspaceInboxPath,
  workspaceSessionDetailPath,
  workspaceSessionsPath,
} from "@/lib/routes";
import { sessionReviewQuery } from "@/lib/sessions/review-link";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

const ACCESS_RECHECK_MS = 30_000;

function RefreshIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={iconClassName(className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 16 16"
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 2.5v3.25h-3.25" />
    </svg>
  );
}
const INBOX_VIEWS = [
  { label: "All items", kind: undefined },
  { label: "Reviews", kind: "review" },
  { label: "Clarifications", kind: "clarification" },
] as const;

type InboxView =
  | { inbox: FactoryInbox; kind: "ready" }
  | { kind: "checking" | "offline" | "unavailable" | "factory_unavailable" | "error" };

type HiddenInboxKind = Exclude<InboxView["kind"], "ready">;

const HIDDEN_INBOX_MESSAGES: Record<HiddenInboxKind, string> = {
  checking: "Checking Inbox access…",
  offline: "You’re offline. Reconnect to refresh your Inbox.",
  unavailable: "Can’t show Inbox right now. Refresh to try again.",
  factory_unavailable: "This factory’s Inbox isn’t available.",
  error: "Couldn’t load Inbox. Refresh to try again.",
};

class InboxRefreshError extends Error {
  readonly status: number;

  constructor(
    status: number,
    readonly factoryUnavailable = false,
  ) {
    super("Inbox unavailable.");
    this.status = status;
  }
}

function isInboxAccessDenied(error: unknown) {
  return error instanceof InboxRefreshError && [401, 403, 404].includes(error.status);
}

function isOnline() {
  return typeof navigator === "undefined" || navigator.onLine;
}

export function FactoryInboxPage({
  cursor,
  factoryId,
  factoryScopeKey,
  factorySelector,
  hasActiveFactories = true,
  initialInbox,
  initialNow,
  kind,
  memberId,
  workspaceId,
  workspaceSlug,
}: {
  cursor: string | null;
  factoryId: string | null;
  factoryScopeKey: string;
  factorySelector?: ReactNode;
  hasActiveFactories?: boolean;
  initialInbox: FactoryInbox | null;
  initialNow: string;
  kind?: FactoryInboxKind;
  memberId: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const config = useSupabasePublicConfig();
  const { recovery } = useRealtimeRecovery();
  const reportVerifiedCounts = useOptionalPendingInbox()?.reportVerifiedCounts;
  const [view, setView] = useState<InboxView>(() =>
    initialInbox ? { inbox: initialInbox, kind: "ready" } : { kind: "unavailable" },
  );
  const [manualRefresh, setManualRefresh] = useState<"idle" | "pending" | "success">("idle");
  const manualRequest = useRef<symbol | null>(null);
  const inbox = view.kind === "ready" ? view.inbox : null;
  const scope = { factory: factoryId ?? "all", kind };
  const returnTo = workspaceInboxPath(workspaceSlug, { ...scope, cursor: cursor ?? undefined });
  const inboxViewIndex = INBOX_VIEWS.findIndex((entry) => entry.kind === kind);
  const previousInboxView = inboxViewIndex > 0 ? INBOX_VIEWS[inboxViewIndex - 1] : undefined;
  const nextInboxView =
    inboxViewIndex >= 0 && inboxViewIndex < INBOX_VIEWS.length - 1
      ? INBOX_VIEWS[inboxViewIndex + 1]
      : undefined;
  const navigateToInboxView = (target: (typeof INBOX_VIEWS)[number]) => {
    router.push(workspaceInboxPath(workspaceSlug, { ...scope, kind: target.kind }), {
      scroll: false,
    });
  };
  const inboxShortcuts: RegisteredShortcut[] = [
    {
      ariaKeyShortcuts: "[",
      enabled: Boolean(previousInboxView),
      id: "previous-inbox-view",
      keys: ["["],
      label: "Previous Inbox view",
      onTrigger: previousInboxView ? () => navigateToInboxView(previousInboxView) : undefined,
      section: "page",
      sequence: ["["],
    },
    {
      ariaKeyShortcuts: "]",
      enabled: Boolean(nextInboxView),
      id: "next-inbox-view",
      keys: ["]"],
      label: "Next Inbox view",
      onTrigger: nextInboxView ? () => navigateToInboxView(nextInboxView) : undefined,
      section: "page",
      sequence: ["]"],
    },
  ];
  useRegisterShortcuts("inbox-views", inboxShortcuts);

  useEffect(() => {
    let active = true;
    let requestSequence = 0;
    let lastVerifiedAt = Date.parse(initialNow);
    const query = new URLSearchParams({ workspaceId });
    if (factoryId) query.set("factoryId", factoryId);
    if (kind) query.set("kind", kind);
    if (cursor) query.set("cursor", cursor);

    const key = `factory-inbox:${workspaceId}:${factoryId ?? "all"}`;
    const filter = factoryId ? `factory_id=eq.${factoryId}` : `workspace_id=eq.${workspaceId}`;
    const unregister = recovery.register({
      key,
      role: "page",
      required: true,
      async refresh(signal) {
        const request = ++requestSequence;
        const isCurrent = () => active && request === requestSequence;
        const manual = manualRequest.current;
        const settleManual = (success: boolean) => {
          if (!isCurrent() || !manual || manualRequest.current !== manual) return;
          manualRequest.current = null;
          setManualRefresh(success ? "success" : "idle");
        };
        const hideIfCurrent = (kind: HiddenInboxKind) => {
          if (isCurrent()) setView({ kind });
        };
        const clearIfCurrent = () => {
          hideIfCurrent(isOnline() ? "checking" : "offline");
          settleManual(false);
        };
        signal.addEventListener("abort", clearIfCurrent, { once: true });
        // Hidden views move to checking while a read runs; fresh rows stay
        // visible so a revalidation never flashes the list empty.
        setView((current) => {
          if (current.kind === "ready") return current;
          const kind: HiddenInboxKind = isOnline() ? "checking" : "offline";
          return current.kind === kind ? current : { kind };
        });
        try {
          const response = await fetch(`/api/factories/inbox?${query}`, {
            cache: "no-store",
            signal,
          });
          if (!response.ok) {
            if (response.status === 404 && factoryId && isCurrent() && !signal.aborted) {
              const reason = await response.json().catch(() => null);
              if (reason?.code === "factory_unavailable" && isCurrent() && !signal.aborted) {
                router.refresh();
                throw new InboxRefreshError(response.status, true);
              }
            }
            throw new InboxRefreshError(response.status);
          }
          const verified = factoryInboxSchema.parse(await response.json());
          if (isCurrent() && !signal.aborted) {
            lastVerifiedAt = Date.now();
            setView({ inbox: verified, kind: "ready" });
            if (factoryId === null) reportVerifiedCounts?.(verified.counts);
            const confirmedScopeKey = response.headers.get("X-Wallie-Inbox-Factories");
            if (confirmedScopeKey && confirmedScopeKey !== factoryScopeKey) router.refresh();
            settleManual(true);
          }
        } catch (error) {
          if (isCurrent()) {
            setView(
              !isOnline()
                ? { kind: "offline" }
                : signal.aborted
                  ? { kind: "checking" }
                  : error instanceof InboxRefreshError && error.factoryUnavailable
                    ? { kind: "factory_unavailable" }
                    : isInboxAccessDenied(error)
                      ? { kind: "unavailable" }
                      : { kind: "error" },
            );
          }
          throw error;
        } finally {
          settleManual(false);
          signal.removeEventListener("abort", clearIfCurrent);
        }
      },
      subscribe(onStatus, isCurrent) {
        if (!config) return () => {};
        function invalidate() {
          if (isCurrent()) recovery.invalidate();
        }
        return subscribeDeferredAuthenticatedChannel(
          () => loadSupabaseBrowserClient(config),
          (supabase) =>
            supabase
              .channel(key)
              .on(
                "postgres_changes",
                { event: "UPDATE", schema: "public", table: "sessions", filter },
                invalidate,
              )
              .on(
                "postgres_changes",
                { event: "INSERT", schema: "public", table: "sessions", filter },
                invalidate,
              )
              .on(
                "postgres_changes",
                {
                  event: "UPDATE",
                  schema: "public",
                  table: "workspace_members",
                  filter: `id=eq.${memberId}`,
                },
                () => {
                  if (!isCurrent()) return;
                  hideSnapshot(isOnline() ? "checking" : "offline");
                  recovery.invalidate();
                },
              ),
          onStatus,
          isCurrent,
        );
      },
    });
    function recheck() {
      if (document.visibilityState !== "visible") return;
      if (!isOnline()) {
        hideSnapshot("offline");
        return;
      }
      if (Date.now() - lastVerifiedAt >= ACCESS_RECHECK_MS) hideSnapshot();
      recovery.invalidate();
    }
    function hideSnapshot(kind: HiddenInboxKind = "checking") {
      requestSequence++;
      setView((current) => (current.kind === kind ? current : { kind }));
    }
    function hideOffline() {
      manualRequest.current = null;
      setManualRefresh("idle");
      hideSnapshot("offline");
    }
    const interval = window.setInterval(recheck, ACCESS_RECHECK_MS);
    window.addEventListener("focus", recheck);
    window.addEventListener("offline", hideOffline);
    document.addEventListener("visibilitychange", recheck);
    if (!isOnline()) hideOffline();
    recovery.invalidate();
    return () => {
      active = false;
      unregister();
      window.clearInterval(interval);
      window.removeEventListener("focus", recheck);
      window.removeEventListener("offline", hideOffline);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [
    config,
    cursor,
    factoryId,
    factoryScopeKey,
    initialNow,
    kind,
    memberId,
    recovery,
    reportVerifiedCounts,
    router,
    workspaceId,
  ]);

  const pending = manualRefresh === "pending";
  const refreshDisabled = pending || view.kind === "offline";
  function refresh() {
    if (manualRequest.current || !isOnline()) return;
    manualRequest.current = Symbol();
    setManualRefresh("pending");
    recovery.retry();
    recovery.invalidate();
  }
  return (
    <SessionsWorkbench className="pt-2 sm:pt-10">
      <PageHeader
        actions={
          <>
            {factoryId === null || inbox ? factorySelector : null}
            <button
              aria-busy={pending}
              className="ui-button max-sm:hidden"
              disabled={refreshDisabled}
              onClick={refresh}
              type="button"
            >
              <ActionButtonLabel idle="Refresh" pending={pending} pendingLabel="Refreshing…" />
            </button>
            <button
              aria-busy={pending}
              aria-label="Refresh Inbox"
              className="ui-icon-button text-muted sm:hidden"
              disabled={refreshDisabled}
              onClick={refresh}
              type="button"
            >
              <RefreshIcon className={pending ? "motion-safe:animate-spin" : undefined} />
            </button>
          </>
        }
        actionsRightOnDesktop
        className="mb-2 items-center sm:mb-6"
        title="Inbox"
      />
      <p role="status" className="sr-only">
        {pending
          ? "Refreshing Inbox…"
          : manualRefresh === "success" && inbox
            ? "Inbox is up to date."
            : ""}
      </p>
      <section aria-labelledby="inbox-pending" className="ui-sheet">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border py-0.5 sm:px-5 sm:py-3.5">
          <h2 className="type-section-title max-sm:sr-only" id="inbox-pending">
            Pending items
          </h2>
          {inbox ? (
            <nav
              aria-label="Inbox item type"
              className="flex min-w-0 gap-1 max-sm:flex-1 max-sm:overflow-x-auto max-sm:px-2 max-sm:py-px sm:flex-wrap"
            >
              {INBOX_VIEWS.map(({ label, kind: option }) => {
                const count = option
                  ? inbox.counts[option]
                  : inbox.counts.review + inbox.counts.clarification;
                return (
                  <Link
                    aria-current={kind === option ? "page" : undefined}
                    className="ui-button min-h-11 border-transparent bg-transparent px-2.5 text-[13px] aria-[current=page]:border-border-control aria-[current=page]:bg-control-muted aria-[current=page]:font-semibold max-sm:shrink-0 max-sm:rounded-full sm:min-h-9 sm:px-2.5 sm:text-sm"
                    href={workspaceInboxPath(workspaceSlug, { ...scope, kind: option })}
                    key={label}
                    prefetch={false}
                    scroll={false}
                  >
                    <span className="flex items-baseline gap-1.5 sm:gap-2">
                      {option ? (
                        label
                      ) : (
                        // "All" is enough beside the counts on a phone; the name stays "All items".
                        <span>
                          All <span className="max-sm:sr-only">items</span>
                        </span>
                      )}{" "}
                      <span className="text-xs tabular-nums text-muted">
                        {count.toLocaleString("en-US")}
                      </span>
                    </span>
                  </Link>
                );
              })}
            </nav>
          ) : null}
        </div>
        {view.kind !== "ready" ? (
          <p role="status" className="max-w-[66ch] px-3 py-5 type-body text-foreground sm:px-5">
            {HIDDEN_INBOX_MESSAGES[view.kind]}
          </p>
        ) : view.inbox.items.length === 0 ? (
          !hasActiveFactories ? (
            <EmptyState
              description="Ask a workspace admin for access to an active factory."
              illustration="shield-idle"
              surface="embedded"
              title="No active factories are available to you."
            />
          ) : cursor ? (
            <EmptyState
              action={
                <Link
                  className="ui-button min-h-11 border-border-control sm:min-h-9"
                  href={workspaceInboxPath(workspaceSlug, { factory: "all", kind })}
                >
                  View Inbox across factories
                </Link>
              }
              description="Nothing else on this page—head back to the newest items."
              illustration="page-end"
              surface="embedded"
              title="You’ve reached the end of the inbox"
            />
          ) : factoryId ? (
            <InboxScopeRecovery
              kind={kind}
              message={
                kind === "review"
                  ? "No reviews waiting in this factory"
                  : kind === "clarification"
                    ? "No open questions in this factory"
                    : "All caught up in this factory"
              }
              workspaceSlug={workspaceSlug}
            />
          ) : (
            <EmptyState
              action={
                <Link
                  className="ui-button min-h-11 border-border-control sm:min-h-9"
                  href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
                >
                  View sessions
                </Link>
              }
              description={
                kind === "review"
                  ? "When an agent finishes a stage for review, it’ll land right here."
                  : kind === "clarification"
                    ? "When an agent has a question about the work, it’ll land right here."
                    : "When an agent finishes a stage for review or has a question, it’ll land right here."
              }
              illustration="inbox-clear"
              surface="embedded"
              title={
                kind === "review"
                  ? "No reviews waiting right now"
                  : kind === "clarification"
                    ? "No clarifications waiting right now"
                    : "Inbox zero—nothing waiting on you"
              }
            />
          )
        ) : (
          <InboxItemList
            allFactories={factoryId === null}
            initialNow={initialNow}
            items={view.inbox.items}
            returnTo={returnTo}
            workspaceSlug={workspaceSlug}
          />
        )}
        {inbox && (cursor || inbox.nextCursor) ? (
          <nav
            aria-label="Inbox pages"
            className="flex flex-wrap gap-2 border-t border-border px-4 py-3 sm:px-5"
          >
            {cursor ? (
              <Link
                className="ui-button"
                href={workspaceInboxPath(workspaceSlug, scope)}
                prefetch={false}
              >
                Back to newest
              </Link>
            ) : null}
            {inbox.nextCursor ? (
              <Link
                className="ui-button"
                href={workspaceInboxPath(workspaceSlug, {
                  ...scope,
                  cursor: inbox.nextCursor,
                })}
                prefetch={false}
              >
                Next page
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </SessionsWorkbench>
  );
}

export function FactoryInboxUnavailable({
  factorySelector,
  hasActiveFactories = true,
  kind,
  manageFactoriesHref,
  workspaceSlug,
}: {
  factorySelector: ReactNode;
  hasActiveFactories?: boolean;
  kind?: FactoryInboxKind;
  manageFactoriesHref?: string;
  workspaceSlug: string;
}) {
  return (
    <SessionsWorkbench className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-4 items-center sm:mb-6"
        title="Inbox"
      />
      <section aria-label="Inbox availability" className="ui-sheet">
        <InboxScopeRecovery
          description={
            hasActiveFactories
              ? "Refresh to try again. If it keeps happening, the factory may still be starting up."
              : "Ask a workspace admin for access to an active factory."
          }
          hasActiveFactories={hasActiveFactories}
          kind={kind}
          manageFactoriesHref={manageFactoriesHref}
          message={
            hasActiveFactories
              ? HIDDEN_INBOX_MESSAGES.factory_unavailable
              : "No active factories are available to you. Ask a workspace admin for access."
          }
          workspaceSlug={workspaceSlug}
        />
      </section>
    </SessionsWorkbench>
  );
}

function InboxScopeRecovery({
  description,
  hasActiveFactories = true,
  kind,
  manageFactoriesHref,
  message,
  workspaceSlug,
}: {
  description?: string;
  hasActiveFactories?: boolean;
  kind?: FactoryInboxKind;
  manageFactoriesHref?: string;
  message: string;
  workspaceSlug: string;
}) {
  return (
    <EmptyState
      action={
        <>
          {hasActiveFactories ? (
            <Link
              className="ui-button min-h-11 border-border-control sm:min-h-9"
              href={workspaceInboxPath(workspaceSlug, { factory: "all", kind })}
            >
              View Inbox across factories
            </Link>
          ) : null}
          {manageFactoriesHref ? (
            <Link className="ui-button min-h-11 sm:min-h-9" href={manageFactoriesHref}>
              Manage factories
            </Link>
          ) : null}
        </>
      }
      description={
        description ??
        (kind === "review"
          ? "Everything here has been reviewed. Check another factory or start a new session."
          : kind === "clarification"
            ? "Agents aren’t waiting on any clarifications here right now."
            : "No reviews or clarifications waiting here—enjoy the calm.")
      }
      illustration="inbox-clear"
      status
      surface="embedded"
      title={message}
    />
  );
}

const INBOX_GROUP_AGE_MS = 24 * 60 * 60 * 1000;
const REVIEW_STATUS_LABEL = "Awaiting review";
const CLARIFICATION_STATUS_LABEL = "Clarification needed";
const BLOCKING_STATUS_LABEL = "Open blocking request";

export type InboxItemGroup = {
  age: "recent" | "older";
  items: FactoryInboxItem[];
  /** Set when every item in the group shares it, so rows can omit it on phones. */
  kind: FactoryInboxKind | null;
  allBlocking: boolean;
};

/**
 * Splits the newest-first page into consecutive runs by waiting time, measured
 * against the server's render time so both renders agree. Order is never
 * changed: pagination and desktop keep the chronological list.
 */
export function groupInboxItems(items: readonly FactoryInboxItem[], now: string): InboxItemGroup[] {
  const nowMs = Date.parse(now);
  const groups: InboxItemGroup[] = [];
  for (const item of items) {
    const age = nowMs - Date.parse(item.occurredAt) >= INBOX_GROUP_AGE_MS ? "older" : "recent";
    const last = groups.at(-1);
    if (last?.age === age) {
      last.items.push(item);
      if (last.kind !== item.kind) last.kind = null;
      last.allBlocking &&= item.hasBlockingFeedback;
    } else {
      groups.push({ age, items: [item], kind: item.kind, allBlocking: item.hasBlockingFeedback });
    }
  }
  return groups;
}

function InboxGroupHeader({ group }: { group: InboxItemGroup }) {
  return (
    <li className="flex min-h-8 items-center gap-1.5 bg-canvas px-4 py-1.5 text-xs leading-4 font-semibold text-foreground sm:hidden">
      {group.kind ? (
        <span>
          {group.kind === "clarification" ? CLARIFICATION_STATUS_LABEL : REVIEW_STATUS_LABEL}
        </span>
      ) : null}
      {group.allBlocking ? <span className="text-danger">{BLOCKING_STATUS_LABEL}</span> : null}
      <span className={group.kind || group.allBlocking ? "font-medium text-muted" : undefined}>
        {group.kind || group.allBlocking
          ? group.age === "older"
            ? "waiting over a day"
            : "last 24 hours"
          : group.age === "older"
            ? "Waiting over a day"
            : "Last 24 hours"}
      </span>
      <span className="ml-auto font-medium tabular-nums text-muted">
        {group.items.length.toLocaleString("en-US")}
      </span>
    </li>
  );
}

const INBOX_LIST_NAVIGATION_LABELS = { next: "Next item", previous: "Previous item" };

/** Mounted only while items are shown, so J/K are registered only for a non-empty list. */
function InboxItemList({
  allFactories,
  initialNow,
  items,
  returnTo,
  workspaceSlug,
}: {
  allFactories: boolean;
  initialNow: string;
  items: readonly FactoryInboxItem[];
  returnTo: string;
  workspaceSlug: string;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useListKeyboardNavigation({
    containerRef: listRef,
    labels: INBOX_LIST_NAVIGATION_LABELS,
    sourceId: "inbox-items",
  });
  return (
    <ul className="divide-y divide-border" ref={listRef}>
      {groupInboxItems(items, initialNow).map((group) => (
        <Fragment key={`${group.age}-${group.items[0]?.sessionId}`}>
          <InboxGroupHeader group={group} />
          {group.items.map((item) => (
            <InboxRow
              allFactories={allFactories}
              group={group}
              initialNow={initialNow}
              item={item}
              key={item.sessionId}
              returnTo={returnTo}
              workspaceSlug={workspaceSlug}
            />
          ))}
        </Fragment>
      ))}
    </ul>
  );
}

function InboxRow({
  allFactories,
  group,
  initialNow,
  item,
  returnTo,
  workspaceSlug,
}: {
  allFactories: boolean;
  group: InboxItemGroup;
  initialNow: string;
  item: FactoryInboxItem;
  returnTo: string;
  workspaceSlug: string;
}) {
  const clarification = item.kind === "clarification";
  return (
    <li
      data-list-nav-row=""
      className="relative grid min-w-0 items-start gap-x-5 gap-y-1 px-3 py-3.5 focus-within:bg-control-hover hover:bg-control-hover max-sm:flex max-sm:items-center max-sm:gap-3 max-sm:px-4 max-sm:py-3 sm:px-5 md:grid-cols-[10rem_minmax(0,1fr)_minmax(6rem,8rem)]"
    >
      {/* Phones show the shared status in the group header; screen readers keep it per row. */}
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-0.5 max-sm:sr-only md:flex-col">
        <Status
          compact
          className={`${sessionInlineStatusClass} font-semibold text-foreground`}
          label={clarification ? CLARIFICATION_STATUS_LABEL : REVIEW_STATUS_LABEL}
          value="awaiting_review"
          wallie
        />
        {item.hasBlockingFeedback ? (
          <Status
            compact
            className={`${sessionInlineStatusClass} text-danger`}
            label={BLOCKING_STATUS_LABEL}
            value="blocked"
          />
        ) : null}
      </div>
      <div className="min-w-0 max-sm:flex-1">
        <h3 className="max-w-[68ch] text-[15px] leading-5 font-semibold text-foreground [overflow-wrap:anywhere] max-sm:truncate">
          <Link
            data-list-nav-target=""
            className="rounded-content after:absolute after:inset-0 hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-accent max-sm:focus-visible:outline-0 max-sm:focus-visible:after:outline-2 max-sm:focus-visible:after:-outline-offset-2 max-sm:focus-visible:after:outline-accent"
            href={workspaceSessionDetailPath(workspaceSlug, item.sessionNumber, {
              ...sessionReviewQuery(item),
              returnTo,
            })}
            prefetch={false}
          >
            {item.title}
          </Link>
        </h3>
        <p className="mt-1 text-xs leading-[18px] text-muted [overflow-wrap:anywhere] max-sm:hidden">
          {item.factoryName} · {item.stageName} · Version {item.artifactVersion}
        </p>
        <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-[13px] leading-5 whitespace-nowrap text-muted sm:hidden">
          {item.hasBlockingFeedback && !group.allBlocking ? (
            <span aria-hidden="true" className="shrink-0 font-semibold text-danger">
              Blocking ·
            </span>
          ) : null}
          <span className="shrink-0 font-mono text-xs">#{item.sessionNumber}</span>
          <span className="min-w-0 truncate">
            {item.stageName} · <span aria-hidden="true">v{item.artifactVersion}</span>
            <span className="sr-only">Version {item.artifactVersion}</span>
          </span>
          <span className="shrink-0 tabular-nums">
            · <TimeDisplay initialNow={initialNow} value={item.occurredAt} variant="relative" />
          </span>
          {allFactories ? (
            // A zero basis gives the factory only the space left over, so the stage
            // truncates only once the factory has none.
            <span className="min-w-0 flex-[1_1_0%] truncate max-[359px]:hidden">
              · {item.factoryName}
            </span>
          ) : null}
        </p>
      </div>
      <p className="min-w-0 text-xs leading-[18px] text-muted [overflow-wrap:anywhere] max-sm:hidden md:self-center md:text-right">
        {item.sourceLabel}
        {" · "}
        <TimeDisplay initialNow={initialNow} value={item.occurredAt} variant="relative" />
      </p>
      <span
        aria-hidden="true"
        className="inline-flex h-8 shrink-0 items-center rounded-content border border-border-control bg-sheet px-3 text-[13px] font-semibold text-foreground sm:hidden"
      >
        {clarification ? "Answer" : "Review"}
      </span>
    </li>
  );
}
