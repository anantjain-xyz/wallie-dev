import {
  activeFactoryOptions,
  FACTORY_QUERY_PARAM,
  factorySwitchHref,
  withFactoryQuery,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import {
  workspaceAgentsPath,
  workspaceAnalyticsPath,
  workspaceAreaPath,
  workspaceAutomationPreviewPath,
  workspaceBasePath,
  workspaceBenchmarksPath,
  workspaceBotPath,
  workspaceConnectorsPath,
  workspaceContextPath,
  workspaceFactoryDefinitionPath,
  workspaceFactoryPath,
  workspaceFailureGroupsPath,
  workspaceGovernancePath,
  workspaceImprovementsPath,
  workspaceInboxPath,
  workspaceMemoryPath,
  workspacePoliciesPath,
  workspaceRunsPath,
  workspaceScorersPath,
  workspaceSessionsPath,
  workspaceSettingsPath,
  workspaceWorkflowsPath,
} from "@/lib/routes";
import { toURLSearchParams } from "@/lib/utils";
import { SESSION_SEARCH_RESUME_PARAM } from "@/lib/workspace-list-return-path";

export type WorkspaceDestination =
  | "bots"
  | "inbox"
  | "sessions"
  | "insights"
  | "factory"
  | "workspace"
  | "settings";

/** The key chord that opens each destination, shown in the sidebar and bound by the shortcuts. */
export const DESTINATION_SHORTCUTS: Record<WorkspaceDestination, readonly string[]> = {
  bots: ["G", "W"],
  inbox: ["G", "I"],
  sessions: ["G", "S"],
  insights: ["G", "A"],
  factory: ["G", "F"],
  workspace: ["G", "O"],
  settings: ["G", ","],
};

type FactoryAccess = "managed" | "active" | "active-managed";

type LocationRule = {
  destination: WorkspaceDestination;
  path: (slug: string) => string;
  mode: "aggregate" | "single" | "global";
  access?: FactoryAccess;
  details?: true;
  defaultToAll?: true;
  tab?: string;
};

const routes = {
  // The member's own bots: private conversations, never scoped to a factory.
  // `/wallie` is the default bot; `/wallie/<botId>` another of theirs.
  bots: { destination: "bots", path: workspaceBotPath, mode: "global", details: true },
  inbox: { destination: "inbox", path: workspaceInboxPath, mode: "aggregate", defaultToAll: true },
  board: { destination: "sessions", path: workspaceBasePath, mode: "aggregate", tab: "Board" },
  sessions: {
    destination: "sessions",
    path: workspaceSessionsPath,
    mode: "aggregate",
    tab: "List",
    details: true,
  },
  analytics: {
    destination: "insights",
    path: workspaceAnalyticsPath,
    mode: "single",
    tab: "Overview",
  },
  failures: {
    destination: "insights",
    path: workspaceFailureGroupsPath,
    mode: "single",
    tab: "Failure groups",
    details: true,
  },
  improvements: {
    destination: "insights",
    path: workspaceImprovementsPath,
    mode: "single",
    tab: "Improvements",
    details: true,
  },
  benchmarks: {
    destination: "insights",
    path: workspaceBenchmarksPath,
    mode: "single",
    tab: "Benchmarks",
    details: true,
  },
  runs: {
    destination: "insights",
    path: workspaceRunsPath,
    mode: "aggregate",
    tab: "Runs",
    details: true,
  },
  factory: {
    destination: "factory",
    path: workspaceFactoryPath,
    mode: "single",
  },
  definition: {
    destination: "factory",
    path: workspaceFactoryDefinitionPath,
    mode: "single",
    access: "active",
  },
  policies: {
    destination: "factory",
    path: workspacePoliciesPath,
    mode: "single",
    access: "active",
  },
  agents: {
    destination: "factory",
    path: workspaceAgentsPath,
    mode: "single",
    details: true,
  },
  scorers: {
    destination: "factory",
    path: workspaceScorersPath,
    mode: "single",
    details: true,
  },
  automations: {
    destination: "factory",
    path: workspaceAutomationPreviewPath,
    mode: "single",
    access: "active-managed",
  },
  connectors: {
    destination: "factory",
    path: workspaceConnectorsPath,
    mode: "single",
    access: "active",
  },
  workflows: {
    destination: "factory",
    path: workspaceWorkflowsPath,
    mode: "single",
    access: "active-managed",
    details: true,
  },
  governance: {
    destination: "factory",
    path: workspaceGovernancePath,
    mode: "single",
    access: "managed",
  },
  context: {
    destination: "factory",
    path: workspaceContextPath,
    mode: "single",
    access: "managed",
  },
  memory: {
    destination: "factory",
    path: workspaceMemoryPath,
    mode: "single",
    access: "managed",
  },
  // The Workspace area: its index is General, and every other page is a "detail" of it.
  workspace: { destination: "workspace", path: workspaceAreaPath, mode: "global", details: true },
  settings: { destination: "settings", path: workspaceSettingsPath, mode: "global", details: true },
} as const satisfies Record<string, LocationRule>;

export type WorkspaceRoute = keyof typeof routes;
type WorkspaceLocation = Omit<LocationRule, "path" | "details"> & {
  route: WorkspaceRoute;
  indexPath: string;
  detail: boolean;
};

const entries = Object.entries(routes) as [WorkspaceRoute, LocationRule][];

export const WORKSPACE_SCOPE_HINT = "lastFactory";
export type WorkspaceLocationQuery = Record<string, string | readonly string[] | undefined>;

export function workspaceFactorySwitchHref(
  pathname: string,
  search: string,
  factory: string,
  resetParams: readonly string[] = [],
  hash = "",
) {
  const href = factorySwitchHref(pathname, search, factory, [
    "afterId",
    "workflowActivation",
    WORKSPACE_SCOPE_HINT,
    SESSION_SEARCH_RESUME_PARAM,
    ...resetParams,
  ]);
  const knownAnchor =
    /^\/w\/[^/]+\/definition\/?$/u.test(pathname) &&
    (hash === "#factory-setup" || hash === "#definition-field-stages");
  return knownAnchor ? href + hash : href;
}

export function workspaceLocationForRoute(
  route: WorkspaceRoute,
  workspaceSlug: string,
): WorkspaceLocation {
  const { path, ...rule }: LocationRule = routes[route];
  return { ...rule, route, indexPath: path(workspaceSlug), detail: false };
}

export function matchWorkspaceLocation(
  pathname: string,
  workspaceSlug: string,
): WorkspaceLocation | undefined {
  const normalized = pathname.replace(/\/$/u, "");
  for (const [route, { path, details, ...rule }] of entries) {
    const indexPath = path(workspaceSlug);
    if (normalized === indexPath) return { ...rule, route, indexPath, detail: false };
    if (details && normalized.startsWith(`${indexPath}/`)) {
      return { ...rule, route, indexPath, detail: true };
    }
  }
  return undefined;
}

export type WorkspaceScope =
  | { kind: "global" }
  | { kind: "all" }
  | { kind: "factory"; factory: FactorySelectionOption }
  | { kind: "pick" }
  | { kind: "unavailable" }
  | { kind: "resource-pending" };

export type WorkspaceNavigationScope = WorkspaceScope | { kind: "remembered"; value: string };

export function workspaceScopeOptions(
  location: Pick<WorkspaceLocation, "access">,
  factories: readonly FactorySelectionOption[],
) {
  const managed = location.access === "managed" || location.access === "active-managed";
  return factories.filter(
    (factory) => factory.status === "active" && (!managed || factory.canManage),
  );
}

export function resolveWorkspaceScope(
  location: WorkspaceLocation | undefined,
  factories: readonly FactorySelectionOption[],
  request: string | readonly string[] | undefined,
  resourceFactoryId?: string | null,
): WorkspaceScope {
  if (!location || location.mode === "global") return { kind: "global" };
  if (location.detail) {
    if (resourceFactoryId === undefined) return { kind: "resource-pending" };
    const managed = location.access === "managed" || location.access === "active-managed";
    const active = location.access === "active" || location.access === "active-managed";
    const factory = factories.find(
      ({ id, canManage, status }) =>
        id === resourceFactoryId?.toLowerCase() &&
        (!managed || canManage) &&
        (!active || status === "active"),
    );
    return factory ? { kind: "factory", factory } : { kind: "unavailable" };
  }
  const allowed = workspaceScopeOptions(location, factories);
  if (request === "all") return { kind: location.mode === "aggregate" ? "all" : "pick" };
  if (request !== undefined) {
    const factory =
      typeof request === "string" && allowed.find(({ id }) => id === request.toLowerCase());
    return factory ? { kind: "factory", factory } : { kind: "unavailable" };
  }

  const active = activeFactoryOptions(factories);
  const only = active.length === 1 ? allowed.find(({ id }) => id === active[0].id) : undefined;
  if (only) return { kind: "factory", factory: only };
  if (location.mode === "single") return { kind: "pick" };
  const fallback =
    !location.defaultToAll &&
    (active.find((option) => option.isDefault) ??
      (location.route === "sessions" ? active[0] : undefined));
  return fallback ? { kind: "factory", factory: fallback } : { kind: "all" };
}

/**
 * The scope a URL already names, for links drawn before the page confirms it. Only what the shell's
 * own factory list can vouch for counts: a `lastFactory` hint is the server's to resolve, and an
 * unknown id may be newer than the list. A session or run can belong to another factory than its
 * URL names, so those pages stay pending; other detail pages are opened from their factory.
 */
export function addressedWorkspaceScope(
  location: WorkspaceLocation | undefined,
  factories: readonly FactorySelectionOption[],
  search: Pick<URLSearchParams, "getAll" | "has"> | null | undefined,
): WorkspaceScope {
  const request = readFactoryRequest(search);
  if (request === undefined && search?.has(WORKSPACE_SCOPE_HINT)) return { kind: "global" };
  if (location?.detail && location.mode === "single") {
    const scope = resolveWorkspaceScope({ ...location, detail: false }, factories, request);
    return scope.kind === "factory" ? scope : { kind: "resource-pending" };
  }
  const scope = resolveWorkspaceScope(location, factories, request);
  return scope.kind === "unavailable" ? { kind: "global" } : scope;
}

export function workspaceScopeHref(
  route: WorkspaceRoute,
  workspaceSlug: string,
  scope: WorkspaceNavigationScope,
  asPreference = false,
) {
  const { access, indexPath, mode } = workspaceLocationForRoute(route, workspaceSlug);
  if (mode === "global") return indexPath;
  // A remembered scope the client already validated links straight to the
  // canonical URL. Only ids it cannot vouch for travel as a `lastFactory` hint
  // for the server to resolve, because that redirect costs a second round trip.
  const validated =
    scope.kind === "all" ||
    (scope.kind === "factory" &&
      scope.factory.status === "active" &&
      ((access !== "managed" && access !== "active-managed") || scope.factory.canManage));
  if (asPreference && !validated) {
    const value = workspaceScopePreference(scope);
    return value
      ? `${indexPath}?${new URLSearchParams({ [WORKSPACE_SCOPE_HINT]: value })}`
      : indexPath;
  }
  switch (scope.kind) {
    case "factory":
      return withFactoryQuery(
        indexPath,
        scope.factory.status === "active" ? scope.factory.id : "unavailable",
      );
    case "all":
    case "pick":
      return withFactoryQuery(indexPath, "all");
    case "unavailable":
      return withFactoryQuery(indexPath, "unavailable");
    default:
      return indexPath;
  }
}

export function readFactoryRequest(search: Pick<URLSearchParams, "getAll"> | null | undefined) {
  const values = search?.getAll(FACTORY_QUERY_PARAM) ?? [];
  return values.length < 2 ? values[0] : values;
}

export function workspaceScopeLocationKey(pathname: string, request?: string | readonly string[]) {
  return JSON.stringify([pathname.replace(/\/$/u, ""), request ?? null]);
}

export function resolveWorkspaceScopeHint(
  location: WorkspaceLocation,
  search: WorkspaceLocationQuery,
  factories: readonly FactorySelectionOption[],
) {
  const hint = search[WORKSPACE_SCOPE_HINT];
  if (location.mode === "global" || hint === undefined || search[FACTORY_QUERY_PARAM] !== undefined)
    return null;

  const allowed = workspaceScopeOptions(location, factories);
  const requested =
    typeof hint === "string" && factories.find(({ id }) => id === hint.toLowerCase());
  const factory =
    hint === "all"
      ? hint
      : requested && (requested.status === "archived" || allowed.includes(requested))
        ? requested.id
        : null;
  const next = toURLSearchParams(search);
  next.delete(WORKSPACE_SCOPE_HINT);
  if (factory) next.set(FACTORY_QUERY_PARAM, factory);
  return `${location.indexPath}${next.size ? `?${next}` : ""}`;
}

export function workspaceScopePreferenceKey(viewerId: string, workspaceId: string) {
  return `wallie:scope:v1:${viewerId}:${workspaceId}`;
}

export function restoreWorkspaceScope(
  value: string | null,
  factories: readonly FactorySelectionOption[],
): WorkspaceNavigationScope {
  if (value === "all") return { kind: "all" };
  const factory = factories.find(({ id, status }) => id === value && status === "active");
  if (factory) return { kind: "factory", factory };
  return value && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? { kind: "remembered", value }
    : { kind: "global" };
}

export function workspaceScopePreference(scope: WorkspaceNavigationScope) {
  if (scope.kind === "all") return "all";
  if (scope.kind === "remembered") return scope.value;
  return scope.kind === "factory" && scope.factory.status === "active" ? scope.factory.id : null;
}
