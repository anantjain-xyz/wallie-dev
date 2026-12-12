import type { SessionsViewPreference } from "@/components/app-shell/sessions-view-preference";
import {
  matchWorkspaceLocation,
  workspaceScopeHref,
  type WorkspaceDestination,
  type WorkspaceRoute,
  type WorkspaceNavigationScope,
} from "@/components/app-shell/workspace-location";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import {
  parseSettingsCategory,
  SETTINGS_CATEGORY_LINKS,
  type SettingsCategory,
} from "@/features/settings/settings-categories";
import {
  WORKSPACE_AREA_MANAGERS_ONLY_PAGE,
  WORKSPACE_AREA_PAGE_LABELS,
} from "@/features/settings/workspace-area-pages";
import { settingsCategoryPath, WORKSPACE_AREA_PAGES, workspaceAreaPath } from "@/lib/routes";
import { parseSessionBrowseReturn } from "@/lib/sessions/browse-return";

const destinations = [
  { id: "inbox", label: "Inbox", entry: "inbox" },
  { id: "sessions", label: "Sessions", entry: "sessions" },
  { id: "insights", label: "Analytics", entry: "analytics" },
  { id: "factory", label: "Factory", entry: "factory" },
  { id: "workspace", label: "Workspace", entry: "workspace" },
  { id: "settings", label: "Settings", entry: "settings" },
] as const satisfies readonly { id: WorkspaceDestination; label: string; entry: WorkspaceRoute }[];

/**
 * Destinations whose pages the desktop rail lists under a collapsible group.
 * Adding a destination here (with its pages in `drawer`) gives it a group.
 */
const RAIL_GROUPS = ["factory", "workspace"] as const satisfies readonly WorkspaceDestination[];

/** Who sees a page: everyone, managers of an active factory, or definition operators. */
type PageAccess = "all" | "managed" | "definition";

type NavigationPage<Group extends string> = {
  access?: PageAccess;
  group: Group;
  label: string;
  route: WorkspaceRoute;
};

const FACTORY_PAGE_GROUPS = [
  { id: "overview" },
  { id: "execution", label: "Execution" },
  { id: "building-blocks", label: "Building blocks" },
  { id: "environment", label: "Environment" },
] as const satisfies readonly { id: string; label?: string }[];

/** Factory pages in rail order; a new page is one row. */
const FACTORY_PAGES: readonly NavigationPage<(typeof FACTORY_PAGE_GROUPS)[number]["id"]>[] = [
  { group: "overview", route: "factory", label: "Overview" },
  { group: "execution", route: "workflows", label: "Workflows", access: "managed" },
  { group: "execution", route: "automations", label: "Automations", access: "managed" },
  { group: "building-blocks", route: "agents", label: "Agents" },
  { group: "building-blocks", route: "context", label: "Context", access: "managed" },
  { group: "building-blocks", route: "memory", label: "Memory", access: "managed" },
  { group: "building-blocks", route: "scorers", label: "Scorers" },
  { group: "environment", route: "definition", label: "Runtime & Releases", access: "definition" },
  { group: "environment", route: "policies", label: "Policies", access: "definition" },
  { group: "environment", route: "governance", label: "Access", access: "managed" },
];

/** Groups pages under their headings, dropping pages the viewer cannot see and empty groups. */
function navigationGroups<Group extends string>(
  groups: readonly { id: Group; label?: string }[],
  pages: readonly NavigationPage<Group>[],
  allowed: (access: PageAccess) => boolean,
  toLink: (page: NavigationPage<Group>) => NavigationLink,
): NavigationGroup[] {
  return groups
    .map(({ id, label }) => ({
      id,
      ...(label ? { label } : {}),
      items: pages.filter((page) => page.group === id && allowed(page.access ?? "all")).map(toLink),
    }))
    .filter((group) => group.items.length > 0);
}

export type NavigationLink = {
  active: boolean;
  href: string;
  label: string;
  /**
   * Set on the drawer's Settings and Workspace pages, so they can consult the Settings leave
   * guard (which the Workspace pages also register).
   */
  settingsCategory?: SettingsCategory;
};

export type NavigationGroup = {
  id: string;
  label?: string;
  items: NavigationLink[];
};

/** Pages under each destination that has them, for the compact navigation drawer. */
export type DrawerSections = Partial<Record<WorkspaceDestination, NavigationGroup[]>>;

/** The destinations the desktop rail shows as collapsible groups, with their pages. */
export type RailSections = DrawerSections;

export function getGroupedWorkspaceNavigation({
  canManageDefinition,
  factories,
  pathname,
  preferRememberedScope,
  preferredSessionsView = "list",
  returnTo,
  scope,
  settingsCategory,
  workspaceSlug,
}: {
  canManageDefinition: boolean;
  factories: readonly FactorySelectionOption[];
  pathname: string;
  preferRememberedScope?: boolean;
  preferredSessionsView?: SessionsViewPreference;
  returnTo?: string | null;
  scope: WorkspaceNavigationScope;
  /** The `category` search param, so the drawer can mark the current Settings page. */
  settingsCategory?: string | null;
  workspaceSlug: string;
}) {
  const location = matchWorkspaceLocation(pathname, workspaceSlug);
  const browseReturn =
    location?.route === "sessions" && location.detail
      ? parseSessionBrowseReturn(workspaceSlug, returnTo)
      : null;
  const fromInbox = browseReturn?.label === "Inbox";
  const destination = fromInbox ? "inbox" : location?.destination;
  const managed = factories.some((factory) => factory.canManage && factory.status === "active");
  const definition = canManageDefinition && factories.some(({ status }) => status === "active");
  const unresolvedScope = scope.kind === "global" || scope.kind === "resource-pending";
  const sessionsEntry: WorkspaceRoute = preferredSessionsView === "board" ? "board" : "sessions";
  const link = (route: WorkspaceRoute, fromFactory = false) =>
    workspaceScopeHref(
      route,
      workspaceSlug,
      fromFactory && unresolvedScope ? { kind: "pick" } : scope,
      preferRememberedScope,
    );

  const sidebar = destinations.map(({ id, label, entry }) => {
    const active = id === destination;
    const plannedEntry = id === "sessions" ? sessionsEntry : entry;
    const route =
      active && location && !fromInbox
        ? id === "sessions" && location.detail
          ? sessionsEntry
          : location.route
        : plannedEntry;
    return {
      id,
      label,
      active,
      href: active && fromInbox ? browseReturn.href : link(route, active && id === "factory"),
    };
  });

  function tab(route: WorkspaceRoute, label: string): NavigationLink {
    return { active: location?.tab === label, href: link(route), label };
  }
  // Factory pages address the page's factory the same way the Factory entry
  // does: from inside Factory an unresolved scope asks for a pick.
  const inFactory = destination === "factory";
  function routeTab(route: WorkspaceRoute, label: string): NavigationLink {
    return { active: location?.route === route, href: link(route, inFactory), label };
  }

  const insightsTabs = [
    tab("analytics", "Overview"),
    tab("failures", "Failure groups"),
    tab("improvements", "Improvements"),
    tab("benchmarks", "Benchmarks"),
    tab("runs", "Runs"),
  ];
  const factoryGroups = navigationGroups(
    FACTORY_PAGE_GROUPS,
    FACTORY_PAGES,
    (access) => access === "all" || (access === "managed" ? managed : definition),
    ({ route, label }) => routeTab(route, label),
  );
  // Workspace pages are global (no factory scope); only owners and admins see OAuth clients.
  // A `settingsCategory` makes the drawer consult the Settings leave guard, which these pages
  // also register; any category but `personal` asks it the same question.
  const currentPath = pathname.replace(/\/$/u, "");
  const workspaceGroups: NavigationGroup[] = [
    {
      id: "workspace",
      items: WORKSPACE_AREA_PAGES.flatMap((page) => {
        const href = workspaceAreaPath(workspaceSlug, page);
        return page === WORKSPACE_AREA_MANAGERS_ONLY_PAGE && !canManageDefinition
          ? []
          : [
              {
                active: currentPath === href,
                href,
                label: WORKSPACE_AREA_PAGE_LABELS[page],
                settingsCategory: "workspace",
              },
            ];
      }),
    },
  ];
  const currentSettingsCategory =
    location?.route === "settings" && !location.detail
      ? parseSettingsCategory(settingsCategory ?? undefined)
      : null;
  const drawer: DrawerSections = {
    insights: [{ id: "insights", items: insightsTabs }],
    factory: factoryGroups,
    workspace: workspaceGroups,
    settings: [
      {
        id: "settings",
        items: SETTINGS_CATEGORY_LINKS.map(({ id, label }) => ({
          active: id === currentSettingsCategory,
          href: settingsCategoryPath(workspaceSlug, id),
          label,
          settingsCategory: id,
        })),
      },
    ],
  };

  let tabs: NavigationLink[] = [];
  let groups: NavigationGroup[] = [];
  if (destination === "insights") {
    // Five views fit a tab row above the page, so Analytics has no `groups`:
    // those are the sidebar that Factory's longer, grouped list needs.
    tabs = insightsTabs;
  } else if (destination === "factory" || destination === "workspace") {
    groups = destination === "factory" ? factoryGroups : workspaceGroups;
    tabs = groups.flatMap((group) => group.items);
  }

  const rail: RailSections = Object.fromEntries(
    RAIL_GROUPS.flatMap((id) => (drawer[id]?.length ? [[id, drawer[id]]] : [])),
  );

  return {
    activeItem: sidebar.find((item) => item.active),
    drawer,
    groups,
    rail,
    sidebar,
    tabs,
  };
}
