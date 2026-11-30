import type { ReactNode } from "react";
import Link from "next/link";

import { TimeDisplay } from "@/components/shared/time-display";
import { BackLink } from "@/components/ui/back-link";
import {
  MetadataItem,
  MetadataList,
  PageContainer,
  PageHeader,
  PageSection,
} from "@/components/ui/page-shell";
import { Status, type StatusValue } from "@/components/ui/status";
import {
  ContextRegistration,
  ContextSourceActions,
} from "@/features/factory-content/content-actions";
import type { loadContextPage } from "@/features/factory-content/content-data";
import type { GovernanceScope } from "@/features/factory-governance/governance-data";
import { factoryContextPinHref } from "@/lib/factory-definitions/context-handoff";
import { workspaceContextPath, workspaceGovernancePath, workspaceSettingsPath } from "@/lib/routes";

const sourceStatuses = {
  deleted: ["archived", "Source removed"],
  access_revoked: ["blocked", "Grant unavailable"],
  unverified: ["needs_attention", "Couldn’t verify access"],
  upstream_deleted: ["blocked", "Upstream file removed"],
  stale: ["needs_attention", "Stale revision"],
  pending: ["not_started", "Not synced yet"],
  synced: ["healthy", "Synced"],
  unavailable: ["needs_attention", "Source unavailable"],
} as const satisfies Record<string, readonly [StatusValue, string]>;

function sourceStatus(saved: string, access: string | undefined): keyof typeof sourceStatuses {
  if (saved === "deleted") return "deleted";
  if (access === "access_revoked" || (access === undefined && saved === "access_revoked"))
    return "access_revoked";
  if (access === undefined) return "unverified";
  if (saved === "upstream_deleted" || saved === "stale" || saved === "pending") return saved;
  return saved === "synced" && access === "available" ? "synced" : "unavailable";
}

function ContextAccessRecovery({
  scope,
  grantId,
}: {
  scope: Pick<GovernanceScope, "workspaceSlug" | "factory" | "isOperator">;
  grantId?: string;
}) {
  return (
    <div className="space-y-2">
      <p className="type-secondary text-muted">
        {scope.isOperator
          ? "Check that GitHub is connected and this factory has an approved read grant for the repository."
          : "Check this factory’s read grants in Access. Ask a workspace owner or admin to fix the GitHub connection if needed."}
      </p>
      <div className="flex flex-wrap gap-2">
        <Link
          className="ui-button"
          href={workspaceGovernancePath(scope.workspaceSlug, {
            factory: scope.factory.id,
            grant: grantId,
          })}
        >
          {grantId ? "Review execution grant" : "View factory access"}
        </Link>
        {scope.isOperator && (
          <Link
            className="ui-button"
            href={`${workspaceSettingsPath(scope.workspaceSlug, { category: "integrations" })}#github`}
          >
            GitHub settings
          </Link>
        )}
      </div>
    </div>
  );
}

export function ContextPageView({
  scope,
  data,
  factorySelector,
  query,
}: {
  scope: Pick<GovernanceScope, "workspaceId" | "workspaceSlug" | "factory" | "isOperator">;
  data: Awaited<ReturnType<typeof loadContextPage>> | null;
  factorySelector?: ReactNode;
  query: Parameters<typeof loadContextPage>[1];
}) {
  const { workspaceSlug } = scope;
  const sourcePage = {
    after: query.after,
    grantAfter: query.grantAfter,
    repoAfter: query.repoAfter,
  };
  const rootPath = workspaceContextPath(workspaceSlug, {
    factory: scope.factory.id,
    ...sourcePage,
  });
  const canChange = scope.factory.status === "active";
  const actionScope = {
    workspaceSlug,
    workspaceId: scope.workspaceId,
    factoryId: scope.factory.id,
  };
  const now = new Date().toISOString();
  const source = data?.source;
  const revision = data?.revision;
  const access = source ? data?.access[source.id] : undefined;
  const publishedPin = data?.publishedDocuments?.find(({ sourceId }) => sourceId === source?.id);
  const pinStatusUnavailable = data?.publishedDocuments === undefined;
  const canPropose =
    canChange &&
    source &&
    (source.status === "synced" || source.status === "stale") &&
    access === "available" &&
    revision?.source_id === source.id &&
    !revision.content_purged_at;
  const status = source ? sourceStatus(source.status, access) : "unavailable";
  const [sourceValue, sourceLabel] = sourceStatuses[status];
  const repository = source && (data?.repositoryNames[source.id] ?? "Repository unavailable");
  const historical = Boolean(revision && source && revision.id !== source.current_revision_id);
  const canAdd = canChange && !query.source && Boolean(data?.options.length);

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          <>
            {factorySelector}
            {canAdd && data?.items.length ? (
              <a className="ui-button ui-button-primary" href="#add-context-source">
                Add a source
              </a>
            ) : null}
          </>
        }
        actionsRightOnDesktop
        className="mb-6 sm:mb-7"
        title={
          source ? (
            <code className="font-mono text-[0.9em] [overflow-wrap:anywhere]">
              {source.file_path}
            </code>
          ) : (
            "Context"
          )
        }
        eyebrow={
          source && canChange ? (
            <BackLink href={rootPath}>All sources</BackLink>
          ) : !factorySelector ? (
            scope.factory.name
          ) : undefined
        }
        eyebrowAsPlain={Boolean(source)}
        description={
          repository ||
          (!source
            ? "Repository documents synced from GitHub and pinned into runs by your factory runtime."
            : undefined)
        }
      />
      <div className="space-y-8">
        {!canChange && (
          <p className="type-secondary text-muted">
            Archived factory · read-only. You’re viewing a retained source. Changes are unavailable
            here.
          </p>
        )}
        {!data || (query.source && !source) ? (
          <section aria-label="Source unavailable" className="ui-sheet space-y-3 p-4 sm:p-5">
            <p className="type-secondary text-muted">
              The requested context source is unavailable.
            </p>
            <BackLink className="ui-button" href={rootPath}>
              Back to context
            </BackLink>
          </section>
        ) : source ? (
          <>
            <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
              <section aria-label="Selected source revision" className="ui-sheet min-w-0">
                {query.revision && !data.revision && (
                  <p className="type-secondary p-4 text-muted">
                    The requested source revision is unavailable.
                  </p>
                )}
                {revision && (
                  <div className="space-y-3 p-4 sm:p-5">
                    <h2 className="type-section-title">
                      {revision.id === source.current_revision_id
                        ? "Current revision"
                        : "Selected historical revision"}
                    </h2>
                    <MetadataList className="sm:grid-cols-1">
                      <MetadataItem
                        label="Revision commit"
                        value={
                          <span className="text-lg font-medium">
                            {revision.upstream_revision.slice(0, 12)}
                          </span>
                        }
                        monospace
                      />
                    </MetadataList>
                    <p className="type-body font-medium">
                      {revision.id === publishedPin?.revisionId
                        ? "This exact revision is pinned in the published definition."
                        : pinStatusUnavailable
                          ? "Wallie could not verify the published pin for this revision."
                          : publishedPin
                            ? "The published definition pins a different revision of this source."
                            : "This revision is not pinned in the published definition."}
                    </p>
                    <MetadataList>
                      <MetadataItem
                        label="Recorded"
                        value={<TimeDisplay value={revision.created_at} initialNow={now} />}
                      />
                      <MetadataItem
                        label="Size"
                        value={
                          revision.content_bytes === null
                            ? "Unavailable"
                            : `${revision.content_bytes.toLocaleString("en")} bytes`
                        }
                      />
                      {revision.content_purged_at ? (
                        <MetadataItem
                          label="Saved text removed"
                          value={
                            <TimeDisplay value={revision.content_purged_at} initialNow={now} />
                          }
                        />
                      ) : null}
                    </MetadataList>
                    {canChange && (
                      <p className="type-secondary text-muted">
                        A pin selects an exact revision for new sessions. To see what a run used,
                        open Frozen inputs on that run.
                      </p>
                    )}
                    {canPropose ? (
                      scope.isOperator ? (
                        <div className="space-y-2">
                          <p className="type-secondary text-muted">
                            Opens an unsaved proposal in Runtime &amp; Releases. Add the pin, save a
                            draft, then publish it to select this revision for new sessions.
                          </p>
                          <Link
                            className={historical ? "ui-button ui-button-primary" : "ui-button"}
                            href={factoryContextPinHref(workspaceSlug, scope.factory.id, {
                              sourceId: source.id,
                              revisionId: revision.id,
                            })}
                          >
                            Open pin proposal
                          </Link>
                        </div>
                      ) : (
                        <p className="type-secondary text-muted">
                          Ask a workspace owner or admin to pin this revision. Send them the{" "}
                          <Link
                            className="underline underline-offset-4"
                            href={workspaceContextPath(workspaceSlug, {
                              factory: scope.factory.id,
                              ...sourcePage,
                              source: source.id,
                              revision: revision.id,
                            })}
                          >
                            exact revision link
                          </Link>
                          .
                        </p>
                      )
                    ) : canChange ? (
                      <p className="type-secondary text-muted">
                        {revision.content_purged_at
                          ? "This revision’s saved text was removed. Choose a retained revision."
                          : "This revision is not currently eligible for a pin. Check source and grant access above."}
                      </p>
                    ) : null}
                    <details>
                      <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
                        Technical details
                      </summary>
                      <div className="mt-2 [overflow-wrap:anywhere]">
                        <MetadataList>
                          <MetadataItem label="Revision ID" value={revision.id} monospace />
                          <MetadataItem
                            label="Upstream commit"
                            value={revision.upstream_revision}
                            monospace
                          />
                          <MetadataItem
                            label="Content digest"
                            value={revision.content_sha256}
                            monospace
                          />
                        </MetadataList>
                      </div>
                    </details>
                  </div>
                )}
                {!revision && !query.revision && (
                  <p className="type-secondary p-4 text-muted">No saved revisions.</p>
                )}
              </section>
              <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
                <h2 className="type-section-title">Source access</h2>
                <Status value={sourceValue} label={sourceLabel} />
                <MetadataList className="sm:grid-cols-1">
                  <MetadataItem
                    label="Execution grant"
                    value={
                      data.sourceGrant ? (
                        <Link
                          className="[overflow-wrap:anywhere] underline underline-offset-4"
                          href={workspaceGovernancePath(workspaceSlug, {
                            factory: scope.factory.id,
                            grant: source.grant_id,
                          })}
                        >
                          {data.sourceGrant.principalName} · Grant v{source.grant_version}
                          {data.sourceGrant.published ? " · Used by published definition" : ""}
                        </Link>
                      ) : (
                        "Grant unavailable"
                      )
                    }
                  />
                  {data.sourceGrant && (
                    <MetadataItem
                      label="Grant expiry"
                      value={<TimeDisplay value={data.sourceGrant.expiresAt} initialNow={now} />}
                    />
                  )}
                  <MetadataItem
                    label="Published pin"
                    value={
                      publishedPin ? (
                        <Link
                          className="underline underline-offset-4"
                          href={workspaceContextPath(workspaceSlug, {
                            factory: scope.factory.id,
                            ...sourcePage,
                            source: source.id,
                            revision: publishedPin.revisionId,
                          })}
                        >
                          View pinned revision
                        </Link>
                      ) : pinStatusUnavailable ? (
                        "Pin status unavailable"
                      ) : (
                        "Not pinned"
                      )
                    }
                  />
                  <MetadataItem
                    label="Last successful sync"
                    value={
                      source.last_successful_sync_at ? (
                        <TimeDisplay value={source.last_successful_sync_at} initialNow={now} />
                      ) : (
                        "Never synced"
                      )
                    }
                  />
                  <MetadataItem
                    label="Last sync attempt"
                    value={
                      source.last_sync_attempt_at ? (
                        <TimeDisplay value={source.last_sync_attempt_at} initialNow={now} />
                      ) : (
                        "No attempts"
                      )
                    }
                  />
                </MetadataList>
                {canChange &&
                  (status === "access_revoked" ||
                    source.status === "access_revoked" ||
                    !data.sourceGrant) && (
                    <ContextAccessRecovery scope={scope} grantId={source.grant_id} />
                  )}
                {status === "unverified" && canChange && (
                  <p className="type-secondary text-muted">
                    Reload this page before syncing or proposing a revision.
                  </p>
                )}
                {status === "stale" && canChange && (
                  <p className="type-secondary text-muted">
                    The last verified revision is retained. Sync to check for a newer version.
                  </p>
                )}
                {status === "upstream_deleted" && canChange && (
                  <p className="type-secondary text-muted">
                    Check the document path in the repository before syncing again.
                  </p>
                )}
                {status === "unavailable" && canChange && (
                  <p className="type-secondary text-muted">
                    Check that the file is readable at this path, then sync again.
                  </p>
                )}
                {canChange && source.status !== "deleted" && (
                  <ContextSourceActions
                    key={source.id}
                    scope={actionScope}
                    sourceId={source.id}
                    filePath={source.file_path}
                    repository={data.repositoryNames[source.id]}
                    isPinned={Boolean(publishedPin)}
                    canSync={access === "available" || access === "unavailable"}
                    primarySync={!historical || !canPropose || !scope.isOperator}
                  />
                )}
                <details>
                  <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
                    Source identifiers
                  </summary>
                  <div className="mt-2">
                    <MetadataList>
                      <MetadataItem label="Source ID" value={source.id} monospace />
                      <MetadataItem label="Grant ID" value={source.grant_id} monospace />
                      <MetadataItem label="Grant version" value={source.grant_version} />
                    </MetadataList>
                  </div>
                </details>
              </div>
            </div>
            <PageSection title="Revision history">
              <div className="ui-sheet min-w-0 divide-y divide-border">
                {data.history.length ? (
                  <ul className="divide-y divide-border">
                    {data.history.map((item) => (
                      <li
                        className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5"
                        key={item.id}
                      >
                        <Link
                          className="break-words underline underline-offset-4"
                          aria-current={revision?.id === item.id ? "true" : undefined}
                          href={workspaceContextPath(workspaceSlug, {
                            factory: scope.factory.id,
                            ...sourcePage,
                            source: source.id,
                            revision: item.id,
                            before: query.before,
                          })}
                        >
                          {item.id === source.current_revision_id ? "Current" : "Historical"} ·{" "}
                          {item.upstream_revision.slice(0, 12)}
                        </Link>
                        <span className="type-annotation text-muted">
                          {item.content_purged_at ? (
                            "Saved text removed"
                          ) : (
                            <TimeDisplay value={item.created_at} initialNow={now} />
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="type-secondary px-4 py-5 text-muted sm:px-5">No saved revisions.</p>
                )}
                {data.nextRevision && (
                  <div className="p-4">
                    <Link
                      className="ui-button"
                      href={workspaceContextPath(workspaceSlug, {
                        factory: scope.factory.id,
                        ...sourcePage,
                        source: source.id,
                        revision: query.revision,
                        before: data.nextRevision,
                      })}
                    >
                      Older revisions
                    </Link>
                  </div>
                )}
              </div>
            </PageSection>
          </>
        ) : (
          <>
            <section
              aria-label="Context sources"
              className="ui-sheet min-w-0 divide-y divide-border"
            >
              {data.items.length ? (
                <>
                  <div
                    aria-hidden="true"
                    className="type-secondary hidden grid-cols-[minmax(0,1.5fr)_minmax(8.5rem,0.7fr)_minmax(0,0.9fr)] gap-4 bg-control-hover px-5 py-2.5 text-muted md:grid"
                  >
                    <span>GitHub file</span>
                    <span>Sync status</span>
                    <span>Published pin</span>
                  </div>
                  <ul className="divide-y divide-border">
                    {data.items.map((item) => {
                      const [value, label] =
                        sourceStatuses[sourceStatus(item.status, data.access[item.id])];
                      const repository = data.repositoryNames[item.id] ?? "Repository unavailable";
                      const pin = data.publishedDocuments?.some(
                        ({ sourceId }) => sourceId === item.id,
                      );
                      return (
                        <li
                          className="grid min-w-0 gap-2 px-4 py-4 sm:px-5 md:grid-cols-[minmax(0,1.5fr)_minmax(8.5rem,0.7fr)_minmax(0,0.9fr)] md:items-center md:gap-4"
                          key={item.id}
                        >
                          <Link
                            aria-label={`${item.file_path} — ${repository}`}
                            className="min-w-0 underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                            href={workspaceContextPath(workspaceSlug, {
                              factory: scope.factory.id,
                              ...sourcePage,
                              source: item.id,
                            })}
                          >
                            <span className="block font-mono text-sm font-medium">
                              {item.file_path}
                            </span>
                            <span className="type-secondary block text-muted">{repository}</span>
                          </Link>
                          <div className="flex flex-wrap items-center gap-2 md:contents">
                            <div>
                              <Status value={value} label={label} />
                            </div>
                            <span className="type-secondary text-muted">
                              {pin
                                ? "Pinned in published definition"
                                : pinStatusUnavailable
                                  ? "Pin status unavailable"
                                  : "Not pinned"}
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : (
                <div className="space-y-2 px-4 py-5 sm:px-5">
                  <h2 className="type-label">
                    {query.after ? "No more sources." : "No context sources yet."}
                  </h2>
                  {query.after ? (
                    <Link
                      className="ui-button"
                      href={workspaceContextPath(workspaceSlug, {
                        factory: scope.factory.id,
                        grantAfter: query.grantAfter,
                        repoAfter: query.repoAfter,
                      })}
                    >
                      Back to first page
                    </Link>
                  ) : canChange && data.options.length > 0 ? (
                    <p className="type-secondary text-muted">
                      Add a file from a repository to get started.
                    </p>
                  ) : null}
                </div>
              )}
              {data.nextSource && (
                <div className="p-4">
                  <Link
                    className="ui-button"
                    href={workspaceContextPath(workspaceSlug, {
                      factory: scope.factory.id,
                      after: data.nextSource,
                    })}
                  >
                    More sources
                  </Link>
                </div>
              )}
            </section>
            {canChange &&
              (data.options.length ? (
                <details
                  className="max-w-2xl"
                  open={(!data.items.length && !query.after) || Boolean(query.grantAfter)}
                >
                  <summary className="type-section-title w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
                    Add a source
                  </summary>
                  <div className="mt-2 scroll-mt-24" id="add-context-source" tabIndex={-1}>
                    <ContextRegistration
                      key={`${scope.factory.id}/${query.grantAfter}/${query.repoAfter}`}
                      scope={actionScope}
                      options={data.options}
                    />
                    {data.nextOption && (
                      <Link
                        className="ui-button mt-3"
                        href={workspaceContextPath(workspaceSlug, {
                          factory: scope.factory.id,
                          after: query.after,
                          grantAfter: data.nextOption.grant_id,
                          repoAfter: data.nextOption.repository_id,
                        })}
                      >
                        More repositories
                      </Link>
                    )}
                  </div>
                </details>
              ) : (
                <PageSection title="Add a source">
                  <div className="ui-sheet space-y-3 p-4 sm:p-5">
                    <p className="type-secondary text-muted">
                      {data.optionsUnavailable
                        ? "Couldn’t check repository access. Reload this page to try again."
                        : query.grantAfter
                          ? "No more repository choices."
                          : "No repositories with verified read access."}
                    </p>
                    {query.grantAfter ? (
                      <Link
                        className="ui-button"
                        href={workspaceContextPath(workspaceSlug, {
                          factory: scope.factory.id,
                          after: query.after,
                        })}
                      >
                        Back to first repository choices
                      </Link>
                    ) : null}
                    {!data.optionsUnavailable && !query.grantAfter && (
                      <ContextAccessRecovery scope={scope} />
                    )}
                  </div>
                </PageSection>
              ))}
          </>
        )}
      </div>
    </PageContainer>
  );
}
