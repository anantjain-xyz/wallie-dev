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
import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { FactorySelector } from "@/features/factories/factory-selector";
import { workspaceAutomationPreviewPath, workspaceSessionsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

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
  const recoverInPlace = !automations && canChoose;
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
      <WorkspaceScopeHandoff
        snapshot={recoverInPlace ? { ...snapshot, picker: "recovery" } : snapshot}
      />
      <PageHeader className="mb-6" title={title} />
      <section className="max-w-lg space-y-2 border-t border-border pt-4">
        <h2 className={cn("type-section-title", recoverInPlace && !unavailable && "sr-only")}>
          {heading}
        </h2>
        {detail ? <p className="type-secondary text-muted">{detail}</p> : null}
        {recoverInPlace || (unavailable && canChoose) || manageHref ? (
          <div className="flex flex-wrap items-center gap-2 pt-2">
            {recoverInPlace ? (
              <FactorySelector
                factories={choices}
                presentation="recovery"
                resetParams={snapshot.resetParams}
                selectedValue="pick"
              />
            ) : null}
            {unavailable && canChoose && automations ? (
              <BackLink
                className="ui-button min-h-11"
                href={workspaceAutomationPreviewPath(workspaceSlug)}
              >
                Back to automations
              </BackLink>
            ) : unavailable && canChoose && location.destination !== "insights" ? (
              <Link
                className="ui-link-action"
                href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
              >
                View all sessions
              </Link>
            ) : null}
            {manageHref ? (
              <ButtonLink
                className={recoverInPlace ? "ui-link-action" : "ui-button min-h-11"}
                href={manageHref}
              >
                Manage factories
              </ButtonLink>
            ) : null}
          </div>
        ) : null}
      </section>
    </PageContainer>
  );
}
