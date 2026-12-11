"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode, Ref } from "react";

import { WorkspaceNavigation } from "@/components/app-shell/navigation-motion";
import { useOptionalWorkspaceShortcuts } from "@/components/app-shell/workspace-shortcuts-context";
import type { WorkspaceDestination } from "@/components/app-shell/workspace-location";
import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import { ShortcutHint, shortcutSequenceDescription } from "@/components/ui/shortcut-hint";
import { Tooltip } from "@/components/ui/tooltip";
import { InboxNavBadge } from "@/features/factory-inbox/inbox-nav-badge";
import { cn } from "@/lib/utils";

export type ShellNavItem = {
  active: boolean;
  href: string;
  id: WorkspaceDestination;
  label: string;
};

const DESTINATION_SHORTCUTS: Record<WorkspaceDestination, readonly string[]> = {
  inbox: ["G", "I"],
  sessions: ["G", "S"],
  insights: ["G", "A"],
  factory: ["G", "F"],
  settings: ["G", ","],
};

export const navIconPaths = {
  sessions: "M5 4h8M5 8h8m-8 4h8M2.5 4h.1m-.1 4h.1m-.1 4h.1",
  inbox: "M2.5 8.5 4.5 3.5h7l2 5v4h-11zM2.5 8.5h3l1 1.5h3l1-1.5h3",
  insights: "M3 3.5v9h10.5M5.5 10l2.3-3 2 1.5 3.2-4",
  factory: "M2.5 13V6.5L6 8V5l3.5 2 1-4h2l1 10zM5 10h.1m2.9 0h.1m2.9 0h.1",
  settings: "M3 4.5h10m-10 7h10M6 3v3m4 4v3",
} satisfies Record<ShellNavItem["id"], string>;

export function NavigationIcon({ children }: { children: ReactNode }) {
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

export function WorkspaceNavLinks({
  getLinkProps,
  items,
  mobile = false,
}: WorkspaceNavLinksProps & { mobile?: boolean }) {
  const shortcutsEnabled = useOptionalWorkspaceShortcuts()?.enabled ?? true;

  return (
    <ul className="flex flex-1 flex-col gap-1">
      {items.map((item) => {
        const keys = DESTINATION_SHORTCUTS[item.id];
        const link = (
          <Link
            {...getLinkProps(item)}
            aria-current={item.active ? "page" : undefined}
            aria-description={shortcutsEnabled ? shortcutSequenceDescription(keys) : undefined}
            className={cn(
              "ui-shell-nav-link w-full min-w-0 gap-2.5",
              item.active && "ui-shell-nav-link-active font-semibold",
              mobile && "min-h-11",
            )}
          >
            <LinkPendingHint />
            <NavigationIcon>
              <path d={navIconPaths[item.id]} />
            </NavigationIcon>
            {item.label}
            {item.id === "inbox" ? <InboxNavBadge /> : null}
          </Link>
        );

        return (
          <li
            className={cn(item.id === "settings" && "mt-auto border-t border-border pt-2")}
            key={item.id}
          >
            {mobile ? (
              link
            ) : (
              <Tooltip
                content={
                  <span className="flex items-center gap-2">
                    {item.label}
                    <ShortcutHint alwaysVisible keys={keys} tone="on-tooltip" />
                  </span>
                }
                disabled={!shortcutsEnabled}
              >
                {link}
              </Tooltip>
            )}
          </li>
        );
      })}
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
  sidebarRef,
  wideContent,
}: WorkspaceNavLinksProps & {
  pathname: string;
  sidebarRef: Ref<HTMLElement>;
  wideContent: boolean;
}) {
  return (
    <aside
      className={cn(
        "sticky top-[var(--shell-scroll-padding)] hidden h-[calc(100svh-var(--shell-scroll-padding))] w-40 shrink-0 self-start border-r border-border bg-canvas",
        wideContent ? "xl:block" : "lg:block",
      )}
      data-shell-rail=""
      ref={sidebarRef}
    >
      <div className="flex h-full flex-col overflow-y-auto overscroll-contain p-2 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))]">
        <WorkspaceNavigation pathname={pathname} className="flex flex-1 flex-col gap-4">
          <WorkspaceNavLinks getLinkProps={getLinkProps} items={items} />
        </WorkspaceNavigation>
        <WorkspaceUtilityLinks />
      </div>
    </aside>
  );
}
