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
  const rootPath = workspaceContextPath(workspaceSlug, { factory: scope.factory.id });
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

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        title="Context"
        eyebrow={factorySelector ? undefined : scope.factory.name}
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
            <PageSection
              className="[overflow-wrap:anywhere]"
              title={source.file_path}
              actions={
                canChange ? (
                  <BackLink className="ui-button" href={rootPath}>
                    All sources
                  </BackLink>
                ) : undefined
              }
            >
              <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
                <Status value={sourceValue} label={sourceLabel} />
                <MetadataList>
                  <MetadataItem
                    label="Repository"
                    value={data.repositoryNames[source.id] ?? "Repository unavailable"}
                  />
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
                  />
                )}
                <details>
                  <summary className="type-label w-fit cursor-pointer">Source identifiers</summary>
                  <div className="mt-2">
                    <MetadataList>
                      <MetadataItem label="Source ID" value={source.id} monospace />
                      <MetadataItem label="Grant ID" value={source.grant_id} monospace />
                      <MetadataItem label="Grant version" value={source.grant_version} />
                    </MetadataList>
                  </div>
                </details>
              </div>
            </PageSection>
            <PageSection title="Revision history">
              <div className="ui-sheet min-w-0 divide-y divide-border">
                {query.revision && !data.revision && (
                  <p className="type-secondary p-4 text-muted">
                    The requested source revision is unavailable.
                  </p>
                )}
                {revision && (
                  <div className="space-y-3 p-4 sm:p-5">
                    <h3 className="type-label">
                      {revision.id === source.current_revision_id
                        ? "Current revision"
                        : "Selected historical revision"}
                    </h3>
                    <MetadataList>
                      <MetadataItem
                        label="Revision commit"
                        value={revision.upstream_revision.slice(0, 12)}
                        monospace
                      />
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
                    <p className="type-secondary text-muted">
                      {revision.id === publishedPin?.revisionId
                        ? "This exact revision is pinned in the published definition."
                        : pinStatusUnavailable
                          ? "Wallie could not verify the published pin for this revision."
                          : publishedPin
                            ? "The published definition pins a different revision of this source."
                            : "This revision is not pinned in the published definition."}
                    </p>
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
                            Opens an unsaved proposal in Pipeline. Add the pin, save a draft, then
                            publish it to select this revision for new sessions.
                          </p>
                          <Link
                            className="ui-button ui-button-primary"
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
                      <summary className="type-label w-fit cursor-pointer">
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
                        className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5"
                        key={item.id}
                      >
                        <Link
                          aria-label={`${item.file_path} — ${repository}`}
                          className="min-w-0 underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                          href={workspaceContextPath(workspaceSlug, {
                            factory: scope.factory.id,
                            source: item.id,
                          })}
                        >
                          <span className="block font-semibold">{item.file_path}</span>
                          <span className="type-annotation block text-muted">{repository}</span>
                        </Link>
                        <div className="flex flex-wrap items-center gap-2">
                          <Status value={value} label={label} />
                          <span className="type-annotation text-muted">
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
            {canChange && (
              <PageSection title="Add a source">
                {data.options.length ? (
                  <>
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
                  </>
                ) : (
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
                )}
              </PageSection>
            )}
          </>
        )}
      </div>
    </PageContainer>
  );
}
