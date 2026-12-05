import type { SessionsViewPreference } from "@/components/app-shell/sessions-view-preference";
import {
  matchWorkspaceLocation,
  workspaceScopeHref,
  type WorkspaceDestination,
  type WorkspaceRoute,
  type WorkspaceNavigationScope,
} from "@/components/app-shell/workspace-location";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { parseSessionBrowseReturn } from "@/lib/sessions/browse-return";

const destinations = [
  { id: "inbox", label: "Inbox", entry: "inbox" },
  { id: "sessions", label: "Sessions", entry: "sessions" },
  { id: "insights", label: "Insights", entry: "analytics" },
  { id: "factory", label: "Factory", entry: "factory" },
  { id: "settings", label: "Settings", entry: "settings" },
] as const satisfies readonly { id: WorkspaceDestination; label: string; entry: WorkspaceRoute }[];

export type NavigationLink = {
  active: boolean;
  href: string;
  label: string;
};

export type NavigationGroup = {
  id: string;
  label?: string;
  items: NavigationLink[];
};

export function getGroupedWorkspaceNavigation({
  canManageDefinition,
  factories,
  pathname,
  preferRememberedScope,
  preferredSessionsView = "list",
  returnTo,
  scope,
  workspaceSlug,
}: {
  canManageDefinition: boolean;
  factories: readonly FactorySelectionOption[];
  pathname: string;
  preferRememberedScope?: boolean;
  preferredSessionsView?: SessionsViewPreference;
  returnTo?: string | null;
  scope: WorkspaceNavigationScope;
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
  function routeTab(route: WorkspaceRoute, label: string): NavigationLink {
    return { active: location?.route === route, href: link(route, true), label };
  }

  let tabs: NavigationLink[] = [];
  let groups: NavigationGroup[] = [];
  if (destination === "insights") {
    // Five views fit a tab row above the page, so Insights has no `groups`:
    // those are the sidebar that Factory's longer, grouped list needs.
    tabs = [
      tab("analytics", "Analytics"),
      tab("failures", "Failure groups"),
      tab("improvements", "Improvements"),
      tab("benchmarks", "Benchmarks"),
      tab("runs", "Runs"),
    ];
  } else if (destination === "factory") {
    const candidateGroups: NavigationGroup[] = [
      {
        id: "overview",
        items: [routeTab("factory", "Overview")],
      },
      {
        id: "execution",
        label: "Execution",
        items: [
          ...(managed ? [routeTab("workflows", "Workflows")] : []),
          ...(managed ? [routeTab("automations", "Automations")] : []),
        ],
      },
      {
        id: "building-blocks",
        label: "Building blocks",
        items: [
          routeTab("agents", "Agents"),
          ...(managed ? [routeTab("context", "Context"), routeTab("memory", "Memory")] : []),
          routeTab("scorers", "Scorers"),
        ],
      },
      {
        id: "environment",
        label: "Environment",
        items: [
          ...(definition ? [routeTab("definition", "Runtime & Releases")] : []),
          ...(managed ? [routeTab("governance", "Access")] : []),
        ],
      },
    ];
    groups = candidateGroups.filter((group) => group.items.length > 0);
    tabs = groups.flatMap((group) => group.items);
  }

  return { activeItem: sidebar.find((item) => item.active), groups, sidebar, tabs };
}
