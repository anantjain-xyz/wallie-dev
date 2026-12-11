import "server-only";

import { notFound } from "next/navigation";
import type { ComponentType, ReactNode } from "react";

import {
  workspaceLocationForRoute,
  workspaceScopeOptions,
  WORKSPACE_SCOPE_HINT,
  type WorkspaceLocationQuery,
  type WorkspaceRoute,
} from "@/components/app-shell/workspace-location";
import {
  WorkspaceScopeForward,
  WorkspaceScopeHandoff,
} from "@/components/app-shell/workspace-scope-context";
import { WorkspaceScopeRequired } from "@/components/app-shell/workspace-scope-required";
import {
  loadWorkspaceResourceScope,
  loadWorkspaceRouteForward,
  loadWorkspaceRouteScope,
} from "@/components/app-shell/workspace-scope.server";
import { ListSheetSkeleton, RouteLoadingPage } from "@/components/ui/route-loading";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

type PageProps<Search> = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Search>;
};

export async function WorkspaceResourceScope(
  props: Parameters<typeof loadWorkspaceResourceScope>[0],
) {
  return <WorkspaceScopeHandoff snapshot={await loadWorkspaceResourceScope(props)} />;
}

export function scopeFactoryIndex<Search extends WorkspaceLocationQuery>(
  Page: (props: PageProps<Search>) => ReactNode | Promise<ReactNode>,
  {
    archivedEvidence,
    loading: Loading,
    picker,
    resetParams,
    route,
    title,
  }: {
    archivedEvidence?: (input: {
      factory: FactorySelectionOption;
      search: Search;
      workspaceSlug: string;
    }) => Promise<ReactNode | null>;
    /** The route's `loading.tsx` UI, shown while a `lastFactory` hint is forwarded. */
    loading?: ComponentType;
    picker?: "header" | "guarded" | "leaf";
    resetParams?: readonly string[];
    route: WorkspaceRoute;
    title: string;
  },
) {
  return async function ScopedFactoryIndex({ params, searchParams }: PageProps<Search>) {
    const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
    if (route === "definition" || route === "policies") {
      const { currentMember } = await loadAuthenticatedWorkspaceContext(workspaceSlug);
      if (!isWorkspaceOperator(currentMember)) notFound();
    }
    const forward = await loadWorkspaceRouteForward({ route, search, workspaceSlug });
    if (forward) {
      return (
        <WorkspaceScopeForward href={forward}>
          {Loading ? (
            <Loading />
          ) : (
            <RouteLoadingPage label={`Loading ${title.toLowerCase()}`} title={title}>
              <ListSheetSkeleton />
            </RouteLoadingPage>
          )}
        </WorkspaceScopeForward>
      );
    }
    const snapshot = await loadWorkspaceRouteScope({
      picker,
      resetParams,
      route,
      search,
      workspaceSlug,
    });
    const choices = workspaceScopeOptions(
      workspaceLocationForRoute(route, workspaceSlug),
      snapshot.factories,
    );
    if (snapshot.scope.kind !== "factory") {
      const requested = typeof search.factory === "string" ? search.factory.toLowerCase() : null;
      const archived =
        archivedEvidence && requested
          ? (await loadWorkspaceFactoryOptions(workspaceSlug)).find(
              ({ id, status, canManage }) => id === requested && status === "archived" && canManage,
            )
          : null;
      if (archivedEvidence && archived) {
        const evidenceQuery = { ...search, factory: archived.id };
        Reflect.deleteProperty(evidenceQuery, WORKSPACE_SCOPE_HINT);
        const evidence = await archivedEvidence({
          factory: archived,
          search: evidenceQuery,
          workspaceSlug,
        });
        if (evidence) {
          return (
            <>
              <WorkspaceScopeHandoff
                snapshot={{
                  ...snapshot,
                  manageFactoriesHref: undefined,
                  picker: "locked",
                  scope: { kind: "factory", factory: archived },
                }}
              />
              {evidence}
            </>
          );
        }
      }
      if (
        !choices.length &&
        route === "governance" &&
        (snapshot.scope.kind === "pick" || snapshot.factories.some(({ id }) => id === requested))
      ) {
        return (
          <>
            <WorkspaceScopeHandoff snapshot={snapshot} />
            <Page params={params} searchParams={searchParams} />
          </>
        );
      }
      return (
        <WorkspaceScopeRequired
          route={route}
          snapshot={snapshot}
          title={title}
          workspaceSlug={workspaceSlug}
        />
      );
    }
    const scopedQuery = { ...search, factory: snapshot.scope.factory.id };
    Reflect.deleteProperty(scopedQuery, WORKSPACE_SCOPE_HINT);
    return (
      <>
        <WorkspaceScopeHandoff snapshot={snapshot} />
        <Page params={params} searchParams={Promise.resolve(scopedQuery)} />
      </>
    );
  };
}
