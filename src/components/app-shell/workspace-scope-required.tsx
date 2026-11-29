import Link from "next/link";

import {
  WorkspaceScopeHandoff,
  type WorkspaceScopeSnapshot,
} from "@/components/app-shell/workspace-scope-context";
import {
  workspaceScopeOptions,
  workspaceLocationForRoute,
  type WorkspaceRoute,
} from "@/components/app-shell/workspace-location";
import { BackLink } from "@/components/ui/back-link";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { FactorySelector } from "@/features/factories/factory-selector";
import { workspaceAutomationPreviewPath, workspaceSessionsPath } from "@/lib/routes";

export function WorkspaceScopeRequired({
  route,
  snapshot,
  title,
  workspaceSlug,
}: {
  route: WorkspaceRoute;
  snapshot: WorkspaceScopeSnapshot;
  title: string;
  workspaceSlug: string;
}) {
  const location = workspaceLocationForRoute(route, workspaceSlug);
  const choices = workspaceScopeOptions(location, snapshot.factories);
  const unavailable = snapshot.scope.kind === "unavailable";
  const automations = route === "automations";
  const canChoose = choices.length > 0;
  const manageHref = unavailable || !canChoose ? snapshot.manageFactoriesHref : undefined;
  const needsManager =
    !canChoose &&
    !manageHref &&
    (location.access === "managed" || location.access === "active-managed") &&
    snapshot.factories.some(({ status }) => status === "active");
  const heading = needsManager
    ? "Factory manager access needed"
    : unavailable && (canChoose || manageHref)
      ? "Factory unavailable"
      : canChoose
        ? "Choose a factory"
        : "No factories are available for this view";
  const detail = needsManager
    ? "Ask a workspace admin for access to manage a factory."
    : !canChoose && !manageHref
      ? "Ask a workspace admin to check setup or access."
      : unavailable && canChoose && !automations
        ? "Choose another factory."
        : null;
  return (
    <PageContainer>
      <WorkspaceScopeHandoff snapshot={snapshot} />
      <PageHeader
        title={title}
        actionsRightOnDesktop
        actions={
          !automations && canChoose ? (
            <FactorySelector
              factories={choices}
              resetParams={snapshot.resetParams}
              selectedValue={unavailable ? "unavailable" : "pick"}
            />
          ) : undefined
        }
      />
      <section className="ui-sheet space-y-2 px-6 py-10 text-center">
        <h2 className="type-section-title">{heading}</h2>
        {detail ? <p className="type-secondary text-muted">{detail}</p> : null}
        {unavailable && canChoose && automations ? (
          <BackLink className="ui-button mt-2" href={workspaceAutomationPreviewPath(workspaceSlug)}>
            Back to automations
          </BackLink>
        ) : unavailable && canChoose && location.destination !== "insights" ? (
          <Link
            className="ui-button mt-2"
            href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
          >
            View all sessions
          </Link>
        ) : null}
        {manageHref ? (
          <Link className="ui-button mt-2 ml-2" href={manageHref}>
            Manage factories
          </Link>
        ) : null}
      </section>
    </PageContainer>
  );
}
