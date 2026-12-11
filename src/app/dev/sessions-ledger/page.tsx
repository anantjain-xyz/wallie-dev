import { notFound } from "next/navigation";

import { EmptyState } from "@/components/ui/page-sections";
import { isProductionDeploy } from "@/env/deploy";
import { SessionLedgerRow } from "@/features/sessions/list/session-ledger-row";
import { SessionsCommandBar } from "@/features/sessions/list/sessions-command-bar";
import { SessionsLedger } from "@/features/sessions/list/session-row-actions";
import { SessionsZeroState } from "@/features/sessions/components/sessions-zero-state";
import { SESSION_LIST_STATUS_OPTIONS } from "@/features/sessions/list/sessions-list-query-state";
import type { SessionListItem } from "@/features/sessions/types";

const ROW_COUNT = 50;
const INITIAL_NOW = "2026-07-18T12:00:00.000Z";

function makeSession(index: number): SessionListItem {
  const padded = String(index).padStart(3, "0");
  const awaiting = index % 3 === 0;
  const archived = index % 11 === 0;
  const title =
    index === 1 || index === 11
      ? "Delete the superseded Settings client architecture and replace the remaining legacy configuration paths with the current workspace settings flow"
      : `Seeded ledger session ${index}`;
  return {
    archivedAt: archived ? "2026-07-17T09:00:00.000Z" : null,
    latestRunStatus: index % 5 === 0 ? "error" : null,
    createdAt: "2026-07-18T10:00:00.000Z",
    currentArtifactVersion: 1,
    currentStageId: "stage-plan",
    currentStageName: index % 2 === 0 ? "Plan" : "Build",
    currentStagePosition: index % 2 === 0 ? 0 : 1,
    currentStageSlug: index % 2 === 0 ? "plan" : "build",
    id: `aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee${padded}`,
    linearIssueId: index % 7 === 0 ? `OP-${index}` : null,
    linearIssueUrl: index % 7 === 0 ? `https://linear.app/issue/OP-${index}` : null,
    number: index,
    phaseStatus: awaiting
      ? "awaiting_review"
      : index % 4 === 0
        ? "rejected"
        : index % 7 === 0
          ? "approved"
          : "in_progress",
    pipelineId: "pipeline-1",
    pullRequestCount: index % 5 === 0 ? 1 : 0,
    pullRequests:
      index % 5 === 0
        ? [
            {
              branchName: `feat/session-${index}`,
              id: `pr-${index}`,
              isDraft: false,
              pullRequestNumber: 1000 + index,
              pullRequestState: "open",
              pullRequestUrl: `https://github.com/example/repo/pull/${1000 + index}`,
              repositoryFullName: "example/repo",
              repositoryHtmlUrl: "https://github.com/example/repo",
              updatedAt: "2026-07-18T11:00:00.000Z",
            },
          ]
        : [],
    rejectionCount: 0,
    repositoryFullName:
      index === 1
        ? "acme-engineering/platform-control-plane-service"
        : index === 2
          ? "acme-workspace/wallie-dev"
          : index % 4 === 0
            ? "acme/wallie"
            : index % 5 === 0
              ? "example/repo"
              : null,
    title,
    updatedAt: "2026-07-18T11:30:00.000Z",
    workspaceId: "workspace-fixture",
  };
}

/**
 * Non-production fixture: command bar + 50 real ledger rows for hydration /
 * responsive / screenshot checks of the Sessions operational ledger.
 */
export default async function SessionsLedgerFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string; status?: string }>;
}) {
  if (isProductionDeploy()) notFound();

  const { state, status } = await searchParams;
  if (state === "empty") {
    return (
      <main
        id="main-content"
        className="mx-auto max-w-[1080px] px-4 py-8 sm:px-8"
        data-sessions-ledger-fixture="empty"
      >
        <h1 className="type-page-title">Sessions</h1>
        <div className="mt-8">
          <SessionsZeroState
            newSessionHref="/w/fixture/sessions?create=1"
            onboarding={null}
            workspaceSlug="fixture"
          />
        </div>
      </main>
    );
  }

  const sessions = Array.from({ length: ROW_COUNT }, (_, index) => makeSession(index + 1));

  return (
    <main
      id="main-content"
      className="mx-auto max-w-[1080px] px-4 py-8 sm:px-8"
      data-sessions-ledger-fixture="50"
    >
      <h1 className="type-page-title">Sessions</h1>
      <p className="mt-2 type-body text-muted">
        Fixture: labelled Search / Status / Stage / Sort / Clear command bar and column ledger.
      </p>

      <div className="mt-8">
        <SessionsCommandBar
          queryState={{
            cursor: null,
            query: "",
            scope: "all",
            sort: "updated",
            stageSlug: null,
            status: SESSION_LIST_STATUS_OPTIONS.find((option) => option === status),
          }}
          scopeFacets={{ active: 46, all: 50, archived: 4 }}
          stageFacets={[
            { count: 25, name: "Plan", position: 0, slug: "plan" },
            { count: 25, name: "Build", position: 1, slug: "build" },
          ]}
          workspaceSlug="fixture"
        />

        <SessionsLedger>
          {sessions.map((session) => (
            <SessionLedgerRow
              key={session.id}
              initialNow={INITIAL_NOW}
              scope="all"
              session={session}
              workspaceSlug="fixture"
            />
          ))}
        </SessionsLedger>
      </div>

      <section className="mt-12 space-y-4" data-sessions-ledger-fixture="empty">
        <h2 className="text-sm font-semibold text-foreground">Empty states</h2>
        <SessionsZeroState
          newSessionHref="/w/fixture/sessions?create=1"
          onboarding={null}
          workspaceSlug="fixture"
        />
        <EmptyState
          description="Try loosening your search, switching factories, or clearing filters."
          illustration="search-empty"
          title="No matching sessions"
        />
      </section>
    </main>
  );
}
