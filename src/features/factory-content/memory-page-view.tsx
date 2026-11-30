import type { ReactNode } from "react";
import Form from "next/form";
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
import { Status } from "@/components/ui/status";
import {
  MemoryProposalForm,
  MemoryRevisionActions,
  RetryMemoryProposal,
} from "@/features/factory-content/content-actions";
import type {
  loadMemoryPage,
  MemoryEligibility,
  MemoryIdentity,
} from "@/features/factory-content/content-data";
import type { GovernanceScope } from "@/features/factory-governance/governance-data";
import {
  workspaceMemoryPath,
  workspaceRunDetailPath,
  workspaceRunsPath,
  workspaceSessionDetailPath,
} from "@/lib/routes";

function digest(value: string) {
  return <span className="[overflow-wrap:anywhere]">{value}</span>;
}

const decisionLabels = {
  proposed: "Proposed",
  corrected: "Corrected",
  approved: "Approved",
  rejected: "Rejected",
  forgotten: "Forgotten",
};

const eligibilityLabels: Record<MemoryEligibility, string> = {
  eligible: "Eligible for future runs",
  archived: "Factory archived",
  "workspace-deleting": "Workspace scheduled for deletion",
  forgotten: "Note removed",
  "awaiting-review": "Awaiting review",
  "no-approval": "No approved revision",
  expired: "Expired",
  "note-unavailable": "Note unavailable",
};

function MemoryStatus({
  memory,
  showEligibilityLabel,
}: {
  memory: MemoryIdentity & { eligibility: MemoryEligibility; forgotten_at: string | null };
  showEligibilityLabel?: boolean;
}) {
  const { eligibility } = memory;
  const sameStatus = eligibility === "awaiting-review" || eligibility === "no-approval";
  const status = memory.forgotten_at ? (
    <Status value="archived" label="Forgotten" description="The stored memory note was removed." />
  ) : memory.current_revision_id ? (
    <Status value="approved" description="A manager approved the current memory revision." />
  ) : memory.pending_revision_id ? (
    <Status value="awaiting_review" description="A new memory revision needs manager review." />
  ) : (
    <Status value="not_started" label="No approved revision" />
  );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {showEligibilityLabel ? (
        <span className="type-secondary text-muted">
          Future run eligibility: {sameStatus ? status : eligibilityLabels[eligibility]}
        </span>
      ) : null}
      {(!showEligibilityLabel || !sameStatus) && status}
      {!showEligibilityLabel && !sameStatus && (
        <span className="type-secondary text-muted">{eligibilityLabels[eligibility]}</span>
      )}
    </div>
  );
}

export function MemoryPageView({
  scope,
  data,
  factorySelector,
  query,
}: {
  scope: Pick<GovernanceScope, "workspaceId" | "workspaceSlug" | "factory">;
  data: Awaited<ReturnType<typeof loadMemoryPage>> | null;
  factorySelector?: ReactNode;
  query: Parameters<typeof loadMemoryPage>[1];
}) {
  const { workspaceSlug } = scope;
  const factoryQuery = { factory: scope.factory.id };
  const rootPath = workspaceMemoryPath(workspaceSlug, factoryQuery);
  const listQuery = { q: query.q, after: query.after };
  const listPath = workspaceMemoryPath(workspaceSlug, { ...factoryQuery, ...listQuery });
  const actionScope = {
    workspaceSlug,
    workspaceId: scope.workspaceId,
    factoryId: scope.factory.id,
  };
  const canChange = scope.factory.status === "active";
  const now = data?.asOf ?? new Date().toISOString();
  const detail = data?.detail;
  const liveRevisionId = detail?.memory.pending_revision_id ?? detail?.memory.current_revision_id;
  const manageLabel = detail?.memory.pending_revision_id
    ? "Open pending revision"
    : liveRevisionId
      ? "Open current revision"
      : "Manage this memory";
  const managePath = detail
    ? workspaceMemoryPath(workspaceSlug, {
        ...factoryQuery,
        ...listQuery,
        memory: detail.memory.id,
      })
    : rootPath;
  const canManage =
    canChange &&
    detail?.revision &&
    !detail.memory.forgotten_at &&
    !query.decision &&
    (liveRevisionId ? detail.revision.id === liveRevisionId : !query.revision && !query.before);
  const canReview = Boolean(
    detail?.memory.pending_revision_id && detail.revision?.id === detail.memory.pending_revision_id,
  );
  const selectedExpired = Boolean(
    detail?.revision?.expires_at && Date.parse(detail.revision.expires_at) <= Date.parse(now),
  );
  const approvalBlockedReason = !canReview
    ? undefined
    : selectedExpired
      ? "This revision expired. Save a new revision with a future expiry or leave it blank."
      : !detail?.body
        ? "The note is unavailable. Add it and save the revision for review."
        : undefined;
  const list = canChange ? data?.list : null;
  const browseRuns = (
    <Link
      className="underline underline-offset-4"
      href={workspaceRunsPath(workspaceSlug, factoryQuery)}
    >
      Browse runs
    </Link>
  );

  function decisionEvidence(
    decision: NonNullable<NonNullable<typeof detail>["requestedDecision"]>,
  ) {
    return (
      <div className="min-w-0 space-y-2">
        <h3 className="type-label">
          {decisionLabels[decision.action as keyof typeof decisionLabels] ?? decision.action}
        </h3>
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
        <details>
          <summary className="type-secondary w-fit cursor-pointer rounded-sm text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent">
            Technical details
          </summary>
          <MetadataList className="mt-2">
            <MetadataItem label="Decision ID" value={digest(decision.id)} monospace />
            <MetadataItem label="Member ID" value={digest(decision.actor_member_id)} monospace />
          </MetadataList>
        </details>
      </div>
    );
  }
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-6 sm:mb-7"
        title={detail ? (detail.memory.title ?? "Forgotten memory") : "Memory"}
        eyebrow={
          canChange && detail ? <BackLink href={listPath}>Back to memory</BackLink> : undefined
        }
        eyebrowAsPlain
        description={
          factorySelector
            ? detail
              ? undefined
              : "Curated team notes learned from past runs and reviewed before applying to future sessions."
            : scope.factory.status === "archived"
              ? `${scope.factory.name} · Archived`
              : scope.factory.name
        }
      />
      <div className="space-y-8">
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
          <>
            <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
              <section
                aria-label={query.decision ? "Review decision" : "Selected memory revision"}
                className="ui-sheet min-w-0"
              >
                {query.revision && !detail.revision && (
                  <div className="space-y-2 p-4 sm:p-5">
                    <p className="type-secondary text-muted">
                      The requested memory revision is unavailable. No changes can be made from this
                      view.
                    </p>
                    {canChange && !detail.memory.forgotten_at && (
                      <Link className="ui-button" href={managePath}>
                        {manageLabel}
                      </Link>
                    )}
                  </div>
                )}
                {detail.revision && (
                  <div className="space-y-4 p-4 sm:p-5">
                    {query.decision && (
                      <div className="space-y-2 border-b border-border pb-4">
                        <h2 className="type-section-title">Selected decision</h2>
                        {detail.requestedDecision ? (
                          decisionEvidence(detail.requestedDecision)
                        ) : (
                          <p className="type-secondary text-muted">
                            The requested decision is unavailable for this revision.
                          </p>
                        )}
                      </div>
                    )}
                    <div className="space-y-1">
                      {query.decision ? (
                        <h3 className="type-section-title">
                          Revision {detail.revision.revision_number}
                        </h3>
                      ) : (
                        <h2 className="type-section-title">
                          Memory note{" "}
                          <span className="type-secondary font-normal text-muted">
                            · Revision {detail.revision.revision_number}
                          </span>
                        </h2>
                      )}
                      {canManage ? (
                        <MemoryStatus
                          memory={{ ...detail.memory, eligibility: detail.eligibility }}
                          showEligibilityLabel
                        />
                      ) : selectedExpired ? (
                        <Status
                          value="archived"
                          label="Expired"
                          description="This memory revision’s expiry has passed."
                        />
                      ) : null}
                      <p className="type-secondary text-muted">
                        Expires{" "}
                        {detail.revision.expires_at ? (
                          <TimeDisplay value={detail.revision.expires_at} initialNow={now} />
                        ) : (
                          "Never"
                        )}
                      </p>
                    </div>
                    {detail.body ? (
                      <pre
                        aria-label="Stored memory note"
                        className="max-h-72 max-w-[72ch] overflow-auto whitespace-pre-wrap font-sans text-[0.9375rem] leading-6 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-accent"
                        role="region"
                        tabIndex={0}
                      >
                        {detail.body}
                      </pre>
                    ) : (
                      <p className="type-secondary text-muted">
                        {detail.memory.forgotten_at
                          ? "The stored note was removed. Its provenance remains available."
                          : "This revision’s note is unavailable."}
                      </p>
                    )}
                    {!canManage && canChange && !detail.memory.forgotten_at && (
                      <div className="space-y-2 border-t border-border pt-3">
                        <p className="type-secondary text-muted">
                          {query.decision
                            ? "This review decision is read-only."
                            : "This historical revision is read-only."}
                        </p>
                        <Link className="ui-button" href={managePath}>
                          {manageLabel}
                        </Link>
                      </div>
                    )}
                  </div>
                )}
                {canManage && (
                  <div className="border-t border-border p-4 sm:p-5">
                    {!liveRevisionId && (
                      <p className="type-secondary mb-3 text-muted">
                        There’s no current or pending revision. You can start a correction without
                        copying the historical note.
                      </p>
                    )}
                    <MemoryRevisionActions
                      key={`${detail.memory.current_revision_id}/${detail.memory.pending_revision_id}/${detail.revision?.id}`}
                      scope={actionScope}
                      memory={detail.memory}
                      title={detail.memory.title}
                      body={liveRevisionId ? detail.body : null}
                      expiresAt={liveRevisionId ? (detail.revision?.expires_at ?? null) : null}
                      canReview={canReview}
                      approvalBlockedReason={approvalBlockedReason}
                      listQuery={listQuery}
                    />
                  </div>
                )}
              </section>
              <section
                aria-labelledby="memory-source-evidence"
                className="min-w-0 space-y-3 lg:px-3 lg:py-4"
              >
                <h2 id="memory-source-evidence" className="type-section-title">
                  Source evidence
                </h2>
                {!canManage && (
                  <div className="space-y-1">
                    <h3 className="type-label">Current memory status</h3>
                    <MemoryStatus
                      memory={{ ...detail.memory, eligibility: detail.eligibility }}
                      showEligibilityLabel
                    />
                  </div>
                )}
                <MetadataList className="sm:grid-cols-1">
                  <MetadataItem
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
                  <MetadataItem
                    label="Source artifact"
                    value={
                      detail.sourceSessionNumber !== null && detail.sourceArtifactStage ? (
                        <Link
                          className="underline underline-offset-4"
                          href={workspaceSessionDetailPath(
                            workspaceSlug,
                            detail.sourceSessionNumber,
                            {
                              artifactId: detail.memory.source_artifact_id,
                              artifactStage: detail.sourceArtifactStage,
                              artifactVersion: detail.memory.source_artifact_version,
                            },
                          )}
                        >
                          <span className="capitalize">
                            {detail.sourceArtifactStage.replaceAll("-", " ")}
                          </span>
                          {" · Artifact v"}
                          {detail.memory.source_artifact_version}
                        </Link>
                      ) : (
                        "Source session unavailable"
                      )
                    }
                  />
                  {detail.revision && (
                    <MetadataItem
                      label="Created"
                      value={<TimeDisplay value={detail.revision.created_at} initialNow={now} />}
                    />
                  )}
                </MetadataList>
                <details>
                  <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
                    Technical details
                  </summary>
                  <MetadataList className="sm:grid-cols-1">
                    <MetadataItem
                      label="Source commit"
                      value={digest(detail.memory.source_commit_sha)}
                      monospace
                    />
                    <MetadataItem
                      label="Source artifact digest"
                      value={digest(detail.memory.source_content_sha256)}
                      monospace
                    />
                    {detail.revision && (
                      <>
                        <MetadataItem
                          label="Revision ID"
                          value={digest(detail.revision.id)}
                          monospace
                        />
                        <MetadataItem
                          label="Content digest"
                          value={digest(detail.revision.content_sha256)}
                          monospace
                        />
                      </>
                    )}
                  </MetadataList>
                </details>
              </section>
            </div>
            <PageSection title="Revision history">
              <div className="ui-sheet min-w-0 divide-y divide-border">
                {detail.history.length ? (
                  <ul className="divide-y divide-border">
                    {detail.history.map((revision) => (
                      <li
                        className="flex flex-wrap justify-between gap-3 px-4 py-3 sm:px-5"
                        key={revision.id}
                      >
                        <Link
                          className="underline underline-offset-4"
                          aria-current={detail.revision?.id === revision.id ? "true" : undefined}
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
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="type-secondary p-4 text-muted">No revisions on this page.</p>
                )}
                {detail.nextRevision && (
                  <div className="p-4">
                    <Link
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
                    </Link>
                  </div>
                )}
              </div>
            </PageSection>
            {detail.revision &&
              (!detail.requestedDecision ||
                detail.decisions.some(({ id }) => id !== detail.requestedDecision?.id)) && (
                <PageSection title="Review decisions">
                  <div className="ui-sheet min-w-0 divide-y divide-border">
                    {detail.decisions
                      .filter(({ id }) => id !== detail.requestedDecision?.id)
                      .map((decision) => (
                        <div className="p-4 sm:p-5" key={decision.id}>
                          {decisionEvidence(decision)}
                        </div>
                      ))}
                    {!detail.decisions.length && !detail.requestedDecision && (
                      <p className="type-secondary p-4 text-muted">
                        No decisions recorded for this revision.
                      </p>
                    )}
                  </div>
                </PageSection>
              )}
          </>
        ) : (
          list && (
            <>
              {query.proposal && (
                <PageSection title="Import memory proposal">
                  {list.proposalAvailability === "available" && query.version ? (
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
                          {browseRuns}
                        </p>
                      )}
                    </div>
                  )}
                </PageSection>
              )}
              <section
                aria-label="Factory memory"
                className="ui-sheet min-w-0 divide-y divide-border"
              >
                <div className="space-y-2 p-4 sm:p-5">
                  <Form
                    action={workspaceMemoryPath(workspaceSlug)}
                    className="flex flex-wrap items-end gap-2"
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
                    <button className="ui-button" type="submit">
                      Search
                    </button>
                    {query.q && (
                      <Link className="ui-button" href={rootPath}>
                        Clear search
                      </Link>
                    )}
                  </Form>
                </div>
                {list.items.length ? (
                  [
                    {
                      label: "Awaiting review",
                      items: list.items.filter(
                        ({ pending_revision_id }) => pending_revision_id !== null,
                      ),
                    },
                    {
                      label: "Other memories",
                      items: list.items.filter(
                        ({ pending_revision_id }) => pending_revision_id === null,
                      ),
                    },
                  ].map(({ label, items }) =>
                    items.length ? (
                      <section key={label} aria-label={label}>
                        <h2
                          className={
                            label === "Awaiting review"
                              ? "type-label bg-accent-soft px-4 py-2.5 text-accent sm:px-5"
                              : "type-label bg-control-hover px-4 py-2.5 text-muted sm:px-5"
                          }
                        >
                          {label}
                        </h2>
                        <ul className="divide-y divide-border">
                          {items.map((item) => (
                            <li
                              className="flex min-w-0 flex-wrap justify-between gap-3 px-4 py-4 sm:px-5"
                              key={item.id}
                            >
                              <Link
                                className="min-w-0 font-semibold underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                                href={workspaceMemoryPath(workspaceSlug, {
                                  ...factoryQuery,
                                  ...listQuery,
                                  memory: item.id,
                                })}
                              >
                                {item.title ?? "Forgotten memory"}
                              </Link>
                              <MemoryStatus memory={item} />
                            </li>
                          ))}
                        </ul>{" "}
                      </section>
                    ) : null,
                  )
                ) : (
                  <div className="space-y-2 p-4 sm:p-5">
                    <h2 className="type-label">
                      {query.after
                        ? "No more memories"
                        : query.q
                          ? "No matching memories"
                          : "No memories in this factory yet"}
                    </h2>
                    {query.after ? (
                      <Link
                        className="ui-button"
                        href={workspaceMemoryPath(workspaceSlug, { ...factoryQuery, q: query.q })}
                      >
                        Back to first page
                      </Link>
                    ) : !query.q && !query.proposal ? (
                      <p className="type-secondary text-muted">
                        Open a run with a memory proposal to import it for review. {browseRuns}
                      </p>
                    ) : null}
                  </div>
                )}
                {list.nextMemory && (
                  <div className="p-4">
                    <Link
                      className="ui-button"
                      href={workspaceMemoryPath(workspaceSlug, {
                        ...factoryQuery,
                        q: query.q,
                        after: list.nextMemory,
                      })}
                    >
                      Older memories
                    </Link>
                  </div>
                )}
              </section>
            </>
          )
        )}
      </div>
    </PageContainer>
  );
}
