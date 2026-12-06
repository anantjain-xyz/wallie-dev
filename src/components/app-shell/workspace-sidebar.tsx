"use client";

import Link from "next/link";
import { useId, useState, type ComponentProps, type ReactNode, type Ref } from "react";

import type {
  DrawerSections,
  NavigationGroup,
} from "@/components/app-shell/grouped-workspace-navigation";
import { WorkspaceNavigation } from "@/components/app-shell/navigation-motion";
import type { WorkspaceDestination } from "@/components/app-shell/workspace-location";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";

export type ShellNavItem = {
  active: boolean;
  href: string;
  id: WorkspaceDestination;
  label: string;
};

const navIconPaths = {
  sessions: "M5 4h8M5 8h8m-8 4h8M2.5 4h.1m-.1 4h.1m-.1 4h.1",
  inbox: "M2.5 8.5 4.5 3.5h7l2 5v4h-11zM2.5 8.5h3l1 1.5h3l1-1.5h3",
  insights: "M3 3.5v9h10.5M5.5 10l2.3-3 2 1.5 3.2-4",
  factory: "M2.5 13V6.5L6 8V5l3.5 2 1-4h2l1 10zM5 10h.1m2.9 0h.1m2.9 0h.1",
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

export function NavigationMenuIcon() {
  return (
    <NavigationIcon>
      <path d="M2.5 4h11m-11 4h11m-11 4h11" />
    </NavigationIcon>
  );
}

type WorkspaceNavLinksProps = {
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
  return (
    <ul className="flex flex-1 flex-col gap-1">
      {items.map((item) => (
        <li
          className={cn(item.id === "settings" && "mt-auto border-t border-border pt-2")}
          key={item.id}
        >
          <Link
            {...getLinkProps(item)}
            aria-current={item.active ? "page" : undefined}
            className={cn(
              "ui-shell-nav-link w-full min-w-0 gap-2.5",
              item.active && "ui-shell-nav-link-active font-semibold",
              mobile && "min-h-11",
            )}
          >
            <NavigationIcon>
              <path d={navIconPaths[item.id]} />
            </NavigationIcon>
            {item.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function WorkspaceUtilityLinks({ mobile = false }: { mobile?: boolean }) {
  return (
    <div className="mt-1 border-t border-border pt-2">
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
        <span aria-hidden="true">↗</span>
      </Link>
    </div>
  );
}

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
  page: { active: boolean; href: string };
}) {
  return (
    <Link
      {...getLinkProps({ ...item, active: page.active, href: page.href })}
      aria-current={page.active ? "page" : undefined}
      className={cn(
        "ui-shell-nav-link min-h-11 w-full min-w-0",
        indent === "page" ? "ps-9" : "ps-12",
        page.active && "ui-shell-nav-link-active font-semibold",
      )}
    >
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
  const activeId = items.find(({ active }) => active)?.id;
  const [openId, setOpenId] = useState<WorkspaceDestination | null>(() =>
    activeId && sections[activeId]?.length ? activeId : null,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <dl className="flex min-w-0 shrink-0 items-center gap-2.5 border-y border-border p-2">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-[6px] border border-border bg-control-muted text-[13px] font-semibold text-foreground"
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
                aria-current={item.active ? "page" : undefined}
                className={cn(
                  "ui-shell-nav-link min-h-11 w-full min-w-0 gap-2.5",
                  item.active &&
                    (childActive
                      ? "font-semibold text-foreground"
                      : "ui-shell-nav-link-active font-semibold"),
                )}
              >
                <NavigationIcon>
                  <path d={navIconPaths[item.id]} />
                </NavigationIcon>
                {item.label}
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
