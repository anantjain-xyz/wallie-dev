"use client";

import Link from "next/link";
import { useId, type ComponentProps, type ReactNode, type Ref } from "react";

import type {
  NavigationGroup,
  RailSections,
} from "@/components/app-shell/grouped-workspace-navigation";
import { useNavigationGroupOpen } from "@/components/app-shell/navigation-group-preference";
import { WorkspaceNavigation } from "@/components/app-shell/navigation-motion";
import { useOptionalWorkspaceShortcuts } from "@/components/app-shell/workspace-shortcuts-context";
import type { WorkspaceDestination } from "@/components/app-shell/workspace-location";
import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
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
  workspace: ["G", "W"],
  settings: ["G", ","],
};

export const navIconPaths = {
  sessions: "M5 4h8M5 8h8m-8 4h8M2.5 4h.1m-.1 4h.1m-.1 4h.1",
  inbox: "M2.5 8.5 4.5 3.5h7l2 5v4h-11zM2.5 8.5h3l1 1.5h3l1-1.5h3",
  insights: "M3 3.5v9h10.5M5.5 10l2.3-3 2 1.5 3.2-4",
  factory: "M2.5 13V6.5L6 8V5l3.5 2 1-4h2l1 10zM5 10h.1m2.9 0h.1m2.9 0h.1",
  workspace: "M2.5 13.5h11M3.5 13.5v-10h6v10m0-7h3v7M5.5 6h1.5m-1.5 2.5h1.5M5.5 11h1.5",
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

export function DisclosureChevron({ open }: { open: boolean }) {
  return (
    <ChevronDownIcon
      className={cn(
        "motion-safe:transition-transform motion-safe:duration-150",
        open && "rotate-180",
      )}
    />
  );
}

/**
 * A destination with pages, as a collapsible rail group: the label still goes
 * to the destination's entry, and the chevron beside it shows or hides the
 * pages under their headings.
 */
function RailGroup({
  getLinkProps,
  groups,
  item,
  link,
  viewerId,
}: Pick<WorkspaceNavLinksProps, "getLinkProps"> & {
  groups: readonly NavigationGroup[];
  item: ShellNavItem;
  link: (childActive: boolean) => ReactNode;
  viewerId: string;
}) {
  const baseId = useId();
  const [open, toggle] = useNavigationGroupOpen({
    groupId: item.id,
    inside: item.active,
    viewerId,
  });
  const panelId = `${baseId}-pages`;
  const childActive = open && groups.some((group) => group.items.some(({ active }) => active));
  return (
    <>
      <div className="flex min-w-0 items-center gap-0.5">
        <div className="min-w-0 flex-1">{link(childActive)}</div>
        <button
          aria-controls={panelId}
          aria-expanded={open}
          aria-label={`${item.label} pages`}
          className="ui-shell-nav-link w-8 justify-center px-0 text-muted lg:px-0"
          onClick={toggle}
          type="button"
        >
          <DisclosureChevron open={open} />
        </button>
      </div>
      <nav
        aria-label={`${item.label} views`}
        className="ms-[1.125rem] mt-0.5 mb-1 flex flex-col gap-3 border-s border-border ps-1.5"
        data-rail-group={item.id}
        hidden={!open}
        id={panelId}
      >
        {/* A closed group renders no pages, keeping them out of every page's HTML. */}
        {(open ? groups : []).map((group) => {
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
                  {...getLinkProps({ ...item, active: page.active, href: page.href })}
                  aria-current={page.active ? "page" : undefined}
                  className={cn(
                    "ui-shell-nav-link min-h-8 w-full min-w-0",
                    page.active && "ui-shell-nav-link-active font-semibold",
                  )}
                  key={page.label}
                >
                  <LinkPendingHint />
                  {page.label}
                </Link>
              ))}
            </div>
          );
        })}
      </nav>
    </>
  );
}

export function WorkspaceNavLinks({
  getLinkProps,
  items,
  rail = {},
  viewerId,
}: WorkspaceNavLinksProps & { rail?: RailSections; viewerId: string }) {
  const shortcutsEnabled = useOptionalWorkspaceShortcuts()?.enabled ?? true;

  return (
    <ul className="flex flex-1 flex-col gap-1">
      {items.map((item) => {
        const keys = DESTINATION_SHORTCUTS[item.id];
        // With its group open on the current page, a destination reads as the
        // current section and the page under it carries the highlight.
        const link = (childActive = false) => (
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
              <NavigationIcon>
                <path d={navIconPaths[item.id]} />
              </NavigationIcon>
              {item.label}
              {item.id === "inbox" ? <InboxNavBadge /> : null}
            </Link>
          </Tooltip>
        );
        const groups = rail[item.id];

        return (
          <li
            className={cn(item.id === "settings" && "mt-auto border-t border-border pt-2")}
            key={item.id}
          >
            {groups?.length ? (
              <RailGroup
                getLinkProps={getLinkProps}
                groups={groups}
                item={item}
                link={link}
                viewerId={viewerId}
              />
            ) : (
              link()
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
  rail,
  sidebarRef,
  viewerId,
  wideContent,
}: WorkspaceNavLinksProps & {
  pathname: string;
  rail: RailSections;
  sidebarRef: Ref<HTMLElement>;
  viewerId: string;
  wideContent: boolean;
}) {
  return (
    <aside
      className={cn(
        "sticky top-[var(--shell-scroll-padding)] hidden h-[calc(100svh-var(--shell-scroll-padding))] w-52 shrink-0 self-start border-r border-border bg-canvas",
        wideContent ? "xl:block" : "lg:block",
      )}
      data-shell-rail=""
      ref={sidebarRef}
    >
      <div className="flex h-full flex-col overflow-y-auto overscroll-contain p-2 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))]">
        <WorkspaceNavigation pathname={pathname} className="flex flex-1 flex-col gap-4">
          <WorkspaceNavLinks
            getLinkProps={getLinkProps}
            items={items}
            rail={rail}
            viewerId={viewerId}
          />
        </WorkspaceNavigation>
        <WorkspaceUtilityLinks />
      </div>
    </aside>
  );
}
