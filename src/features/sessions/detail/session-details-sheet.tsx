"use client";

import type { ReactNode, RefObject } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { linearIssueLabel } from "@/features/sessions/components/session-connections";
import type { SessionReviewSession } from "@/features/sessions/detail/data";

import type { SessionInspectorRepository } from "./session-inspector";

export type SessionDetailsSheetProps = {
  creatorDisplayName: string | null;
  initialNow: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  repository: SessionInspectorRepository | null;
  /** Focused when the sheet closes, so focus returns to the control that opened it. */
  restoreFocusRef: RefObject<HTMLElement | null>;
  session: Pick<
    SessionReviewSession,
    | "attachments"
    | "createdAt"
    | "id"
    | "linearIssueId"
    | "linearIssueUrl"
    | "promptMd"
    | "pullRequests"
  >;
};

const ROW_LINK =
  "flex min-h-11 min-w-0 items-center text-sm text-accent [overflow-wrap:anywhere] hover:underline focus-visible:outline-accent";

function Section({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section className="min-w-0 border-t border-border py-3 first:border-t-0 first:pt-0">
      <h3 className="type-label text-muted">{title}</h3>
      {children}
    </section>
  );
}

function Row({ children, term }: { children: ReactNode; term: string }) {
  return (
    <div className="flex min-h-11 min-w-0 items-center justify-between gap-4">
      <dt className="shrink-0 text-sm text-muted">{term}</dt>
      <dd className="min-w-0 text-right text-sm text-foreground [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

/**
 * Session metadata a reviewer reaches from the header's Details control on phones: the original
 * request first, then where the work lives. A bottom sheet below `sm`.
 */
export function SessionDetailsSheet({
  creatorDisplayName,
  initialNow,
  onOpenChange,
  open,
  repository,
  restoreFocusRef,
  session,
}: SessionDetailsSheetProps) {
  const pullRequests = session.pullRequests.filter((pullRequest) => pullRequest.pullRequestUrl);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (!restoreFocusRef.current) return;
          event.preventDefault();
          restoreFocusRef.current.focus({ preventScroll: true });
        }}
        title="Details"
        variant="sheet"
      >
        <div className="pb-3">
          <Section title="Original request">
            {session.promptMd ? (
              <p className="mt-2 whitespace-pre-wrap type-body text-foreground [overflow-wrap:anywhere]">
                {session.promptMd}
              </p>
            ) : (
              <p className="mt-2 type-body text-muted">No written request.</p>
            )}
            {session.attachments.length > 0 ? (
              <ul className="mt-2">
                {session.attachments.map((attachment) => (
                  <li key={attachment.id} className="min-w-0">
                    <a
                      className={ROW_LINK}
                      href={`/api/sessions/${session.id}/attachments/${attachment.id}`}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {attachment.fileName}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-2 text-xs text-muted [overflow-wrap:anywhere]">
              {creatorDisplayName ? `${creatorDisplayName} · ` : null}
              <TimeDisplay
                absoluteStyle="short"
                initialNow={initialNow}
                value={session.createdAt}
              />
            </p>
          </Section>
          <Section title="Source">
            <dl className="mt-1">
              {repository ? (
                <Row term="Repository">
                  <a
                    className={`${ROW_LINK} justify-end`}
                    href={repository.htmlUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {repository.fullName}
                  </a>
                </Row>
              ) : null}
              {repository?.defaultBranch ? (
                <Row term="Default branch">
                  <span className="font-mono">{repository.defaultBranch}</span>
                </Row>
              ) : null}
              <Row term={pullRequests.length > 1 ? "Pull requests" : "Pull request"}>
                {pullRequests.length ? (
                  pullRequests.map((pullRequest, index) => (
                    <a
                      key={pullRequest.id}
                      className={`${ROW_LINK} justify-end`}
                      href={pullRequest.pullRequestUrl ?? undefined}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {pullRequest.pullRequestNumber
                        ? `PR #${pullRequest.pullRequestNumber}`
                        : pullRequests.length === 1
                          ? "PR"
                          : `PR ${index + 1}`}
                    </a>
                  ))
                ) : (
                  <span className="text-muted">No pull request linked</span>
                )}
              </Row>
              {session.linearIssueUrl ? (
                <Row term="Linear issue">
                  <a
                    className={`${ROW_LINK} justify-end`}
                    href={session.linearIssueUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {linearIssueLabel(session.linearIssueId)}
                  </a>
                </Row>
              ) : null}
            </dl>
          </Section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
