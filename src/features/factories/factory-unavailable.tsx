import type { ReactNode } from "react";

import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { workspaceSessionsPath } from "@/lib/routes";

export async function FactoryUnavailable({
  actions,
  description,
  manageFactoriesHref,
  title,
  workspaceSlug,
}: {
  actions?: ReactNode;
  description?: string;
  manageFactoriesHref?: string;
  title: string;
  workspaceSlug: string;
}) {
  const hasActiveFactories = (await loadWorkspaceFactoryOptions(workspaceSlug)).some(
    ({ status }) => status === "active",
  );
  const hasRecovery = hasActiveFactories || Boolean(manageFactoriesHref);
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader actions={actions} actionsRightOnDesktop title={title} />
      <section className="ui-sheet px-6 py-12 text-center">
        <h2 className="text-sm font-semibold text-foreground">
          {hasRecovery ? "Factory unavailable" : "No factory access"}
        </h2>
        {!hasRecovery || description ? (
          <p className="mt-2 text-sm text-muted">
            {hasRecovery ? description : "Ask a workspace admin for access to a factory."}
          </p>
        ) : null}
        {hasRecovery ? (
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {hasActiveFactories ? (
              <ButtonLink
                className="ui-button"
                href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
              >
                View all sessions
              </ButtonLink>
            ) : null}
            {manageFactoriesHref ? (
              <ButtonLink className="ui-button" href={manageFactoriesHref}>
                Manage factories
              </ButtonLink>
            ) : null}
          </div>
        ) : null}
      </section>
    </PageContainer>
  );
}
