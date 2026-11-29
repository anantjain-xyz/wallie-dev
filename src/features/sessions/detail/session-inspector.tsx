"use client";

import Image from "next/image";
import Link from "next/link";
import { type ReactNode, useId, useState } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { TimeDisplay } from "@/components/shared/time-display";
import { WorkflowInspectionDisclosure } from "@/features/factory-workflows/workflow-inspection-disclosure";
import { SessionConnections } from "@/features/sessions/components/session-connections";
import type { SessionReviewSession } from "@/features/sessions/detail/data";
import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";
import { workspaceSessionDetailPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import { SessionConversationPanel, useSessionConversation } from "./session-conversation";

export const SESSION_CONTEXT_ID = "session-context";

export type SessionInspectorRepository = {
  defaultBranch: string | null;
  fullName: string;
  htmlUrl: string;
};

type SessionInspectorProps = {
  archiveActions?: ReactNode;
  creatorDisplayName: string | null;
  initialNow: string;
  repository: SessionInspectorRepository | null;
  returnTo?: string;
  session: SessionReviewSession;
  workspaceSlug?: string;
  workflowInspection?: { header: WorkflowInspectionHeader; workspaceSlug: string };
};

export function SessionInspector({
  archiveActions,
  creatorDisplayName,
  initialNow,
  repository,
  returnTo,
  session,
  workflowInspection,
  workspaceSlug,
}: SessionInspectorProps) {
  const [inputOpen, setInputOpen] = useState(false);
  const inputId = useId();
  const conversationId = useId();
  const conversation = useSessionConversation(session.id);
  const hasInput = Boolean(session.promptMd || session.attachments.length);
  const monitoring = session.monitoring;

  return (
    <section
      aria-labelledby="session-context-heading"
      className="min-w-0 scroll-mt-20 border-t border-border pt-3 focus-visible:outline-accent"
      id={SESSION_CONTEXT_ID}
      tabIndex={-1}
    >
      <h2 id="session-context-heading" className="mb-1 text-base font-semibold text-foreground">
        Session context
      </h2>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 text-xs text-muted">
        <SessionConnections
          linearIssueId={session.linearIssueId}
          linearIssueUrl={session.linearIssueUrl}
          pullRequests={session.pullRequests}
          quiet
        />
        {hasInput ? (
          <button
            type="button"
            aria-controls={inputId}
            aria-expanded={inputOpen}
            className="inline-flex min-h-11 items-center gap-1 rounded-[4px] text-xs text-muted hover:text-foreground focus-visible:outline-accent sm:min-h-8"
            onClick={() => setInputOpen((open) => !open)}
          >
            Original request
            <ChevronDownIcon
              className={cn(
                "size-3.5 transition-transform motion-reduce:transition-none",
                inputOpen && "rotate-180",
              )}
            />
          </button>
        ) : null}
        <button
          type="button"
          aria-controls={conversationId}
          aria-expanded={conversation.open}
          className="inline-flex min-h-11 items-center gap-1 rounded-[4px] text-xs text-muted hover:text-foreground focus-visible:outline-accent sm:min-h-8"
          onClick={conversation.toggle}
        >
          Conversation
          <ChevronDownIcon
            className={cn(
              "size-3.5 transition-transform motion-reduce:transition-none",
              conversation.open && "rotate-180",
            )}
          />
        </button>
        <details className="group/metadata min-w-0 open:basis-full">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-[4px] hover:text-foreground focus-visible:outline-accent sm:min-h-8 [&::-webkit-details-marker]:hidden">
            Details
            <ChevronDownIcon className="size-3.5 group-open/metadata:rotate-180" />
          </summary>
          <dl className="flex flex-wrap gap-x-5 gap-y-2 rounded-md bg-control-muted p-3 [overflow-wrap:anywhere]">
            {repository ? (
              <div className="min-w-0">
                <dt>Repository</dt>
                <dd>
                  <a
                    className="text-accent hover:underline focus-visible:outline-accent"
                    href={repository.htmlUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {repository.fullName}
                  </a>
                </dd>
              </div>
            ) : null}
            {repository?.defaultBranch ? (
              <div className="min-w-0">
                <dt>Default branch</dt>
                <dd className="font-mono text-foreground">{repository.defaultBranch}</dd>
              </div>
            ) : null}
            {creatorDisplayName ? (
              <div className="min-w-0">
                <dt>Created by</dt>
                <dd className="text-foreground">{creatorDisplayName}</dd>
              </div>
            ) : null}
            <div className="min-w-0">
              <dt>Created</dt>
              <dd className="text-foreground">
                <TimeDisplay
                  absoluteStyle="short"
                  initialNow={initialNow}
                  value={session.createdAt}
                />
              </dd>
            </div>
          </dl>
        </details>
      </div>
      {hasInput ? (
        <div id={inputId} hidden={!inputOpen}>
          {inputOpen ? (
            <div
              aria-label="Original request"
              className="mt-3 max-w-[72ch] space-y-3 rounded-[6px] bg-sheet p-4"
              role="region"
            >
              {session.promptMd ? (
                <p className="whitespace-pre-wrap text-sm leading-6 text-foreground [overflow-wrap:anywhere]">
                  {session.promptMd}
                </p>
              ) : null}
              {session.attachments.length > 0 ? (
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {session.attachments.map((attachment) => (
                    <li key={attachment.id} className="min-w-0">
                      <a
                        className="block overflow-hidden rounded-[4px] border border-border bg-sheet"
                        href={`/api/sessions/${session.id}/attachments/${attachment.id}`}
                        rel="noreferrer"
                        target="_blank"
                      >
                        <Image
                          alt={attachment.fileName}
                          className="h-24 w-full object-cover"
                          height={96}
                          src={`/api/sessions/${session.id}/attachments/${attachment.id}`}
                          unoptimized
                          width={160}
                        />
                        <span className="block truncate px-2 py-1 type-annotation text-foreground">
                          {attachment.fileName}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div id={conversationId} hidden={!conversation.open} className="max-w-[72ch]">
        {conversation.open ? (
          <SessionConversationPanel
            initialNow={initialNow}
            loadOlder={conversation.loadOlder}
            retry={conversation.retry}
            view={conversation.view}
          />
        ) : null}
      </div>
      {workflowInspection ? (
        <WorkflowInspectionDisclosure {...workflowInspection} initialNow={initialNow} />
      ) : null}
      {monitoring && workspaceSlug ? (
        <details className="mt-2 max-w-[72ch] rounded-md border border-border bg-sheet px-3 py-2 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium focus-visible:outline-accent">
            Sentry incident · {monitoring.environment}
          </summary>
          <dl className="space-y-1 pb-2 text-xs text-muted">
            <div>
              <dt className="inline font-medium">Source session </dt>
              <dd className="inline">
                <Link
                  className="text-accent hover:underline focus-visible:outline-accent"
                  href={workspaceSessionDetailPath(workspaceSlug, monitoring.sourceSessionNumber, {
                    returnTo,
                  })}
                >
                  #{monitoring.sourceSessionNumber}
                </Link>
              </dd>
            </div>
            {[
              ["Deployment", monitoring.deploymentId],
              ["Deployed revision", monitoring.sourceRevision],
              ["Sentry issue", monitoring.sentryIssueId],
              ["Sentry event", monitoring.sentryEventId],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="inline font-medium">{label} </dt>
                <dd className="inline font-mono [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      {archiveActions}
    </section>
  );
}
