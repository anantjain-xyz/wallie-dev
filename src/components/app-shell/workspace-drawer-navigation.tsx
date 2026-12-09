"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import type {
  DrawerSections,
  NavigationGroup,
  NavigationLink,
} from "@/components/app-shell/grouped-workspace-navigation";
import type { WorkspaceDestination } from "@/components/app-shell/workspace-location";
import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import {
  NavigationIcon,
  navIconPaths,
  type ShellNavItem,
  type WorkspaceNavLinksProps,
  WorkspaceUtilityLinks,
} from "@/components/app-shell/workspace-sidebar";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { DEFAULT_SETTINGS_CATEGORY } from "@/features/settings/settings-categories";
import { allowSettingsCategoryLeave } from "@/features/settings/settings-leave-guard";
import { InboxNavBadge } from "@/features/factory-inbox/inbox-nav-badge";
import { cn } from "@/lib/utils";

// Loaded on demand by the shell header: only the open drawer needs it.

function DisclosureChevron({ open }: { open: boolean }) {
  return (
    <ChevronDownIcon
      className={cn(
        "motion-safe:transition-transform motion-safe:duration-150",
        open && "rotate-180",
      )}
    />
  );
}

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
  const { settingsCategory } = page;
  const router = useRouter();
  return (
    <Link
      {...getLinkProps({ ...item, active: page.active, href: page.href })}
      onNavigate={
        settingsCategory
          ? (event) => {
              if (!allowSettingsCategoryLeave(settingsCategory, () => router.push(page.href)))
                event.preventDefault();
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

/** A destination's pages; labelled groups (Factory's) are a second, one-open-at-a-time level. */
function DrawerPageGroups({
  getLinkProps,
  groups,
  item,
}: Pick<WorkspaceNavLinksProps, "getLinkProps"> & {
  groups: NavigationGroup[];
  item: ShellNavItem;
}) {
  const baseId = useId();
  const [openGroup, setOpenGroup] = useState<string | null>(
    () =>
      groups.find((group) => group.label && group.items.some(({ active }) => active))?.id ?? null,
  );
  return (
    <ul className="flex flex-col gap-0.5 pt-0.5">
      {groups.map((group) => {
        if (!group.label) {
          return group.items.map((page) => (
            <li key={page.label}>
              <DrawerPageLink
                getLinkProps={getLinkProps}
                indent="page"
                item={item}
                label={page.label}
                page={page}
              />
            </li>
          ));
        }
        const open = openGroup === group.id;
        const panelId = `${baseId}-${group.id}`;
        const current = group.items.find(({ active }) => active);
        return (
          <li key={group.id}>
            <button
              aria-controls={panelId}
              aria-expanded={open}
              className="ui-shell-nav-link min-h-11 w-full min-w-0 gap-2 ps-9 pe-0 text-start text-foreground"
              onClick={() => setOpenGroup(open ? null : group.id)}
              type="button"
            >
              <span className="flex min-w-0 flex-1 flex-col py-1">
                <span className="truncate">{group.label}</span>
                {open ? null : (
                  <span className="truncate text-xs leading-4 font-normal text-muted">
                    {current
                      ? `Current: ${current.label}`
                      : group.items.map(({ label }) => label).join(", ")}
                  </span>
                )}
              </span>
              <span className="ms-auto flex size-11 shrink-0 items-center justify-center text-muted">
                <DisclosureChevron open={open} />
              </span>
            </button>
            <ul className="flex flex-col gap-0.5 pt-0.5" hidden={!open} id={panelId}>
              {group.items.map((page) => (
                <li key={page.label}>
                  <DrawerPageLink
                    getLinkProps={getLinkProps}
                    indent="group-page"
                    item={item}
                    label={page.label}
                    page={page}
                  />
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The compact (drawer) navigation: destinations with pages expand in place, the
 * one you are in open on arrival, so every page is two taps from the menu.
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
  const baseId = useId();
  const router = useRouter();
  const activeId = items.find(({ active }) => active)?.id;
  const [openId, setOpenId] = useState<WorkspaceDestination | null>(() =>
    activeId && sections[activeId]?.length ? activeId : null,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <dl className="flex min-w-0 shrink-0 items-center gap-2.5 border-y border-border p-2">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-content border border-border bg-control-muted text-[13px] font-semibold text-foreground"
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
            const groups = sections[item.id] ?? [];
            const childActive = groups.some((group) => group.items.some(({ active }) => active));
            const link = (
              <Link
                {...getLinkProps(item)}
                onNavigate={
                  item.id === "settings"
                    ? (event) => {
                        if (
                          !allowSettingsCategoryLeave(DEFAULT_SETTINGS_CATEGORY, () =>
                            router.push(item.href),
                          )
                        )
                          event.preventDefault();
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
                <NavigationIcon>
                  <path d={navIconPaths[item.id]} />
                </NavigationIcon>
                {item.label}
                {item.id === "inbox" ? <InboxNavBadge /> : null}
              </Link>
            );
            if (!groups.length) return <li key={item.id}>{link}</li>;
            const open = openId === item.id;
            const panelId = `${baseId}-${item.id}`;
            return (
              <li key={item.id}>
                <div className="flex min-w-0 items-center gap-0.5">
                  <div className="min-w-0 flex-1">{link}</div>
                  <button
                    aria-controls={panelId}
                    aria-expanded={open}
                    aria-label={`${item.label} pages`}
                    className="ui-shell-nav-link size-11 justify-center px-0"
                    onClick={() => setOpenId(open ? null : item.id)}
                    type="button"
                  >
                    <DisclosureChevron open={open} />
                  </button>
                </div>
                <div hidden={!open} id={panelId}>
                  <DrawerPageGroups getLinkProps={getLinkProps} groups={groups} item={item} />
                </div>
              </li>
            );
          })}
        </ul>
      </nav>
      <WorkspaceUtilityLinks mobile />
    </div>
  );
}
