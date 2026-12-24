import type { ReactNode } from "react";

import { VisibleInteractionBoundary } from "@/components/telemetry/visible-interaction-boundary";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { PageHeader } from "@/components/ui/page-shell";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import { SessionsViewTitle } from "@/features/sessions/components/sessions-view-navigation";
import { SessionsWorkbench } from "@/features/sessions/components/sessions-workbench";
import { SessionsZeroState } from "@/features/sessions/components/sessions-zero-state";
import type { SessionListPageData } from "@/features/sessions/list/data";
import { SessionsCommandBar } from "@/features/sessions/list/sessions-command-bar";
import { SessionLedgerRow } from "@/features/sessions/list/session-ledger-row";
import { SessionsLedger } from "@/features/sessions/list/session-row-actions";
import { SessionsLedgerVisibilityProvider } from "@/features/sessions/list/sessions-ledger-visibility";
import {
  buildSessionsListHref,
  sessionsPaginationDirection,
} from "@/features/sessions/list/sessions-list-mutations";
import type { SessionFilterKey, SessionListQueryState } from "@/features/sessions/types";
import { workspaceSessionsPath } from "@/lib/routes";

type SessionsPageProps = {
  emptyFactoryScope?: { manageHref?: string };
  factoryId?: string;
  factoryName?: string;
  factoryQuery?: string;
  factorySelector?: ReactNode;
  initialData: SessionListPageData;
  initialNow?: string;
  readOnly?: boolean;
  showCreationOnboarding?: boolean;
};

const ISOLATED_RENDER_NOW = "1970-01-01T00:00:00.000Z";

type SessionsEmptyResolution =
  | { kind: "paged-out" }
  | { kind: "filtered" }
  | { kind: "first-run" }
  | { kind: "slice-empty"; scope: "active" | "archived" }
  | { kind: "scope-empty"; aggregate: boolean };

function resolveSessionsEmptyState(input: {
  hasAnySession: boolean;
  queryState: SessionListQueryState;
  showCreationOnboarding: boolean;
  aggregate: boolean;
}): SessionsEmptyResolution {
  const { aggregate, hasAnySession, queryState, showCreationOnboarding } = input;
  if (queryState.cursor) return { kind: "paged-out" };
  if (queryState.query.trim() || queryState.stageSlug || queryState.status)
    return { kind: "filtered" };
  if (!hasAnySession) {
    return showCreationOnboarding ? { kind: "first-run" } : { kind: "scope-empty", aggregate };
  }
  if (queryState.scope === "active" || queryState.scope === "archived") {
    return { kind: "slice-empty", scope: queryState.scope };
  }
  return { kind: "scope-empty", aggregate };
}

function SessionsEmptyPanel({
  action,
  body,
  illustration = "sessions-idle",
  title,
}: {
  action?: ReactNode;
  body?: string;
  illustration?: "sessions-idle" | "search-empty" | "page-end" | "archive-box";
  title: string;
}) {
  return (
    <EmptyState
      action={action}
      className="[&_a]:min-h-11 sm:[&_a]:min-h-9"
      description={body}
      headingAs="h2"
      illustration={illustration}
      title={title}
    />
  );
}

/**
 * The stored-filter cookie only yields to an explicit scope/stage/sort param,
 * so empty-state links always pin `scope` even when it is the default value.
 */
function withExplicitScope(href: string, scope: SessionFilterKey) {
  const url = new URL(href, "http://localhost");
  url.searchParams.set("scope", scope);
  return `${url.pathname}${url.search}`;
}

/**
 * Server Component Sessions ledger. Command bar and per-row action islands are
 * the only hydrated surfaces; row text/metadata/links render on the server.
 */
export function SessionsPage({
  emptyFactoryScope,
  factoryId,
  factoryQuery,
  factorySelector,
  initialData,
  initialNow,
  readOnly = false,
  showCreationOnboarding = true,
}: SessionsPageProps) {
  const renderNow = initialNow ?? ISOLATED_RENDER_NOW;
  const workspaceSlug = initialData.workspace.slug;
  const basePath = workspaceSessionsPath(workspaceSlug);
  const sessions = initialData.sessions;
  const { queryState } = initialData;
  const aggregateScope = factoryQuery === "all";

  function listHref(state: SessionListQueryState, factory = factoryQuery ?? factoryId) {
    return withFactoryQuery(
      withExplicitScope(buildSessionsListHref(basePath, state), state.scope),
      factory,
    );
  }

  const returnTo = listHref(queryState);
  const firstPageHref = listHref({ ...queryState, cursor: null });
  const clearFiltersScope = queryState.scope === "all" ? "all" : "active";
  const clearFiltersHref = listHref({
    cursor: null,
    query: "",
    scope: clearFiltersScope,
    sort: queryState.sort,
    stageSlug: null,
  });
  const viewAllHref = listHref({
    cursor: null,
    query: "",
    scope: "all",
    sort: queryState.sort,
    stageSlug: null,
  });
  const acrossFactoriesHref = workspaceSessionsPath(workspaceSlug, { factory: "all" });
  const widenedSearchHref = listHref({ ...queryState, cursor: null }, "all");

  // A locally hidden last row is not an empty result set: later pages and other
  // slices can still hold sessions, so the fallback stays page-local.
  function renderLocalEmpty(): ReactNode {
    const action = queryState.cursor ? (
      <ButtonLink className="ui-button" href={firstPageHref}>
        Back to first page
      </ButtonLink>
    ) : queryState.scope === "active" || queryState.scope === "archived" ? (
      <ButtonLink className="ui-button" href={viewAllHref}>
        View all sessions
      </ButtonLink>
    ) : null;
    return (
      <SessionsEmptyPanel
        action={action ?? undefined}
        body={action ? undefined : "Refresh the list or change filters to see more sessions."}
        illustration="page-end"
        title="Nothing left on this page"
      />
    );
  }

  function renderListEmpty(hasAnySession: boolean): ReactNode {
    const resolution = resolveSessionsEmptyState({
      aggregate: aggregateScope,
      hasAnySession,
      queryState,
      showCreationOnboarding,
    });

    switch (resolution.kind) {
      case "paged-out":
        return (
          <SessionsEmptyPanel
            action={
              <ButtonLink className="ui-button" href={firstPageHref}>
                Back to first page
              </ButtonLink>
            }
            body="No sessions left on this page—jump back to page one."
            illustration="page-end"
            title="End of the ledger"
          />
        );
      case "filtered":
        return (
          <SessionsEmptyPanel
            action={
              <>
                {!aggregateScope ? (
                  <ButtonLink className="ui-button" href={widenedSearchHref}>
                    {queryState.query.trim()
                      ? "Search across factories"
                      : "View sessions across factories"}
                  </ButtonLink>
                ) : queryState.scope === "active" ? (
                  <ButtonLink
                    className="ui-button"
                    href={listHref({ ...queryState, cursor: null, scope: "all" })}
                  >
                    Include archived sessions
                  </ButtonLink>
                ) : null}
                <ButtonLink className="ui-button" href={clearFiltersHref}>
                  {queryState.scope === "archived"
                    ? "Show unarchived sessions"
                    : "Clear search and filters"}
                </ButtonLink>
              </>
            }
            body="Try loosening your search, switching factories, or clearing filters."
            illustration="search-empty"
            title="No matching sessions"
          />
        );
      case "first-run":
        return (
          <SessionsZeroState
            canManageSetup={initialData.canManageSetup}
            onboarding={initialData.onboarding}
            workspaceSlug={workspaceSlug}
            newSessionHref={withFactoryQuery(
              workspaceSessionsPath(workspaceSlug, { create: 1 }),
              factoryQuery,
            )}
          />
        );
      case "slice-empty":
        return (
          <SessionsEmptyPanel
            action={
              <ButtonLink className="ui-button" href={viewAllHref}>
                View all sessions
              </ButtonLink>
            }
            body={
              resolution.scope === "active"
                ? "Everything’s neatly archived. View all sessions to find them."
                : "Nothing in the archive yet. View all sessions to get back to work."
            }
            illustration="archive-box"
            title={
              resolution.scope === "active"
                ? "Everything’s neatly archived"
                : "Nothing in the archive yet"
            }
          />
        );
      case "scope-empty":
        return resolution.aggregate ? (
          <SessionsEmptyPanel
            body="No sessions have started in any of these factories yet."
            title="No sessions across these factories yet"
          />
        ) : (
          <SessionsEmptyPanel
            action={
              <ButtonLink className="ui-button" href={acrossFactoriesHref}>
                View sessions across factories
              </ButtonLink>
            }
            body="No sessions have started here yet. Peek across all factories or start one."
            title="This factory is quiet so far"
          />
        );
    }
  }

  return (
    <SessionsWorkbench className="pt-5 sm:pt-10">
      <VisibleInteractionBoundary action="pipeline_to_sessions" />
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-4 items-center sm:mb-6"
        title={
          <SessionsViewTitle
            factory={factoryQuery ?? factoryId ?? "all"}
            status={queryState.scope === "active" ? queryState.status : undefined}
            view="list"
            workspaceSlug={workspaceSlug}
          />
        }
        titleAsChild
      />

      {emptyFactoryScope ? null : (
        <SessionsCommandBar
          key={factoryQuery ?? ""}
          factoryQuery={factoryQuery}
          queryState={initialData.queryState}
          scopeFacets={initialData.scopeFacets}
          stageFacets={initialData.stageFacets}
          workspaceSlug={workspaceSlug}
        />
      )}

      {emptyFactoryScope ? (
        <SessionsEmptyPanel
          action={
            emptyFactoryScope.manageHref ? (
              <ButtonLink className="ui-button" href={emptyFactoryScope.manageHref}>
                Manage factories
              </ButtonLink>
            ) : undefined
          }
          body={emptyFactoryScope.manageHref ? undefined : "Ask a workspace admin for access."}
          title="No active factories available"
        />
      ) : sessions.length === 0 ? (
        renderListEmpty(initialData.hasAnySession)
      ) : (
        <SessionsLedgerVisibilityProvider
          emptyFallback={renderLocalEmpty()}
          key={[
            factoryQuery ?? "",
            initialData.queryState.scope,
            initialData.queryState.stageSlug ?? "",
            initialData.queryState.status ?? "",
            initialData.queryState.query,
            initialData.queryState.sort,
            initialData.queryState.cursor ?? "",
          ].join("\0")}
          sessionIds={sessions.map((session) => session.id)}
        >
          <SessionsLedger>
            {sessions.map((session) => (
              <SessionLedgerRow
                key={session.id}
                factoryName={initialData.factoriesByPipeline?.[session.pipelineId]?.name}
                initialNow={renderNow}
                readOnly={readOnly}
                returnTo={returnTo}
                scope={initialData.queryState.scope}
                session={session}
                workspaceSlug={workspaceSlug}
              />
            ))}
          </SessionsLedger>
        </SessionsLedgerVisibilityProvider>
      )}

      {!emptyFactoryScope &&
      sessions.length > 0 &&
      (queryState.cursor || initialData.nextCursor) ? (
        <nav
          aria-label="Session pages"
          className="mt-4 flex flex-wrap items-center justify-between gap-2"
        >
          <p className="text-xs text-muted">
            {queryState.cursor ? "Later page" : "First page"} · {sessions.length}{" "}
            {sessions.length === 1 ? "session" : "sessions"}
          </p>
          <div className="flex flex-wrap items-center gap-2 max-sm:flex-nowrap">
            {queryState.cursor ? (
              <ButtonLink className="ui-button" href={firstPageHref}>
                Back to first page
              </ButtonLink>
            ) : null}
            {initialData.hasMore && initialData.nextCursor ? (
              <>
                <ButtonLink
                  aria-describedby="sessions-next-page-direction"
                  className="ui-button"
                  href={listHref({ ...queryState, cursor: initialData.nextCursor })}
                >
                  Next page
                </ButtonLink>
                <span
                  id="sessions-next-page-direction"
                  className="text-xs text-muted max-sm:sr-only"
                >
                  {sessionsPaginationDirection(queryState.sort)}
                </span>
              </>
            ) : null}
          </div>
        </nav>
      ) : null}
    </SessionsWorkbench>
  );
}
