import { WORKSPACE_SCOPE_HINT } from "@/components/app-shell/workspace-location";
import {
  WorkspaceScopeForward,
  WorkspaceScopeHandoff,
} from "@/components/app-shell/workspace-scope-context";
import {
  loadWorkspaceRouteForward,
  loadWorkspaceRouteScope,
} from "@/components/app-shell/workspace-scope.server";
import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { BrowseScopeRevalidation } from "@/features/factories/browse-scope-revalidation";
import { FACTORY_QUERY_PARAM } from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";
import { RunsList } from "@/features/wallie/runs-list";
import { loadRunsListData } from "@/features/wallie/runs-list-data";
import type { RunsListSearchParams } from "@/features/wallie/runs-list-state";

import RunsLoading from "./loading";

const factoryResetParams = ["agentId", "agentPromptRevisionId"];

export default async function RunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<RunsListSearchParams>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const forward = await loadWorkspaceRouteForward({ route: "runs", search: query, workspaceSlug });
  if (forward) {
    return (
      <WorkspaceScopeForward href={forward}>
        <RunsLoading />
      </WorkspaceScopeForward>
    );
  }
  const snapshot = await loadWorkspaceRouteScope({
    route: "runs",
    workspaceSlug,
    search: query,
    resetParams: factoryResetParams,
  });
  const search = { ...query };
  delete search[FACTORY_QUERY_PARAM];
  delete search[WORKSPACE_SCOPE_HINT];
  const { factories, scope: selection } = snapshot;
  const handoff = <WorkspaceScopeHandoff snapshot={snapshot} />;
  if (selection.kind === "unavailable" || factories.length === 0)
    return (
      <>
        {handoff}
        <BrowseScopeRevalidation />
        <PageContainer className="pt-5 sm:pt-10">
          <PageHeader
            actionsRightOnDesktop
            title="Runs"
            actions={
              factories.length ? (
                <FactorySelector
                  allowAll
                  factories={factories}
                  resetParams={factoryResetParams}
                  selectedValue="unavailable"
                />
              ) : undefined
            }
          />
          <section className="ui-sheet space-y-2 px-6 py-12 text-center">
            <h2 className="type-section-title">
              {factories.length ? "Factory unavailable" : "No active factories available to you"}
            </h2>
            {factories.length ? (
              <p className="type-secondary text-muted">Choose another factory.</p>
            ) : snapshot.manageFactoriesHref ? (
              <ButtonLink className="ui-button mt-2" href={snapshot.manageFactoriesHref}>
                Manage factories
              </ButtonLink>
            ) : (
              <p className="type-secondary text-muted">
                Ask a workspace admin to check setup or access.
              </p>
            )}
          </section>
        </PageContainer>
      </>
    );

  const factory = selection.kind === "factory" ? selection.factory : undefined;
  const data = await loadRunsListData(
    workspaceSlug,
    search,
    factory ? [factory] : factories,
    factory?.id,
  );
  return (
    <>
      {handoff}
      <BrowseScopeRevalidation />
      <RunsList
        data={data}
        factoryQuery={selection.kind === "factory" ? selection.factory.id : "all"}
        factoryName={selection.kind === "factory" ? selection.factory.name : undefined}
        factorySelector={
          <FactorySelector
            allowAll
            factories={factories}
            resetParams={factoryResetParams}
            selectedValue={selection.kind === "factory" ? selection.factory.id : "all"}
          />
        }
        initialNow={new Date().toISOString()}
      />
    </>
  );
}
