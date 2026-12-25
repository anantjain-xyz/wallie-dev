import type { ReactNode } from "react";
import Link from "next/link";

import { TimeDisplay } from "@/components/shared/time-display";
import { BackLink } from "@/components/ui/back-link";
import { Button, ButtonLink } from "@/components/ui/button";
import { MetadataItem, MetadataList, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { BlockedNote, ContentSection, EmptyState, ListRow } from "@/components/ui/page-sections";
import { Status, type StatusValue } from "@/components/ui/status";
import {
  ContextRegistration,
  ContextRemoveAction,
  ContextSyncAction,
} from "@/features/factory-content/content-actions";
import type { loadContextPage } from "@/features/factory-content/content-data";
import { ContextSourcesSection } from "@/features/factory-content/context-sources-section";
import type { GovernanceScope } from "@/features/factory-governance/governance-data";
import { factoryContextPinHref } from "@/lib/factory-definitions/context-handoff";
import { inReleaseLabel, releaseLabel } from "@/lib/factory-definitions/release-labels";
import {
  workspaceContextPath,
  workspaceGovernancePath,
  workspaceIntegrationsPath,
} from "@/lib/routes";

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

type ContextData = Awaited<ReturnType<typeof loadContextPage>>;
type Revision = NonNullable<ContextData["revision"]>;

/** Links to Access land on its Execution grants section. */
function accessPath(workspaceSlug: string, factoryId: string, grantId?: string) {
  return `${workspaceGovernancePath(workspaceSlug, { factory: factoryId, grant: grantId })}#execution-grants`;
}

function githubSettingsPath(workspaceSlug: string) {
  return workspaceIntegrationsPath(workspaceSlug, "github");
}

/** "The release pins a different revision", with the release number when it is known. */
function releaseName(releaseNumber: number | null) {
  return releaseNumber === null ? "The release" : releaseLabel(releaseNumber);
}

/** "release #4" inside a sentence, or "the release" when the number is not known. */
function inRelease(releaseNumber: number | null) {
  return releaseNumber === null ? "the release" : `release #${releaseNumber}`;
}

function revisionSize(revision: Revision) {
  return revision.content_bytes === null
    ? "Size unavailable"
    : `${revision.content_bytes.toLocaleString("en")} bytes`;
}

const SYNC_STEP = "context-sync";
const REVISIONS_STEP = "context-revisions";
const PIN_STEP = "context-pin";

export function ContextPageView({
  scope,
  data,
  factorySelector,
  query,
}: {
  scope: Pick<GovernanceScope, "workspaceId" | "workspaceSlug" | "factory" | "isOperator">;
  data: ContextData | null;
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
  const source = data?.source;
  const repository = source && (data?.repositoryNames[source.id] ?? "Repository unavailable");

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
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
            <BackLink href={rootPath}>Back to context</BackLink>
          ) : !factorySelector ? (
            scope.factory.name
          ) : undefined
        }
        eyebrowAsPlain={Boolean(source)}
        description={
          repository ||
          (!source
            ? "Documents your agents read. Sync a file from GitHub, then pin it in Runtime & Releases."
            : undefined)
        }
      />
      <div className="space-y-10">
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
          <ContextSourceSteps
            data={data}
            query={query}
            scope={scope}
            source={source}
            sourcePage={sourcePage}
          />
        ) : (
          <ContextSourceList data={data} query={query} scope={scope} sourcePage={sourcePage} />
        )}
      </div>
    </PageContainer>
  );
}

type ViewScope = Pick<GovernanceScope, "workspaceId" | "workspaceSlug" | "factory" | "isOperator">;
type SourcePage = { after?: string; grantAfter?: string; repoAfter?: string };

function actionScopeOf(scope: ViewScope) {
  return {
    workspaceSlug: scope.workspaceSlug,
    workspaceId: scope.workspaceId,
    factoryId: scope.factory.id,
  };
}

function ContextSourceList({
  scope,
  data,
  query,
  sourcePage,
}: {
  scope: ViewScope;
  data: ContextData;
  query: Parameters<typeof loadContextPage>[1];
  sourcePage: SourcePage;
}) {
  const { workspaceSlug } = scope;
  const factory = scope.factory.id;
  const canChange = scope.factory.status === "active";
  const actionScope = actionScopeOf(scope);
  const now = new Date().toISOString();
  const pinStatusUnavailable = data.publishedDocuments === undefined;
  const description = "New sessions read only the revision pinned in the release.";
  const canAdd = canChange && data.options.length > 0;

  const registration = {
    formKey: `${factory}/${query.grantAfter}/${query.repoAfter}`,
    moreRepositoriesHref: data.nextOption
      ? workspaceContextPath(workspaceSlug, {
          factory,
          after: query.after,
          grantAfter: data.nextOption.grant_id,
          repoAfter: data.nextOption.repository_id,
        })
      : undefined,
    options: data.options,
    scope: actionScope,
  };
  // The first source's form is always open, so it renders here without a Cancel button.
  const addForm = () => (
    <div className="space-y-3">
      <ContextRegistration
        key={registration.formKey}
        options={registration.options}
        scope={registration.scope}
      />
      {registration.moreRepositoriesHref && (
        <ButtonLink className="ui-button" href={registration.moreRepositoriesHref}>
          More repositories
        </ButtonLink>
      )}
    </div>
  );

  // Why no repository can be chosen, when the add form cannot be offered.
  const noChoices = !canChange ? null : data.optionsUnavailable ? (
    <p className="type-secondary text-muted">
      Couldn’t check repository access. Reload this page to try again.
    </p>
  ) : query.grantAfter ? (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="type-secondary text-muted">No more repository choices.</p>
      <ButtonLink
        className="ui-button"
        href={workspaceContextPath(workspaceSlug, { factory, after: query.after })}
      >
        Back to first repository choices
      </ButtonLink>
    </div>
  ) : null;

  if (!data.items.length) {
    if (query.after)
      return (
        <ContentSection
          description={description}
          headingId="context-sources-heading"
          id="context-sources"
          title="Sources"
        >
          <EmptyState
            action={
              <ButtonLink
                className="ui-button"
                href={workspaceContextPath(workspaceSlug, {
                  factory,
                  grantAfter: query.grantAfter,
                  repoAfter: query.repoAfter,
                })}
              >
                Back to first page
              </ButtonLink>
            }
            illustration="page-end"
            title="No more sources"
          />
        </ContentSection>
      );
    return (
      <ContentSection
        description={description}
        headingId="context-sources-heading"
        id="context-sources"
        title="Sources"
      >
        {canAdd ? (
          <EmptyState
            description="Add a Markdown or text file from a repository this factory can read."
            illustration="blueprint"
            title="No context sources yet"
          >
            <div className="scroll-mt-24 p-4 sm:p-5" id="add-context-source" tabIndex={-1}>
              {addForm()}
            </div>
          </EmptyState>
        ) : noChoices || !canChange ? (
          <EmptyState title="No context sources yet">
            {noChoices ? <div className="p-4 sm:p-5">{noChoices}</div> : null}
          </EmptyState>
        ) : (
          <EmptyState
            action={
              <>
                <ButtonLink
                  className="ui-button ui-button-primary"
                  href={accessPath(workspaceSlug, factory)}
                >
                  Open Access
                </ButtonLink>
                {scope.isOperator && (
                  <ButtonLink className="ui-button" href={githubSettingsPath(workspaceSlug)}>
                    GitHub settings
                  </ButtonLink>
                )}
              </>
            }
            description={
              scope.isOperator
                ? "This factory can’t read any repository yet. In Access, approve an execution grant that lists the repository under Read-only repositories, then add the file here."
                : "This factory can’t read any repository yet. In Access, check that an execution grant lists the repository under Read-only repositories. Ask a workspace owner or admin to fix the GitHub connection if needed."
            }
            id="add-context-source"
            illustration="blueprint"
            title="No context sources yet"
          />
        )}
      </ContentSection>
    );
  }

  const footer =
    data.nextSource || (canChange && !canAdd) ? (
      <>
        {canChange && !canAdd
          ? (noChoices ?? (
              <BlockedNote href={accessPath(workspaceSlug, factory)} linkLabel="Open Access">
                To add a source, an execution grant must list its repository as read-only.
              </BlockedNote>
            ))
          : null}
        {data.nextSource && (
          <ButtonLink
            className="ui-button"
            href={workspaceContextPath(workspaceSlug, {
              factory,
              ...sourcePage,
              after: data.nextSource,
            })}
          >
            More sources
          </ButtonLink>
        )}
      </>
    ) : undefined;

  return (
    <ContextSourcesSection
      defaultOpen={Boolean(query.grantAfter)}
      description={description}
      footer={footer}
      registration={canAdd ? registration : undefined}
    >
      {data.items.map((item) => {
        const status = sourceStatus(item.status, data.access[item.id]);
        const [value, label] = sourceStatuses[status];
        const repository = data.repositoryNames[item.id] ?? "Repository unavailable";
        const pin = data.publishedDocuments?.find(({ sourceId }) => sourceId === item.id);
        const pinnedAtCurrent = Boolean(pin && pin.revisionId === item.current_revision_id);
        const access = data.access[item.id];
        const sourceHref = workspaceContextPath(workspaceSlug, {
          factory,
          ...sourcePage,
          source: item.id,
        });
        const canPin =
          canChange &&
          scope.isOperator &&
          status === "synced" &&
          Boolean(item.current_revision_id) &&
          !pinnedAtCurrent;
        const pinState = pinStatusUnavailable
          ? "Pin status unavailable"
          : pinnedAtCurrent
            ? `Pinned in ${inRelease(data.releaseNumber)}`
            : pin
              ? `${releaseName(data.releaseNumber)} pins a different revision`
              : "Not pinned";
        const syncedAt = item.last_successful_sync_at;
        const nextStep = !canChange ? null : status === "access_revoked" ? (
          <ButtonLink
            className="ui-button"
            href={accessPath(workspaceSlug, factory, item.grant_id)}
          >
            Review execution grant
          </ButtonLink>
        ) : (status === "pending" || status === "stale") &&
          (access === "available" || access === "unavailable") ? (
          <ContextSyncAction
            canSync
            currentRevisionId={item.current_revision_id}
            pinnedRevisionId={pin?.revisionId}
            placement="row"
            scope={actionScope}
            sourceId={item.id}
          />
        ) : canPin && item.current_revision_id ? (
          <ButtonLink
            className="ui-button"
            href={factoryContextPinHref(workspaceSlug, factory, {
              sourceId: item.id,
              revisionId: item.current_revision_id,
            })}
          >
            Pin current revision
          </ButtonLink>
        ) : status === "synced" && (pinnedAtCurrent || scope.isOperator) ? null : (
          <ButtonLink className="ui-button" href={sourceHref}>
            Open source
          </ButtonLink>
        );
        return (
          <ListRow
            details={[
              <>
                {repository} ·{" "}
                {syncedAt ? (
                  <>
                    {status === "synced" ? "Synced" : "Last synced"}{" "}
                    <TimeDisplay initialNow={now} value={syncedAt} />
                  </>
                ) : (
                  "Never synced"
                )}{" "}
                ·{" "}
                <span
                  className={
                    canPin || (pin && !pinnedAtCurrent) ? "font-medium text-foreground" : undefined
                  }
                >
                  {pinState}
                </span>
              </>,
            ]}
            href={sourceHref}
            key={item.id}
            name={
              <>
                <span className="font-mono text-sm font-medium">{item.file_path}</span>{" "}
                <span className="sr-only">— {repository}</span>
              </>
            }
            status={<Status label={label} value={value} />}
            trailing={nextStep}
          />
        );
      })}
    </ContextSourcesSection>
  );
}

function ContextSourceSteps({
  scope,
  data,
  query,
  source,
  sourcePage,
}: {
  scope: ViewScope;
  data: ContextData;
  query: Parameters<typeof loadContextPage>[1];
  source: NonNullable<ContextData["source"]>;
  sourcePage: SourcePage;
}) {
  const { workspaceSlug } = scope;
  const factory = scope.factory.id;
  const canChange = scope.factory.status === "active";
  const actionScope = actionScopeOf(scope);
  const now = new Date().toISOString();
  const revision = data.revision;
  const access = data.access[source.id];
  const publishedPin = data.publishedDocuments?.find(({ sourceId }) => sourceId === source.id);
  const pinStatusUnavailable = data.publishedDocuments === undefined;
  const status = sourceStatus(source.status, access);
  const [sourceValue, sourceLabel] = sourceStatuses[status];
  const accessLost =
    canChange && (status === "access_revoked" || source.status === "access_revoked");
  // The grant's details did not load, but nothing says access was lost: point at Access without the highlight.
  const grantUnknown = canChange && !accessLost && !data.sourceGrant;
  const canPropose =
    canChange &&
    (source.status === "synced" || source.status === "stale") &&
    access === "available" &&
    revision?.source_id === source.id &&
    !revision.content_purged_at;
  const canSync = access === "available" || access === "unavailable";
  const selectedIsCurrent = Boolean(revision && revision.id === source.current_revision_id);
  const selectedIsPinned = Boolean(revision && revision.id === publishedPin?.revisionId);
  // One highlighted button, chosen by what the source needs next.
  const pinPrimary = !accessLost && canPropose && scope.isOperator && !selectedIsPinned;
  const syncPrimary = !accessLost && !source.current_revision_id;
  const revisionPath = (revisionId: string, before?: string) =>
    workspaceContextPath(workspaceSlug, {
      factory,
      ...sourcePage,
      source: source.id,
      revision: revisionId,
      before,
    });
  const pinLabel = "Pin this revision in Runtime & Releases";
  const releaseNumber = data.releaseNumber;
  // A selected revision outside this page of history still gets a row, so the pin acts on
  // something visible. It goes in its place in the newest-first order.
  const rows =
    revision && !data.history.some(({ id }) => id === revision.id)
      ? [...data.history, revision].sort(
          (a, b) =>
            Date.parse(b.created_at) - Date.parse(a.created_at) ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        )
      : data.history;

  return (
    <>
      <ContentSection
        description="Sync saves the file’s newest commit as a revision. The release stays the same."
        headingId={`${SYNC_STEP}-heading`}
        id={SYNC_STEP}
        number={1}
        title="Sync"
      >
        <div className="ui-sheet min-w-0 divide-y divide-border">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4 sm:p-5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              <Status label={sourceLabel} value={sourceValue} />
              <span className="type-secondary text-muted">
                {source.last_successful_sync_at ? (
                  <>
                    Last synced{" "}
                    <TimeDisplay initialNow={now} value={source.last_successful_sync_at} />
                  </>
                ) : (
                  "Never synced"
                )}
              </span>
            </div>
            {canChange && source.status !== "deleted" && (
              <ContextSyncAction
                canSync={canSync}
                currentRevisionId={source.current_revision_id}
                key={source.id}
                pinnedRevisionId={publishedPin?.revisionId}
                placement="page"
                primary={syncPrimary}
                selectedIsCurrent={!query.revision || selectedIsCurrent}
                scope={actionScope}
                sourceId={source.id}
              />
            )}
          </div>
          <div className="p-4 sm:p-5">
            <MetadataList>
              <MetadataItem
                label="Execution grant"
                value={
                  data.sourceGrant ? (
                    <Link
                      className="[overflow-wrap:anywhere] underline underline-offset-4"
                      href={accessPath(workspaceSlug, factory, source.grant_id)}
                    >
                      {data.sourceGrant.principalName} · Grant v{source.grant_version}
                      {data.sourceGrant.published ? " · Used by release" : ""}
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
          </div>
          {canChange && (accessLost || grantUnknown || status !== "synced") ? (
            <div className="space-y-3 p-4 sm:p-5">
              {grantUnknown ? (
                <p className="type-secondary max-w-[65ch] text-muted">
                  Couldn’t load this source’s execution grant.{" "}
                  <Link
                    className="text-accent underline underline-offset-2"
                    href={accessPath(workspaceSlug, factory, source.grant_id)}
                  >
                    Check it in Access
                  </Link>
                </p>
              ) : null}
              {accessLost ? (
                <>
                  <p className="type-secondary max-w-[65ch] text-muted">
                    {scope.isOperator
                      ? "Sync needs repository access. Check that GitHub is connected and this source’s execution grant still lists the repository as read-only."
                      : "Sync needs repository access. Check this source’s execution grant in Access. Ask a workspace owner or admin to fix the GitHub connection if needed."}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <ButtonLink
                      className="ui-button ui-button-primary"
                      href={accessPath(workspaceSlug, factory, source.grant_id)}
                    >
                      Review execution grant
                    </ButtonLink>
                    {scope.isOperator && (
                      <ButtonLink className="ui-button" href={githubSettingsPath(workspaceSlug)}>
                        GitHub settings
                      </ButtonLink>
                    )}
                  </div>
                </>
              ) : status === "unverified" ? (
                <p className="type-secondary text-muted">
                  Reload this page before syncing or pinning a revision.
                </p>
              ) : status === "stale" ? (
                <p className="type-secondary text-muted">
                  The last verified revision is retained. Sync to check for a newer version.
                </p>
              ) : status === "upstream_deleted" ? (
                <p className="type-secondary text-muted">
                  Check the document path in the repository before syncing again.
                </p>
              ) : status === "unavailable" ? (
                <p className="type-secondary text-muted">
                  Check that the file is readable at this path, then sync again.
                </p>
              ) : status === "pending" ? (
                <p className="type-secondary text-muted">
                  Sync the source to save its first revision.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </ContentSection>

      <ContentSection
        description="Each sync that finds a change saves one. Newest first."
        headingId={`${REVISIONS_STEP}-heading`}
        id={REVISIONS_STEP}
        number={2}
        title="Revisions"
      >
        <div className="ui-sheet min-w-0 divide-y divide-border">
          {rows.length ? (
            <ul aria-label="Saved revisions" className="divide-y divide-border">
              {rows.map((item) => {
                const selected = revision?.id === item.id;
                const commit = item.upstream_revision.slice(0, 12);
                return (
                  <li
                    aria-current={selected ? "true" : undefined}
                    className={
                      selected
                        ? "flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 bg-control-hover px-4 py-3 sm:px-5"
                        : "flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-5"
                    }
                    key={item.id}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-medium text-foreground">
                          {commit}
                        </span>
                        {item.id === source.current_revision_id ? (
                          <span className="type-annotation rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
                            Current
                          </span>
                        ) : null}
                        {item.id === publishedPin?.revisionId ? (
                          <Status label={inReleaseLabel(releaseNumber)} value="healthy" />
                        ) : null}
                      </div>
                      <p className="type-secondary text-muted">
                        {item.content_purged_at ? (
                          "Saved text removed"
                        ) : (
                          <>
                            <TimeDisplay initialNow={now} value={item.created_at} /> ·{" "}
                            {revisionSize(item)}
                          </>
                        )}
                      </p>
                    </div>
                    {selected ? (
                      <p className="type-secondary shrink-0 font-medium text-foreground">
                        Selected
                      </p>
                    ) : item.content_purged_at ? null : (
                      <Link
                        aria-label={`Select revision ${commit}`}
                        className="type-secondary shrink-0 text-accent underline underline-offset-2"
                        href={revisionPath(item.id, query.before)}
                      >
                        Select
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState
              density="compact"
              description="Sync the source to save the first one."
              illustration="memory-notes"
              surface="embedded"
              title="No saved revisions"
            />
          )}
          {data.nextRevision && (
            <div className="px-4 py-3 sm:px-5">
              <ButtonLink
                className="ui-button"
                href={workspaceContextPath(workspaceSlug, {
                  factory,
                  ...sourcePage,
                  source: source.id,
                  revision: query.revision,
                  before: data.nextRevision,
                })}
              >
                Older revisions
              </ButtonLink>
            </div>
          )}
        </div>
      </ContentSection>

      <ContentSection
        description="New sessions read a source only once a release pins one of its revisions."
        headingId={`${PIN_STEP}-heading`}
        id={PIN_STEP}
        number={3}
        title="Pin in a release"
      >
        <div className="ui-sheet min-w-0 divide-y divide-border">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-6 gap-y-4 p-4 sm:p-5">
            <div className="min-w-0 max-w-[65ch] space-y-2">
              {revision ? (
                <>
                  <p className="type-secondary text-muted">
                    {selectedIsCurrent ? "Current revision" : "Older revision"} ·{" "}
                    <span className="font-mono text-foreground">
                      {revision.upstream_revision.slice(0, 12)}
                    </span>{" "}
                    · <TimeDisplay initialNow={now} value={revision.created_at} />
                  </p>
                  <p className="type-body font-medium">
                    {selectedIsPinned
                      ? `This exact revision is pinned in ${inRelease(releaseNumber)}.`
                      : pinStatusUnavailable
                        ? "Wallie could not verify the release’s pin for this revision."
                        : publishedPin
                          ? `${releaseName(releaseNumber)} pins a different revision of this source.`
                          : "This revision is not pinned in a release."}
                  </p>
                </>
              ) : query.revision ? (
                <p className="type-secondary text-muted">
                  The requested source revision is unavailable.
                </p>
              ) : null}
              {/* The release's pin stays visible even when the requested revision is missing. */}
              {publishedPin && !selectedIsPinned ? (
                <p className="type-secondary text-muted">
                  <Link
                    className="underline underline-offset-4"
                    href={revisionPath(publishedPin.revisionId)}
                  >
                    View pinned revision
                  </Link>
                  {data.pinnedRevision ? (
                    <>
                      {" "}
                      ·{" "}
                      <span className="font-mono">
                        {data.pinnedRevision.upstream_revision.slice(0, 12)}
                      </span>{" "}
                      · <TimeDisplay initialNow={now} value={data.pinnedRevision.created_at} />
                    </>
                  ) : null}
                </p>
              ) : null}
              {canChange &&
              !pinStatusUnavailable &&
              releaseNumber !== null &&
              data.sourceGrant &&
              !data.sourceGrant.published ? (
                <p className="type-secondary text-warning">
                  {releaseLabel(releaseNumber)} runs with a different execution grant. A pin works
                  only when the release uses this source’s grant.
                </p>
              ) : null}
              {!canChange ? null : canPropose ? (
                scope.isOperator ? (
                  <p className="type-secondary text-muted" id="context-pin-effect">
                    Opens Runtime &amp; Releases with this revision ready to add. Save the draft,
                    test it, then publish. To see what a run used, open Frozen inputs on that run.
                  </p>
                ) : (
                  <p className="type-secondary text-muted">
                    Ask a workspace owner or admin to pin this revision. Send them the{" "}
                    <Link className="underline underline-offset-4" href={revisionPath(revision.id)}>
                      exact revision link
                    </Link>
                    .
                  </p>
                )
              ) : accessLost ? (
                <BlockedNote href={`#${SYNC_STEP}`} linkLabel="Fix the grant in step 1">
                  Needs repository access.
                </BlockedNote>
              ) : !revision ? (
                <BlockedNote href={`#${SYNC_STEP}`} linkLabel="Sync the source in step 1">
                  Needs a saved revision.
                </BlockedNote>
              ) : revision.content_purged_at ? (
                <BlockedNote href={`#${REVISIONS_STEP}`} linkLabel="Select a retained revision">
                  This revision’s saved text was removed.
                </BlockedNote>
              ) : (
                <BlockedNote href={`#${SYNC_STEP}`} linkLabel="Check step 1">
                  This revision can’t be pinned until the source and its grant are available.
                </BlockedNote>
              )}
            </div>
            {canChange && scope.isOperator ? (
              canPropose ? (
                <ButtonLink
                  aria-describedby="context-pin-effect"
                  className={pinPrimary ? "ui-button ui-button-primary" : "ui-button"}
                  href={factoryContextPinHref(workspaceSlug, factory, {
                    sourceId: source.id,
                    revisionId: revision.id,
                  })}
                >
                  {pinLabel}
                </ButtonLink>
              ) : (
                <Button className="ui-button" disabled type="button">
                  {pinLabel}
                </Button>
              )
            ) : null}
          </div>
        </div>
      </ContentSection>

      {canChange && source.status !== "deleted" ? (
        <ContentSection
          description="Removing a source deletes its saved text. Future runs can’t read it."
          headingId="context-remove-heading"
          id="context-remove"
          title="Remove source"
        >
          <div className="ui-sheet flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 p-4 sm:p-5">
            <p className="type-secondary max-w-[65ch] text-muted">
              The repository file and past run records stay.
              {publishedPin ? " The release keeps its pin until you change it." : ""}
            </p>
            <ContextRemoveAction
              filePath={source.file_path}
              isPinned={Boolean(publishedPin)}
              key={source.id}
              repository={data.repositoryNames[source.id]}
              scope={actionScope}
              sourceId={source.id}
            />
          </div>
        </ContentSection>
      ) : null}
    </>
  );
}
