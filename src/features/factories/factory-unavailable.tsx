import type { ReactNode } from "react";
import Link from "next/link";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { workspaceSessionsPath } from "@/lib/routes";

export function FactoryUnavailable({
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
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader actions={actions} actionsRightOnDesktop title={title} />
      <section className="ui-sheet px-6 py-12 text-center">
        <h2 className="text-sm font-semibold text-foreground">Factory unavailable</h2>
        <p className="mt-2 text-sm text-muted">
          {description ?? "Return to sessions to choose a factory you can access."}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Link
            className="ui-button"
            href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
          >
            View accessible sessions
          </Link>
          {manageFactoriesHref ? (
            <Link className="ui-button" href={manageFactoriesHref}>
              Manage factories
            </Link>
          ) : null}
        </div>
      </section>
    </PageContainer>
  );
}
