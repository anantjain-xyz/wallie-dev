import { cookies } from "next/headers";

import {
  WorkspaceScopeForward,
  WorkspaceScopeHandoff,
} from "@/components/app-shell/workspace-scope-context";
import {
  loadWorkspaceRouteForward,
  loadWorkspaceRouteScope,
} from "@/components/app-shell/workspace-scope.server";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { BrowseScopeRevalidation } from "@/features/factories/browse-scope-revalidation";
import { FACTORY_QUERY_PARAM } from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";
import { SessionsViewTitle } from "@/features/sessions/components/sessions-view-navigation";
import { loadSessionListPageData } from "@/features/sessions/list/data";
import { SessionsPage } from "@/features/sessions/list/sessions-page";
import { workspaceSessionsPath } from "@/lib/routes";
import {
  readSessionSearchContinuation,
  sessionSearchCookieName,
} from "@/lib/session-search-continuation";
import { SESSION_SEARCH_RESUME_PARAM } from "@/lib/workspace-list-return-path";

import SessionsLoading from "./loading";

type SessionsPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SessionsRoutePage({ params, searchParams }: SessionsPageProps) {
  const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
  const forward = await loadWorkspaceRouteForward({ route: "sessions", search, workspaceSlug });
  if (forward) {
    return (
      <WorkspaceScopeForward href={forward}>
        <SessionsLoading />
      </WorkspaceScopeForward>
    );
  }
  const snapshot = await loadWorkspaceRouteScope({ route: "sessions", workspaceSlug, search });
  const requested = search[FACTORY_QUERY_PARAM];
  const { factories, scope: selection } = snapshot;
  const handoff = <WorkspaceScopeHandoff snapshot={snapshot} />;
  const factorySelector =
    factories.length > 0 ? (
      <FactorySelector
        allowAll
        factories={factories}
        selectedValue={selection.kind === "factory" ? selection.factory.id : selection.kind}
      />
    ) : null;
  if (selection.kind === "unavailable")
    return (
      <PageContainer className="pt-5 sm:pt-10">
        {handoff}
        <PageHeader
          actions={factorySelector}
          actionsRightOnDesktop
          title={
            <SessionsViewTitle factory="unavailable" view="list" workspaceSlug={workspaceSlug} />
          }
          titleAsChild
        />
        <EmptyState
          action={
            factories.length > 0 || snapshot.manageFactoriesHref ? (
              <div className="flex flex-wrap justify-center gap-2">
                {factories.length > 0 ? (
                  <ButtonLink
                    className="ui-button"
                    href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
                  >
                    View sessions across active factories
                  </ButtonLink>
                ) : null}
                {snapshot.manageFactoriesHref ? (
                  <ButtonLink className="ui-button" href={snapshot.manageFactoriesHref}>
                    Manage factories
                  </ButtonLink>
                ) : null}
              </div>
            ) : undefined
          }
          className="[&_a]:min-h-11 sm:[&_a]:min-h-9"
          description={
            factories.length > 0
              ? "Choose another factory or view sessions across factories."
              : "Ask a workspace admin for access."
          }
          headingAs="h2"
          illustration="sessions-idle"
          title={factories.length > 0 ? "Factory unavailable" : "No active factories available"}
        />
      </PageContainer>
    );

  const factory = selection.kind === "factory" ? selection.factory : undefined;
  const factoryQuery =
    selection.kind === "all"
      ? "all"
      : requested !== undefined || !factory?.isDefault
        ? factory?.id
        : undefined;
  let browseSearch = search;
  if (search.q === undefined && typeof search[SESSION_SEARCH_RESUME_PARAM] === "string") {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) {
      for (const entry of typeof value === "string" ? [value] : (value ?? [])) {
        query.append(key, entry);
      }
    }
    const savedSearch = readSessionSearchContinuation(
      `${workspaceSessionsPath(workspaceSlug)}?${query}`,
      (await cookies()).get(sessionSearchCookieName)?.value,
    );
    if (savedSearch !== null) browseSearch = { ...search, q: savedSearch };
  }
  const data = await loadSessionListPageData(
    workspaceSlug,
    { ...browseSearch, factory: factoryQuery },
    factory ? [factory] : factories,
  );
  const initialNow = new Date().toISOString();

  return (
    <>
      {handoff}
      <BrowseScopeRevalidation />
      <SessionsPage
        emptyFactoryScope={
          factories.length === 0 ? { manageHref: snapshot.manageFactoriesHref } : undefined
        }
        factoryQuery={factoryQuery}
        factoryId={factory?.id}
        factoryName={factory?.name}
        factorySelector={factorySelector}
        initialData={data}
        initialNow={initialNow}
        readOnly={selection.kind === "all"}
        showCreationOnboarding={!!factory?.isDefault && factory.status === "active"}
      />
    </>
  );
}
