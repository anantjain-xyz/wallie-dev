"use client";

import type { ReactNode } from "react";

import { useSessionsViewPreference } from "@/components/app-shell/sessions-view-preference";
import { BackLink } from "@/components/ui/back-link";
import { workspaceBasePath, workspaceSessionsPath } from "@/lib/routes";
import type { parseSessionBrowseReturn } from "@/lib/sessions/browse-return";

export function SessionDetailHeader({
  actions,
  browseReturn,
  factoryName,
  sessionNumber,
  title,
  workspaceSlug,
}: {
  actions: ReactNode;
  browseReturn?: ReturnType<typeof parseSessionBrowseReturn>;
  factoryName?: string;
  sessionNumber: number;
  title: ReactNode;
  workspaceSlug: string;
}) {
  const preferredView = useSessionsViewPreference();
  const fallbackHref =
    preferredView === "board"
      ? workspaceBasePath(workspaceSlug)
      : workspaceSessionsPath(workspaceSlug);

  return (
    <header className="mb-3 min-w-0 space-y-1.5 sm:mb-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <nav aria-label="Breadcrumb" className="flex shrink-0 items-center gap-2">
            <BackLink
              href={browseReturn?.href ?? fallbackHref}
              className="min-h-11 hover:text-foreground sm:min-h-8"
            >
              {browseReturn?.label ?? "Sessions"}
            </BackLink>
            <span aria-hidden="true">/</span>
            <span aria-current="page" className="font-mono">
              #{sessionNumber}
            </span>
          </nav>
          {factoryName ? (
            <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">
              Factory: <span className="font-medium text-foreground">{factoryName}</span>
            </span>
          ) : null}
        </div>
        {actions}
      </div>
      {title}
    </header>
  );
}
