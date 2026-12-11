import "server-only";

import { redirect } from "next/navigation";

import {
  matchWorkspaceLocation,
  resolveWorkspaceScope,
  resolveWorkspaceScopeHint,
  workspaceLocationForRoute,
  workspaceScopeLocationKey,
  WORKSPACE_SCOPE_HINT,
  type WorkspaceLocationQuery,
  type WorkspaceRoute,
} from "@/components/app-shell/workspace-location";
import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { activeFactoryOptions, FACTORY_QUERY_PARAM } from "@/features/factories/factory-selection";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { workspaceFactoriesPath } from "@/lib/routes";

/**
 * The canonical URL for a `lastFactory` hint the shell could not validate, or
 * null when the request carries no hint to resolve.
 */
export async function loadWorkspaceRouteForward({
  route,
  search,
  workspaceSlug,
}: {
  route: WorkspaceRoute;
  search: WorkspaceLocationQuery;
  workspaceSlug: string;
}) {
  const location = workspaceLocationForRoute(route, workspaceSlug);
  if (search[WORKSPACE_SCOPE_HINT] === undefined) return null;
  return resolveWorkspaceScopeHint(
    location,
    search,
    await loadWorkspaceFactoryOptions(workspaceSlug),
  );
}

export async function loadWorkspaceRouteScope({
  picker = "header",
  resetParams,
  route,
  search,
  workspaceSlug,
}: {
  picker?: "header" | "guarded" | "leaf";
  resetParams?: readonly string[];
  route: WorkspaceRoute;
  search: WorkspaceLocationQuery;
  workspaceSlug: string;
}): Promise<WorkspaceScopeSnapshot> {
  const location = workspaceLocationForRoute(route, workspaceSlug);
  const [{ currentMember, user, workspace }, factories] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const forward = resolveWorkspaceScopeHint(location, search, factories);
  if (forward) redirect(forward);

  const value = search[FACTORY_QUERY_PARAM];
  const scope = resolveWorkspaceScope(location, factories, value);
  const managesArchivedRequest =
    typeof value === "string" &&
    factories.some(
      ({ canManage, id, status }) =>
        canManage && status === "archived" && id === value.toLowerCase(),
    );
  return {
    factories: activeFactoryOptions(factories),
    locationKey: workspaceScopeLocationKey(location.indexPath, value),
    ...((isWorkspaceOperator(currentMember) &&
      (picker !== "leaf" || scope.kind === "unavailable")) ||
    managesArchivedRequest
      ? { manageFactoriesHref: workspaceFactoriesPath(workspace.slug) }
      : {}),
    picker: scope.kind === "pick" || scope.kind === "unavailable" ? "header" : picker,
    resetParams,
    scope,
    viewerId: user.id,
    workspaceId: workspace.id,
  };
}

export async function loadWorkspaceResourceScope({
  factoryId,
  pathname,
  workspaceSlug,
}: {
  factoryId: string | null;
  pathname: string;
  workspaceSlug: string;
}): Promise<WorkspaceScopeSnapshot> {
  const location = matchWorkspaceLocation(pathname, workspaceSlug);
  const [{ user, workspace }, factories] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
  ]);
  return {
    factories: activeFactoryOptions(factories),
    locationKey: workspaceScopeLocationKey(pathname),
    picker: "locked",
    scope: resolveWorkspaceScope(location, factories, undefined, factoryId),
    viewerId: user.id,
    workspaceId: workspace.id,
  };
}
