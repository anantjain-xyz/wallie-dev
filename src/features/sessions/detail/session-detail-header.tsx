"use client";

import type { ReactNode } from "react";

import { useSessionsViewPreference } from "@/components/app-shell/sessions-view-preference";
import { BackLink } from "@/components/ui/back-link";
import { workspaceBasePath, workspaceSessionsPath } from "@/lib/routes";
import type { parseSessionBrowseReturn } from "@/lib/sessions/browse-return";

/**
 * Status for the phone meta line. The stage name always shows; the state is dropped when the
 * stage status block directly below already leads with the same words.
 */
export function sessionMetaStatus(
  stageName: string,
  label: string,
  statusBlockHeading?: string | null,
) {
  return statusBlockHeading === label ? stageName : `${stageName} · ${label}`;
}

/**
 * Desktop keeps the breadcrumb row above a full-width title. Below `sm` the
 * same markup collapses into a compact header: an icon-only back link, the
 * title and the actions share one row, and a meta line carries the session
 * number, status and an optional trailing action.
 */
export function SessionDetailHeader({
  actions,
  browseReturn,
  factoryName,
  metaAction,
  sessionNumber,
  status,
  title,
  workspaceSlug,
}: {
  actions: ReactNode;
  browseReturn?: ReturnType<typeof parseSessionBrowseReturn>;
  factoryName?: string;
  /** Trailing control on the phone meta line. */
  metaAction?: ReactNode;
  sessionNumber: number;
  /** Status summary shown on the phone meta line, next to the session number. */
  status?: ReactNode;
  title: ReactNode;
  workspaceSlug: string;
}) {
  const preferredView = useSessionsViewPreference();
  const fallbackHref =
    preferredView === "board"
      ? workspaceBasePath(workspaceSlug)
      : workspaceSessionsPath(workspaceSlug);

  return (
    <header className="mb-1 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 sm:mb-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-2 sm:gap-y-1.5">
      <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <nav aria-label="Breadcrumb" className="flex shrink-0 items-center gap-2">
          <BackLink
            href={browseReturn?.href ?? fallbackHref}
            className="min-h-11 hover:text-foreground max-sm:-ml-3 max-sm:min-w-11 max-sm:justify-center sm:min-h-8"
          >
            <span className="max-sm:sr-only">{browseReturn?.label ?? "Sessions"}</span>
          </BackLink>
          <span aria-hidden="true" className="max-sm:hidden">
            /
          </span>
          <span aria-current="page" className="font-mono max-sm:hidden">
            #{sessionNumber}
          </span>
        </nav>
        {factoryName ? (
          <span className="min-w-0 max-w-full [overflow-wrap:anywhere] max-sm:hidden">
            Factory: <span className="font-medium text-foreground">{factoryName}</span>
          </span>
        ) : null}
      </div>
      <div className="col-start-3 row-start-1 sm:col-start-2">{actions}</div>
      <div className="col-start-2 row-start-1 min-w-0 sm:col-span-2 sm:col-start-1 sm:row-start-2">
        {title}
      </div>
      <div className="col-span-3 flex min-w-0 items-center gap-2 text-xs text-muted sm:hidden">
        <p className="min-w-0 flex-1 truncate">
          <span className="font-mono">#{sessionNumber}</span>
          {status ? (
            <>
              <span aria-hidden="true"> · </span>
              <span className="text-foreground">{status}</span>
            </>
          ) : null}
          {factoryName ? (
            <>
              <span aria-hidden="true"> · </span>
              {factoryName}
            </>
          ) : null}
        </p>
        {metaAction}
      </div>
    </header>
  );
}
