"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId } from "react";

import type {
  DrawerSections,
  NavigationGroup,
  NavigationLink,
} from "@/components/app-shell/grouped-workspace-navigation";
import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import {
  ShellNavIcon,
  type ShellNavItem,
  type WorkspaceNavLinksProps,
  WorkspaceUtilityLinks,
} from "@/components/app-shell/workspace-sidebar";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import { BotNav } from "@/features/bots/bot-nav";
import { InboxNavBadge } from "@/features/factory-inbox/inbox-nav-badge";
import { allowWorkspacePageLeave } from "@/features/settings/settings-leave-guard";
import { cn } from "@/lib/utils";

// Loaded on demand by the shell header: only the open drawer needs it.

function DrawerPageLink({
  getLinkProps,
  indent,
  item,
  label,
  page,
}: Pick<WorkspaceNavLinksProps, "getLinkProps"> & {
  indent: "page" | "group-page";
  item: ShellNavItem;
  label: string;
  page: NavigationLink;
}) {
  // Workspace pages register the Settings leave guard, so their links consult it.
  const guarded = item.id === "workspace";
  const router = useRouter();
  const { startNavigation, stopNavigation } = useOptionalRouteProgress();
  return (
    <Link
      {...getLinkProps({ ...item, active: page.active, href: page.href })}
      onNavigate={
        guarded
          ? (event) => {
              const leave = () => {
                startNavigation(page.href);
                router.push(page.href);
              };
              if (allowWorkspacePageLeave("workspace", leave)) return;
              event.preventDefault();
              stopNavigation();
            }
          : undefined
      }
      aria-current={page.active ? "page" : undefined}
      className={cn(
        "ui-shell-nav-link min-h-11 w-full min-w-0",
        indent === "page" ? "ps-9" : "ps-12",
        page.active && "ui-shell-nav-link-active font-semibold",
      )}
    >
      <LinkPendingHint />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/**
 * The pages of the destination you are in, under their headings, as in the
 * desktop rail. Other destinations stay one row: their label opens them.
 */
function DrawerPageGroups({
  getLinkProps,
  groups,
  item,
}: Pick<WorkspaceNavLinksProps, "getLinkProps"> & {
  groups: NavigationGroup[];
  item: ShellNavItem;
}) {
  const baseId = useId();
  return (
    <ul aria-label={`${item.label} views`} className="flex flex-col gap-0.5 pt-0.5">
      {groups.map((group) => {
        const pages = group.items.map((page) => (
          <li key={page.label}>
            <DrawerPageLink
              getLinkProps={getLinkProps}
              indent={group.label ? "group-page" : "page"}
              item={item}
              label={page.label}
              page={page}
            />
          </li>
        ));
        if (!group.label) return pages;
        const headingId = `${baseId}-${group.id}`;
        return (
          <li aria-labelledby={headingId} key={group.id} role="group">
            <span
              className="type-annotation block ps-9 pt-2 pb-0.5 font-semibold tracking-wide text-muted uppercase"
              id={headingId}
            >
              {group.label}
            </span>
            <ul className="flex flex-col gap-0.5 pt-0.5">{pages}</ul>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The compact (drawer) navigation: like the desktop rail, the destination you
 * are in lists its pages under it, and every other destination is one row.
 */
export function WorkspaceDrawerNavigation({
  factoryLabel,
  getLinkProps,
  items,
  sections,
  workspaceName,
}: WorkspaceNavLinksProps & {
  factoryLabel?: string | null;
  sections: DrawerSections;
  workspaceName: string;
}) {
  const router = useRouter();
  const { startNavigation, stopNavigation } = useOptionalRouteProgress();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <dl className="flex min-w-0 shrink-0 items-center gap-2.5 border-y border-border p-2">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-full border border-(--panel-edge) bg-panel text-[13px] font-semibold text-foreground"
        >
          {workspaceName.trim().charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0">
          <dt className="sr-only">Workspace</dt>
          <dd className="truncate text-sm leading-5 font-semibold text-foreground">
            {workspaceName}
          </dd>
          {factoryLabel ? (
            <>
              <dt className="sr-only">Factory</dt>
              <dd className="truncate text-xs leading-4 text-muted">{factoryLabel}</dd>
            </>
          ) : null}
        </div>
      </dl>
      <nav
        aria-label="Workspace navigation"
        className="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
      >
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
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
            // Only the destination you are in lists its pages.
            const groups = (item.active && sections[item.id]) || [];
            const childActive = groups.some((group) => group.items.some(({ active }) => active));
            const link = (
              <Link
                {...getLinkProps(item)}
                onNavigate={
                  item.id === "settings"
                    ? (event) => {
                        const leave = () => {
                          startNavigation(item.href);
                          router.push(item.href);
                        };
                        if (allowWorkspacePageLeave("personal", leave)) return;
                        event.preventDefault();
                        stopNavigation();
                      }
                    : undefined
                }
                aria-current={item.active ? "page" : undefined}
                className={cn(
                  "ui-shell-nav-link min-h-11 w-full min-w-0 gap-2.5",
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
            );
            return (
              <li key={item.id}>
                {link}
                {groups.length ? (
                  <DrawerPageGroups getLinkProps={getLinkProps} groups={groups} item={item} />
                ) : null}
              </li>
            );
          })}
        </ul>
      </nav>
      <WorkspaceUtilityLinks mobile />
    </div>
  );
}
