"use client";

import Link from "next/link";
import { useId, type ComponentProps, type ReactNode, type Ref } from "react";

import type {
  NavigationGroup,
  RailSections,
} from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceNavigation } from "@/components/app-shell/navigation-motion";
import { useOptionalWorkspaceShortcuts } from "@/components/app-shell/workspace-shortcuts-context";
import type { WorkspaceDestination } from "@/components/app-shell/workspace-location";
import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import { ShortcutHint, shortcutSequenceDescription } from "@/components/ui/shortcut-hint";
import { Tooltip } from "@/components/ui/tooltip";
import { BotNav } from "@/features/bots/bot-nav";
import { InboxNavBadge } from "@/features/factory-inbox/inbox-nav-badge";
import {
  SessionSidebarNav,
  type SessionSidebarScope,
} from "@/features/sessions/sidebar/session-sidebar-nav";
import { cn } from "@/lib/utils";

export type ShellNavItem = {
  active: boolean;
  href: string;
  id: WorkspaceDestination;
  label: string;
};

const DESTINATION_SHORTCUTS: Record<WorkspaceDestination, readonly string[]> = {
  bots: ["G", "T"],
  inbox: ["G", "I"],
  sessions: ["G", "S"],
  insights: ["G", "A"],
  factory: ["G", "F"],
  workspace: ["G", "W"],
  settings: ["G", ","],
};

const navIconPaths = {
  bots: "M4 5.5h8a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 12 12.5H4A1.5 1.5 0 0 1 2.5 11V7A1.5 1.5 0 0 1 4 5.5zM8 5.5V3m-2 5.5h.1m3.9 0h.1M6.5 10.5h3",
  sessions: "M5 4h8M5 8h8m-8 4h8M2.5 4h.1m-.1 4h.1m-.1 4h.1",
  inbox: "M2.5 8.5 4.5 3.5h7l2 5v4h-11zM2.5 8.5h3l1 1.5h3l1-1.5h3",
  insights: "M3 3.5v9h10.5M5.5 10l2.3-3 2 1.5 3.2-4",
  factory: "M2.5 13V6.5L6 8V5l3.5 2 1-4h2l1 10zM5 10h.1m2.9 0h.1m2.9 0h.1",
  workspace: "M2.5 13.5h11m-10 0v-10h6v10m0-6h3v6",
  settings: "M3 4.5h10m-10 7h10M6 3v3m4 4v3",
} satisfies Record<ShellNavItem["id"], string>;

function NavigationIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.2"
      viewBox="0 0 16 16"
    >
      {children}
    </svg>
  );
}

export function ShellNavIcon({ id }: { id: ShellNavItem["id"] }) {
  return (
    <NavigationIcon>
      <path d={navIconPaths[id]} />
    </NavigationIcon>
  );
}

export function NavigationMenuIcon() {
  return (
    <NavigationIcon>
      <path d="M2.5 4h11m-11 4h11m-11 4h11" />
    </NavigationIcon>
  );
}

export type WorkspaceNavLinksProps = {
  getLinkProps: (
    item: ShellNavItem,
  ) => Pick<
    ComponentProps<typeof Link>,
    "href" | "onClick" | "onFocus" | "onPointerEnter" | "prefetch"
  >;
  items: ShellNavItem[];
};

/**
 * The pages of the destination you are in, listed under it in the rail beneath
 * their headings. Other destinations stay one row: their label opens them.
 */
function RailPages({
  getLinkProps,
  groups,
  item,
}: Pick<WorkspaceNavLinksProps, "getLinkProps"> & {
  groups: readonly NavigationGroup[];
  item: ShellNavItem;
}) {
  const baseId = useId();
  return (
    <nav
      aria-label={`${item.label} views`}
      className="ms-[1.125rem] mt-0.5 mb-1 flex flex-col gap-3 border-s border-border ps-1.5"
      data-rail-group={item.id}
    >
      {groups.map((group) => {
        const headingId = `${baseId}-${group.id}`;
        return (
          <div
            aria-labelledby={group.label ? headingId : undefined}
            className="flex flex-col gap-0.5"
            key={group.id}
            role={group.label ? "group" : undefined}
          >
            {group.label ? (
              <span
                className="type-annotation px-3 pt-0.5 pb-0.5 font-semibold tracking-wide text-muted uppercase"
                id={headingId}
              >
                {group.label}
              </span>
            ) : null}
            {group.items.map((page) => (
              <Link
                key={page.label}
                {...getLinkProps({ ...item, active: page.active, href: page.href })}
                aria-current={page.active ? "page" : undefined}
                className={cn(
                  "ui-shell-nav-link min-h-8 w-full min-w-0",
                  page.active && "ui-shell-nav-link-active font-semibold",
                )}
              >
                <LinkPendingHint />
                {page.label}
              </Link>
            ))}
          </div>
        );
      })}
    </nav>
  );
}

export function WorkspaceNavLinks({
  beforeSettings,
  getLinkProps,
  items,
  rail = {},
}: WorkspaceNavLinksProps & {
  /** The desktop rail's session list, above Settings (which stays at the bottom). */
  beforeSettings?: ReactNode;
  rail?: RailSections;
}) {
  const shortcutsEnabled = useOptionalWorkspaceShortcuts()?.enabled ?? true;

  return (
    <ul className="flex flex-1 flex-col gap-1">
      {items.map((item) => {
        // The member's bots, like contacts in a messaging app, in place of one link.
        if (item.id === "bots") {
          return (
            <li key={item.id}>
              <BotNav
                href={item.href}
                icon={<ShellNavIcon id={item.id} />}
                linkProps={(href) => getLinkProps({ ...item, href })}
              />
            </li>
          );
        }
        const keys = DESTINATION_SHORTCUTS[item.id];
        // Only the destination you are in lists its pages, which keeps the
        // others' pages out of every page's HTML.
        const groups = (item.active && rail[item.id]) || [];
        // With one of its pages current, a destination reads as the current
        // section and the page under it carries the highlight.
        const childActive = groups.some((group) => group.items.some(({ active }) => active));
        const link = (
          <Tooltip
            content={
              <span className="flex items-center gap-2">
                {item.label}
                <ShortcutHint alwaysVisible keys={keys} tone="on-tooltip" />
              </span>
            }
            disabled={!shortcutsEnabled}
          >
            <Link
              {...getLinkProps(item)}
              aria-current={item.active ? "page" : undefined}
              aria-description={shortcutsEnabled ? shortcutSequenceDescription(keys) : undefined}
              className={cn(
                "ui-shell-nav-link w-full min-w-0 gap-2.5",
                item.active &&
                  (childActive
                    ? "font-semibold text-foreground"
                    : "ui-shell-nav-link-active font-semibold"),
              )}
            >
              <LinkPendingHint />
              <ShellNavIcon id={item.id} />
              {item.label}
              {item.id === "inbox" ? <InboxNavBadge /> : null}
            </Link>
          </Tooltip>
        );
        const row = (
          <li
            className={cn(item.id === "settings" && "mt-auto border-t border-border pt-2")}
            key={item.id}
          >
            {link}
            {groups.length ? (
              <RailPages getLinkProps={getLinkProps} groups={groups} item={item} />
            ) : null}
          </li>
        );
        if (item.id !== "settings" || !beforeSettings) return row;
        return [<li key="sessions">{beforeSettings}</li>, row];
      })}
      {beforeSettings && !items.some(({ id }) => id === "settings") ? (
        <li key="sessions">{beforeSettings}</li>
      ) : null}
    </ul>
  );
}

export function WorkspaceUtilityLinks({ mobile = false }: { mobile?: boolean }) {
  const shortcuts = useOptionalWorkspaceShortcuts();

  return (
    <div className="mt-1 flex flex-col gap-1 border-t border-border pt-2">
      {/* Keyboard shortcuts need a hardware keyboard, so the compact drawer omits the entry;
          the `?` key still opens the dialog at any width. */}
      {mobile ? null : (
        <button
          aria-keyshortcuts="?"
          className="ui-shell-nav-link w-full min-w-0 justify-between gap-2 text-muted"
          onClick={() => shortcuts?.openDialog()}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <NavigationIcon>
              <path d="M2 4.5h12v7H2zM4.5 7h.1m2 0h.1m2 0h.1m2 0h.1M4.5 9.5h7" />
            </NavigationIcon>
            <span className="truncate">Shortcuts</span>
          </span>
          <ShortcutHint keys={["?"]} tone="on-control" />
        </button>
      )}
      <Link
        aria-label="API docs (opens in a new tab)"
        className={cn(
          "ui-shell-nav-link w-full min-w-0 justify-between gap-2 text-muted",
          mobile && "min-h-11",
        )}
        href="/docs"
        prefetch={false}
        rel="noopener noreferrer"
        target="_blank"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <NavigationIcon>
            <path d="M3.5 3.5h5a2 2 0 0 1 2 2v7.5l-2-.8h-5zM10.5 5.5a2 2 0 0 1 2-2h.5v8.7h-2.5" />
          </NavigationIcon>
          <span className="truncate">API docs</span>
        </span>
        <ArrowUpRightIcon className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

export function WorkspaceSidebar({
  getLinkProps,
  items,
  pathname,
  rail,
  sessions,
  sidebarRef,
  wideContent,
}: WorkspaceNavLinksProps & {
  pathname: string;
  rail: RailSections;
  /** The workspace whose unarchived sessions the rail lists; none without it. */
  sessions?: SessionSidebarScope;
  sidebarRef: Ref<HTMLElement>;
  wideContent: boolean;
}) {
  return (
    <aside
      className={cn(
        "sticky top-[var(--shell-scroll-padding)] hidden h-[calc(100svh-var(--shell-scroll-padding))] w-66 shrink-0 self-start border-r border-border bg-canvas",
        wideContent ? "xl:block" : "lg:block",
      )}
      data-shell-rail=""
      ref={sidebarRef}
    >
      <div className="flex h-full flex-col overflow-y-auto overscroll-contain p-2 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))]">
        <WorkspaceNavigation pathname={pathname} className="flex flex-1 flex-col gap-4">
          <WorkspaceNavLinks
            // Desktop rail only: the drawer renders WorkspaceNavLinks without it (no hover on touch).
            beforeSettings={sessions ? <SessionSidebarNav {...sessions} /> : undefined}
            getLinkProps={getLinkProps}
            items={items}
            rail={rail}
          />
        </WorkspaceNavigation>
        <WorkspaceUtilityLinks />
      </div>
    </aside>
  );
}
