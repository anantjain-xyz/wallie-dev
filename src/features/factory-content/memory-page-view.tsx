import type { ReactNode } from "react";
import Form from "next/form";
import Link from "next/link";

import { MarkdownContent } from "@/components/shared/markdown-content";
import { renderMarkdown } from "@/components/shared/markdown-content.server";
import { TimeDisplay } from "@/components/shared/time-display";
import { BackLink } from "@/components/ui/back-link";
import { Button, ButtonLink } from "@/components/ui/button";
import { MetadataItem, MetadataList, PageContainer, PageHeader } from "@/components/ui/page-shell";
import {
  ContentSection,
  EmptyState,
  ListGroup,
  ListRow,
  ListSheet,
} from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import {
  MemoryEditScope,
  MemoryNoteEditor,
  MemoryProposalForm,
  MemoryReviewActions,
  RetryMemoryProposal,
} from "@/features/factory-content/content-actions";
import type {
  loadMemoryPage,
  MemoryEligibility,
  MemoryIdentity,
  MemoryRowDecision,
} from "@/features/factory-content/content-data";
import type { GovernanceScope } from "@/features/factory-governance/governance-data";
import { FACTORY_MEMORY_CONTEXT_LIMIT } from "@/lib/factory-memory/contracts";
import {
  workspaceMemoryPath,
  workspaceRunDetailPath,
  workspaceRunsPath,
  workspaceSessionDetailPath,
} from "@/lib/routes";

type MemoryData = Awaited<ReturnType<typeof loadMemoryPage>>;
type MemoryList = NonNullable<MemoryData["list"]>;
type MemoryListItem = MemoryList["items"][number];
type MemoryDetail = NonNullable<MemoryData["detail"]>;
type MemoryQuery = Parameters<typeof loadMemoryPage>[1];

const decisionLabels = {
  proposed: "Imported",
  corrected: "Edited",
  approved: "Approved",
  rejected: "Rejected",
  forgotten: "Forgotten",
};

function decisionLabel(action: string) {
  return decisionLabels[action as keyof typeof decisionLabels] ?? action;
}

const dayFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** A calendar day (UTC), for the short facts on rows. */
function Day({ value }: { value: string }) {
  return <time dateTime={value}>{dayFormat.format(new Date(value))}</time>;
}

function stageName(slug: string) {
  const words = slug.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A single-column list of facts for the narrow column beside the note. */
function Facts({ children }: { children: ReactNode }) {
  return <dl className="min-w-0 space-y-3 text-[13px]">{children}</dl>;
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{value}</dd>
    </div>
  );
}

/** One pill naming the note's effective state. */
function MemoryStatus({
  memory,
}: {
  memory: MemoryIdentity & { eligibility: MemoryEligibility; forgotten_at: string | null };
}) {
  const { eligibility } = memory;
  if (memory.forgotten_at)
    return <Status value="archived" label="Forgotten" description="The note text was removed." />;
  if (eligibility === "expired")
    return (
      <Status
        value="needs_attention"
        label="Expired"
        description="This note’s expiry has passed."
      />
    );
  if (eligibility === "note-unavailable")
    return (
      <Status
        value="needs_attention"
        label="Note unavailable"
        description="The note text is missing."
      />
    );
  if (memory.pending_revision_id)
    return (
      <Status value="awaiting_review" description="A new revision of this note needs review." />
    );
  if (memory.current_revision_id)
    return <Status value="approved" description="A manager approved this note." />;
  return (
    <Status value="canceled" label="Rejected" description="The latest revision was rejected." />
  );
}

function joinFacts(parts: readonly (ReactNode | null | false | undefined)[]) {
  return parts
    .filter((part) => part !== null && part !== false && part !== undefined)
    .map((part, index) => (
      <span key={index}>
        {index ? " · " : null}
        {part}
      </span>
    ));
}

function sourceFacts(item: MemoryListItem) {
  return [
    item.sourceSessionNumber !== null ? `Session #${item.sourceSessionNumber}` : null,
    item.sourceStage ? stageName(item.sourceStage) : null,
  ];
}

function byLine(decision: MemoryRowDecision | null, verb: string) {
  if (!decision) return null;
  return (
    <>
      {verb}
      {decision.actorName ? ` by ${decision.actorName}` : null} on{" "}
      <Day value={decision.createdAt} />
    </>
  );
}

/** The queue row's supporting line: where the note came from and what unblocks approval. */
function queueLine(item: MemoryListItem) {
  if (item.eligibility === "expired" && item.expiresAt)
    return joinFacts([
      ...sourceFacts(item),
      <>
        expired <Day value={item.expiresAt} />. Set a new expiry before approving.
      </>,
    ]);
  if (item.eligibility === "note-unavailable")
    return joinFacts([...sourceFacts(item), "the note text is missing. Add it before approving."]);
  return joinFacts([
    ...sourceFacts(item),
    byLine(item.decision, item.decision?.action === "corrected" ? "edited" : "imported"),
  ]);
}

/** The library row's supporting line: the note's source and why it is or isn't read. */
function libraryLine(item: MemoryListItem, list: MemoryList) {
  if (item.forgotten_at)
    return (
      <>
        Text removed <Day value={item.forgotten_at} />. Its source and decisions are kept.
      </>
    );
  if (!item.current_revision_id)
    return (
      <>
        {byLine(item.decision, "Rejected") ?? "Rejected"}. Edit it and send it for review again, or
        forget it.
      </>
    );
  const approved = byLine(item.decision, "approved");
  if (item.eligibility === "expired" && item.expiresAt)
    return (
      <>
        {byLine(item.decision, "Approved") ?? "Approved"} · expired <Day value={item.expiresAt} />.
        Set a new expiry to use it again.
      </>
    );
  if (item.eligibility === "note-unavailable")
    return "The note text is missing. Edit the note to restore it.";
  const source = sourceFacts(item);
  // Read, or not known (the read set couldn't be worked out): state only the facts.
  if (item.read !== false)
    return joinFacts([
      ...source,
      approved,
      item.expiresAt ? (
        <>
          expires <Day value={item.expiresAt} />
        </>
      ) : (
        "no expiry"
      ),
    ]);
  return joinFacts([
    ...source,
    approved,
    item.eligibility === "workspace-deleting"
      ? "not read while the workspace is scheduled for deletion"
      : list.readCount !== null && list.readCount >= list.readLimit
        ? `not read: ${list.readLimit} newer approved notes are read first`
        : "not read",
  ]);
}

function FirstRunSheet({ readLimit, runsPath }: { readLimit: number; runsPath: string }) {
  return (
    <EmptyState
      action={
        <ButtonLink className="ui-button ui-button-primary" href={runsPath}>
          Browse runs
        </ButtonLink>
      }
      description="Agents can propose a note when a run teaches them something worth keeping. New sessions read a note only after you approve it."
      headingAs="h2"
      id="memory-empty-heading"
      illustration="memory-notes"
      title="No notes yet"
    >
      <ol className="type-secondary max-w-[65ch] space-y-2 p-4 text-muted sm:p-5">
        {[
          <>
            Open a finished run that shows{" "}
            <span className="font-medium text-foreground">Review memory proposal</span>.
          </>,
          "Give the note a title and import it.",
          `Approve it here. New sessions read up to ${readLimit} approved notes.`,
        ].map((step, index) => (
          <li className="flex gap-2.5" key={index}>
            <span
              aria-hidden="true"
              className="w-4 shrink-0 text-end font-mono text-[13px] font-medium"
            >
              {index + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </EmptyState>
  );
}

/** A collapsed group of rows inside a `ListSheet`; `ListGroup` cannot collapse. */
function CollapsedListGroup({ children, label }: { children: ReactNode; label: string }) {
  return (
    <li>
      <details>
        <summary className="type-label cursor-pointer bg-control-hover px-4 py-2.5 focus-visible:-outline-offset-2! text-muted sm:px-5">
          {label}
        </summary>
        <ul className="divide-y divide-border border-t border-border">{children}</ul>
      </details>
    </li>
  );
}

export function MemoryPageView({
  scope,
  data,
  factorySelector,
  query,
}: {
  scope: Pick<GovernanceScope, "workspaceId" | "workspaceSlug" | "factory">;
  data: MemoryData | null;
  factorySelector?: ReactNode;
  query: MemoryQuery;
}) {
  const { workspaceSlug } = scope;
  const factoryQuery = { factory: scope.factory.id };
  const rootPath = workspaceMemoryPath(workspaceSlug, factoryQuery);
  const runsPath = workspaceRunsPath(workspaceSlug, factoryQuery);
  const listQuery = { q: query.q, after: query.after };
  const listPath = workspaceMemoryPath(workspaceSlug, { ...factoryQuery, ...listQuery });
  const notePath = (memory: string) =>
    workspaceMemoryPath(workspaceSlug, { ...factoryQuery, ...listQuery, memory });
  const actionScope = {
    workspaceSlug,
    workspaceId: scope.workspaceId,
    factoryId: scope.factory.id,
  };
  const canChange = scope.factory.status === "active";
  const now = data?.asOf ?? new Date().toISOString();
  const detail = data?.detail;
  const list = canChange ? data?.list : null;

  function decisionEvidence(decision: MemoryDetail["decisions"][number]) {
    return (
      <div className="min-w-0 space-y-2">
        <h4 className="type-label">{decisionLabel(decision.action)}</h4>
        <MetadataList>
          <MetadataItem
            label="Recorded by"
            value={detail?.actorNames[decision.actor_member_id] || "Member unavailable"}
          />
          <MetadataItem
            label="Recorded"
            value={<TimeDisplay value={decision.created_at} initialNow={now} />}
          />
        </MetadataList>
      </div>
    );
  }

  function renderDetail(detail: MemoryDetail) {
    const liveRevisionId = detail.memory.pending_revision_id ?? detail.memory.current_revision_id;
    const manageLabel = detail.memory.pending_revision_id
      ? "Open pending revision"
      : liveRevisionId
        ? "Open current revision"
        : "Manage this memory";
    const managePath = notePath(detail.memory.id);
    const canManage = Boolean(
      canChange &&
      detail.revision &&
      !detail.memory.forgotten_at &&
      !query.decision &&
      (liveRevisionId ? detail.revision.id === liveRevisionId : !query.revision && !query.before),
    );
    const canReview = Boolean(
      detail.memory.pending_revision_id &&
      detail.revision?.id === detail.memory.pending_revision_id,
    );
    const selectedExpired = Boolean(
      detail.revision?.expires_at && Date.parse(detail.revision.expires_at) <= Date.parse(now),
    );
    const approvalBlockedReason = !canReview
      ? undefined
      : selectedExpired
        ? "This revision expired. Use Edit note to save it with a future expiry or leave it blank."
        : !detail.body
          ? "The note text is missing. Add it and save the revision for review with Edit note."
          : undefined;
    const places = detail.readPlaces;
    // Places are counted when the page loads; other decisions can change them later.
    const approveEffect = !places
      ? `new sessions read it while it is among the ${FACTORY_MEMORY_CONTEXT_LIMIT} newest approved notes.`
      : places.ahead >= places.limit
        ? `new sessions wouldn’t read it yet. Right now ${places.ahead} newer approved notes fill all ${places.limit} places.`
        : places.count >= places.limit
          ? `new sessions would read it from their next run. Right now all ${places.limit} places are in use, so the oldest note read now would stop being read.`
          : `new sessions would read it from their next run. Right now ${places.count} of ${places.limit} places are in use.`;
    const withdrawn = Boolean(
      detail.revision?.supersedes_revision_id &&
      detail.decisions.some(
        ({ action, revision_id }) =>
          action === "approved" && revision_id === detail.revision?.supersedes_revision_id,
      ),
    );
    const { imported } = detail;
    const status = <MemoryStatus memory={{ ...detail.memory, eligibility: detail.eligibility }} />;
    const readNow = !places
      ? null
      : places.isRead
        ? "Read now"
        : detail.memory.current_revision_id
          ? "Not read"
          : "Not read until approved";
    const details = (
      <div className="min-w-0 space-y-4 border-t border-border p-4 sm:p-5 lg:border-l lg:border-t-0">
        <Facts>
          <Fact
            label={canManage ? "Status" : "Current status"}
            value={
              !canManage && selectedExpired && detail.revision?.id !== liveRevisionId ? (
                <span className="flex flex-wrap gap-2">
                  {status}
                  <Status
                    value="archived"
                    label="Expired"
                    description="This memory revision’s expiry has passed."
                  />
                </span>
              ) : (
                status
              )
            }
          />
          {readNow && <Fact label="New sessions" value={readNow} />}
          {detail.revision && (
            <Fact
              label="Expires"
              value={
                detail.revision.expires_at ? (
                  <TimeDisplay value={detail.revision.expires_at} initialNow={now} />
                ) : (
                  "Never"
                )
              }
            />
          )}
        </Facts>
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-foreground">Source</h3>
          <Facts>
            <Fact
              label="Source run"
              value={
                <Link
                  className="underline underline-offset-4"
                  href={workspaceRunDetailPath(workspaceSlug, detail.memory.source_run_id)}
                >
                  {detail.sourceSessionNumber !== null &&
                    `Session #${detail.sourceSessionNumber} · `}
                  Attempt {detail.memory.source_attempt_count}
                </Link>
              }
            />
            <Fact
              label="Source artifact"
              value={
                detail.sourceSessionNumber !== null && detail.sourceArtifactStage ? (
                  <Link
                    className="underline underline-offset-4"
                    href={workspaceSessionDetailPath(workspaceSlug, detail.sourceSessionNumber, {
                      artifactId: detail.memory.source_artifact_id,
                      artifactStage: detail.sourceArtifactStage,
                      artifactVersion: detail.memory.source_artifact_version,
                    })}
                  >
                    {stageName(detail.sourceArtifactStage)}
                    {" · Artifact v"}
                    {detail.memory.source_artifact_version}
                  </Link>
                ) : (
                  "Source session unavailable"
                )
              }
            />
            <Fact
              label="Imported"
              value={
                <>
                  <Day value={detail.memory.created_at} />
                  {imported && detail.actorNames[imported.actor_member_id]
                    ? ` by ${detail.actorNames[imported.actor_member_id]}`
                    : null}
                </>
              }
            />
          </Facts>
        </div>
      </div>
    );
    const note = detail.body ? (
      <div
        aria-label="Stored memory note"
        className="max-h-72 max-w-[72ch] overflow-auto [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-accent"
        role="region"
        tabIndex={0}
      >
        <MarkdownContent html={renderMarkdown(detail.body).bodyHtml} />
      </div>
    ) : (
      <p className="type-secondary text-muted">
        {detail.memory.forgotten_at
          ? "The note text was removed. Its source and decisions are kept."
          : "This revision’s note is unavailable."}
      </p>
    );
    const forgottenEvents = detail.decisions.filter(({ revision_id }) => revision_id === null);
    const editKey = `${detail.memory.current_revision_id}/${detail.memory.pending_revision_id}/${detail.revision?.id}`;
    return (
      <>
        <MemoryEditScope key={editKey}>
          <ContentSection
            description={
              detail.revision ? (
                <>
                  Revision {detail.revision.revision_number}
                  {canManage ? null : " · read-only"}
                </>
              ) : undefined
            }
            headingId="memory-note-heading"
            id="memory-note"
            title="Note"
          >
            <div
              aria-label={query.decision ? "Review decision" : "Selected memory revision"}
              className="ui-sheet min-w-0 divide-y divide-border"
              role="group"
            >
              {query.revision && !detail.revision ? (
                <div className="space-y-2 p-4 sm:p-5">
                  <p className="type-secondary text-muted">
                    The requested memory revision is unavailable. No changes can be made from this
                    view.
                  </p>
                  {canChange && !detail.memory.forgotten_at && (
                    <ButtonLink className="ui-button" href={managePath}>
                      {manageLabel}
                    </ButtonLink>
                  )}
                </div>
              ) : (
                <>
                  {query.decision && (
                    <div className="space-y-2 p-4 sm:p-5">
                      <h3 className="text-sm font-semibold text-foreground">Selected decision</h3>
                      {detail.requestedDecision ? (
                        decisionEvidence(detail.requestedDecision)
                      ) : (
                        <p className="type-secondary text-muted">
                          The requested decision is unavailable for this revision.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="min-w-0">
                    <MemoryNoteEditor
                      key={editKey}
                      scope={actionScope}
                      memory={detail.memory}
                      title={detail.memory.title}
                      body={liveRevisionId ? detail.body : null}
                      expiresAt={liveRevisionId ? (detail.revision?.expires_at ?? null) : null}
                      note={note}
                      details={details}
                      canEdit={canManage}
                      primaryEdit={Boolean(approvalBlockedReason)}
                      primarySave={!canReview}
                      emptyNotice={
                        liveRevisionId
                          ? undefined
                          : "There’s no current or pending revision. You can start a correction without copying the historical note."
                      }
                      listQuery={listQuery}
                    />
                  </div>
                  {!canManage && canChange && !detail.memory.forgotten_at && (
                    <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                      <p className="type-secondary text-muted">
                        {query.decision
                          ? "This review decision is read-only."
                          : "This historical revision is read-only."}
                      </p>
                      <ButtonLink className="ui-button" href={managePath}>
                        {manageLabel}
                      </ButtonLink>
                    </div>
                  )}
                </>
              )}
            </div>
          </ContentSection>
          {canManage && canReview && (
            <ContentSection
              description="New sessions read only approved notes."
              headingId="memory-decision-heading"
              id="memory-decision"
              title="Decision"
            >
              <div className="ui-sheet min-w-0">
                <MemoryReviewActions
                  scope={actionScope}
                  memory={detail.memory}
                  approveEffect={approveEffect}
                  rejectEffect="the note stays in the Library as Rejected and is never read. You can edit it and send it for review again."
                  withdrawnNote={
                    withdrawn
                      ? "The earlier approval was withdrawn when this edit was saved, so new sessions are not reading this note now."
                      : undefined
                  }
                  approvalBlockedReason={approvalBlockedReason}
                  listQuery={listQuery}
                />
              </div>
            </ContentSection>
          )}
        </MemoryEditScope>
        <ContentSection
          description="Each revision with the decisions recorded on it."
          headingId="memory-history-heading"
          id="memory-history"
          title="History"
        >
          <div className="ui-sheet min-w-0 divide-y divide-border">
            <ul className="divide-y divide-border">
              {forgottenEvents.map((event) => (
                <li className="space-y-1 px-4 py-3 sm:px-5" key={event.id}>
                  <p className="font-semibold text-foreground">Forgotten</p>
                  <p className="type-secondary text-muted">
                    {joinFacts([
                      <span key="name">
                        {detail.actorNames[event.actor_member_id] || "Member unavailable"}
                      </span>,
                      <Day key="day" value={event.created_at} />,
                    ])}
                  </p>
                </li>
              ))}
              {detail.history.map((revision) => {
                const viewing = detail.revision?.id === revision.id;
                const revisionDecisions = detail.decisions.filter(
                  ({ revision_id }) => revision_id === revision.id,
                );
                return (
                  <li className="space-y-1.5 px-4 py-3 sm:px-5" key={revision.id}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        className="font-semibold text-foreground hover:text-accent"
                        aria-current={viewing ? "true" : undefined}
                        href={workspaceMemoryPath(workspaceSlug, {
                          ...factoryQuery,
                          ...listQuery,
                          memory: detail.memory.id,
                          revision: revision.id,
                          before: query.before,
                        })}
                      >
                        Revision {revision.revision_number}
                      </Link>
                      {revision.id === detail.memory.pending_revision_id ? (
                        <Status
                          value="awaiting_review"
                          description="This memory revision needs manager review."
                        />
                      ) : revision.id === detail.memory.current_revision_id ? (
                        <Status
                          value="approved"
                          description="This is the current approved memory revision."
                        />
                      ) : (
                        <span className="type-annotation text-muted">Historical</span>
                      )}
                      {viewing && (
                        <span className="type-annotation rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
                          Viewing
                        </span>
                      )}
                    </div>
                    {revisionDecisions.length ? (
                      <ul className="space-y-0.5">
                        {revisionDecisions.map((decision) => (
                          <li className="type-secondary text-muted" key={decision.id}>
                            <Link
                              className="underline underline-offset-2"
                              href={workspaceMemoryPath(workspaceSlug, {
                                ...factoryQuery,
                                ...listQuery,
                                memory: detail.memory.id,
                                revision: revision.id,
                                decision: decision.id,
                                before: query.before,
                              })}
                            >
                              {decisionLabel(decision.action)}
                            </Link>
                            {" · "}
                            <span>
                              {detail.actorNames[decision.actor_member_id] || "Member unavailable"}
                            </span>
                            {" · "}
                            <Day value={decision.created_at} />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {!detail.history.length && (
              <p className="type-secondary p-4 text-muted sm:px-5">No revisions on this page.</p>
            )}
            {detail.nextRevision && (
              <div className="px-4 py-3 sm:px-5">
                <ButtonLink
                  className="ui-button"
                  href={workspaceMemoryPath(workspaceSlug, {
                    ...factoryQuery,
                    ...listQuery,
                    memory: detail.memory.id,
                    revision: query.revision,
                    decision: query.decision,
                    before: detail.nextRevision,
                  })}
                >
                  Older revisions
                </ButtonLink>
              </div>
            )}
          </div>
        </ContentSection>
      </>
    );
  }

  function renderList(list: MemoryList) {
    const importing = Boolean(
      query.proposal && query.version && list.proposalAvailability === "available",
    );
    const firstRun = !list.queue.length && !list.items.length && !query.q && !query.after;
    const live = list.items.filter(({ forgotten_at }) => !forgotten_at);
    const read = live.filter((item) => item.read === true);
    const notRead = live.filter((item) => item.read === false);
    const unchecked = live.filter((item) => item.read === null);
    const forgotten = list.items.filter(({ forgotten_at }) => forgotten_at);
    // Group sizes are exact only while the whole library fits on this page.
    const groupLabel = (label: string, size: number) =>
      query.after || list.nextMemory ? label : `${label} · ${size}`;
    const libraryRow = (item: MemoryListItem) => (
      <ListRow
        details={[libraryLine(item, list)]}
        href={notePath(item.id)}
        key={item.id}
        name={item.title ?? "Forgotten note"}
        status={<MemoryStatus memory={item} />}
      />
    );
    return (
      <section aria-label="Factory memory" className="min-w-0 space-y-10">
        {query.proposal && (
          <ContentSection
            description="Title the note, then import it. You approve it in a second step."
            headingId="memory-import-heading"
            id="memory-import"
            title="Import memory proposal"
          >
            {importing && query.version ? (
              <MemoryProposalForm
                scope={actionScope}
                artifactId={query.proposal}
                artifactVersion={query.version}
                listQuery={listQuery}
              />
            ) : (
              <div className="ui-sheet type-secondary space-y-3 p-4 text-muted sm:p-5">
                {list.proposalAvailability === "archived" ? (
                  <p>Proposals can’t be imported into an archived factory.</p>
                ) : list.proposalAvailability === "error" ? (
                  <>
                    <p>Couldn’t check this proposal.</p>
                    <RetryMemoryProposal />
                  </>
                ) : list.proposalAvailability === "access-required" ? (
                  <p>
                    Ask a workspace owner or admin for factory manager access.{" "}
                    <BackLink className="underline underline-offset-4" href={listPath}>
                      Back to memory
                    </BackLink>
                  </p>
                ) : (
                  <p>
                    This proposal can’t be imported here. Check Memory for an existing note.{" "}
                    <Link className="underline underline-offset-4" href={runsPath}>
                      Browse runs
                    </Link>
                  </p>
                )}
              </div>
            )}
          </ContentSection>
        )}
        {firstRun ? (
          query.proposal ? null : (
            <FirstRunSheet readLimit={list.readLimit} runsPath={runsPath} />
          )
        ) : (
          <>
            <ContentSection
              actions={
                <ButtonLink className="ui-button" href={runsPath}>
                  Browse runs
                </ButtonLink>
              }
              count={list.queueTotal ?? undefined}
              countTone={list.queueTotal ? "attention" : "neutral"}
              description="Notes imported from runs wait here until you approve or reject them."
              headingId="memory-review-heading"
              id="memory-review"
              title="Awaiting review"
            >
              {list.queue.length ? (
                <ListSheet
                  footer={
                    list.queueTotal !== null && list.queueTotal > list.queue.length ? (
                      <p className="type-secondary text-muted">
                        Showing the {list.queue.length} oldest of {list.queueTotal}.
                      </p>
                    ) : undefined
                  }
                >
                  {list.queue.map((item, index) => (
                    <ListRow
                      details={[queueLine(item)]}
                      href={notePath(item.id)}
                      key={item.id}
                      name={item.title ?? "Forgotten note"}
                      status={<MemoryStatus memory={item} />}
                      trailing={
                        <ButtonLink
                          aria-label={`Review ${item.title ?? "forgotten note"}`}
                          className={
                            index === 0 && !importing ? "ui-button ui-button-primary" : "ui-button"
                          }
                          href={notePath(item.id)}
                        >
                          Review
                        </ButtonLink>
                      }
                    />
                  ))}
                </ListSheet>
              ) : (
                <EmptyState
                  density="compact"
                  description="Approved and rejected proposals will show up here for a final look."
                  illustration="memory-notes"
                  title="Nothing to review."
                />
              )}
            </ContentSection>
            <ContentSection
              description={`New sessions read up to ${list.readLimit} approved notes, newest first.`}
              headingId="memory-library-heading"
              id="memory-library"
              title="Library"
            >
              <ListSheet
                header={
                  <Form
                    action={workspaceMemoryPath(workspaceSlug)}
                    className="flex flex-wrap items-end gap-2"
                    role="search"
                  >
                    <input type="hidden" name="factory" value={scope.factory.id} />
                    <label className="block min-w-0 grow space-y-1.5 sm:max-w-sm">
                      <span className="type-label">Search memory titles</span>
                      <input
                        autoComplete="off"
                        className="ui-input w-full"
                        defaultValue={query.q ?? ""}
                        key={query.q ?? ""}
                        maxLength={120}
                        name="q"
                        type="search"
                      />
                    </label>
                    <Button className="ui-button" type="submit">
                      Search
                    </Button>
                    {query.q && (
                      <ButtonLink className="ui-button" href={rootPath}>
                        Clear search
                      </ButtonLink>
                    )}
                  </Form>
                }
                footer={
                  list.nextMemory ? (
                    <ButtonLink
                      className="ui-button"
                      href={workspaceMemoryPath(workspaceSlug, {
                        ...factoryQuery,
                        q: query.q,
                        after: list.nextMemory,
                      })}
                    >
                      Older notes
                    </ButtonLink>
                  ) : undefined
                }
              >
                {list.items.length ? (
                  <>
                    {list.readCount === null ? (
                      <li className="px-4 py-3 sm:px-5">
                        <p className="type-secondary text-warning">
                          Couldn’t check which notes new sessions read. Reload to try again.
                        </p>
                      </li>
                    ) : null}
                    {unchecked.length ? (
                      <ListGroup label={groupLabel("Approved and rejected", unchecked.length)}>
                        {unchecked.map(libraryRow)}
                      </ListGroup>
                    ) : null}
                    {read.length ? (
                      <ListGroup
                        label={`Read by new sessions · ${list.readCount} of ${list.readLimit}`}
                      >
                        {read.map(libraryRow)}
                      </ListGroup>
                    ) : null}
                    {notRead.length ? (
                      <ListGroup label={groupLabel("Not read", notRead.length)}>
                        {notRead.map(libraryRow)}
                      </ListGroup>
                    ) : null}
                    {forgotten.length ? (
                      <CollapsedListGroup label={groupLabel("Forgotten", forgotten.length)}>
                        {forgotten.map(libraryRow)}
                      </CollapsedListGroup>
                    ) : null}
                  </>
                ) : (
                  <li>
                    <EmptyState
                      action={
                        query.after ? (
                          <ButtonLink
                            className="ui-button"
                            href={workspaceMemoryPath(workspaceSlug, {
                              ...factoryQuery,
                              q: query.q,
                            })}
                          >
                            Back to first page
                          </ButtonLink>
                        ) : undefined
                      }
                      density="compact"
                      description={
                        query.q || query.after
                          ? undefined
                          : "Approved and rejected notes appear here."
                      }
                      illustration={
                        query.after ? "page-end" : query.q ? "search-empty" : "memory-notes"
                      }
                      surface="embedded"
                      title={
                        query.after
                          ? "No more notes"
                          : query.q
                            ? "No matching notes"
                            : "No notes in the library yet"
                      }
                    />
                  </li>
                )}
              </ListSheet>
            </ContentSection>
          </>
        )}
      </section>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        actions={detail ? undefined : factorySelector}
        actionsRightOnDesktop
        title={detail ? (detail.memory.title ?? "Forgotten note") : "Memory"}
        eyebrow={
          canChange && detail ? <BackLink href={listPath}>Back to memory</BackLink> : undefined
        }
        eyebrowAsPlain
        description={
          factorySelector
            ? detail
              ? undefined
              : "Notes learned from past runs. New sessions read the ones you approve."
            : scope.factory.status === "archived"
              ? `${scope.factory.name} · Archived`
              : scope.factory.name
        }
      />
      <div className="min-w-0 space-y-10">
        {!canChange && (
          <section aria-labelledby="memory-archived" className="ui-sheet space-y-2 p-4 sm:p-5">
            <h2 className="type-label" id="memory-archived">
              Archived factory · read-only
            </h2>
            <p className="type-secondary text-muted">
              You’re viewing a retained record. Changes are unavailable here.
            </p>
          </section>
        )}
        {!detail && !list ? (
          <div className="ui-sheet space-y-3 p-4 sm:p-5">
            <p className="type-secondary text-muted">The requested memory is unavailable.</p>
            <BackLink className="ui-button" href={listPath}>
              Back to memory
            </BackLink>
          </div>
        ) : detail ? (
          renderDetail(detail)
        ) : (
          list && renderList(list)
        )}
      </div>
    </PageContainer>
  );
}
