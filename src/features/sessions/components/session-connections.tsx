import Link from "next/link";
import { type ReactNode } from "react";

import type { SessionPullRequest } from "@/features/sessions/types";
import { cn } from "@/lib/utils";

export type SessionConnectionPullRequest = Pick<
  SessionPullRequest,
  "id" | "pullRequestNumber" | "pullRequestUrl"
>;

type SessionConnectionsProps = {
  compact?: boolean;
  linearIssueId: string | null;
  linearIssueUrl: string | null;
  pullRequests?: SessionConnectionPullRequest[];
  quiet?: boolean;
};

type LinkedPullRequest = SessionConnectionPullRequest & {
  pullRequestUrl: string;
};

function isLinkedPullRequest(
  pullRequest: SessionConnectionPullRequest,
): pullRequest is LinkedPullRequest {
  return !!pullRequest.pullRequestUrl;
}

function pullRequestLabel(pullRequest: LinkedPullRequest, index: number, total: number): string {
  if (pullRequest.pullRequestNumber) {
    return `PR #${pullRequest.pullRequestNumber}`;
  }

  return total === 1 ? "PR" : `PR ${index + 1}`;
}

/** Sessions linked before issue keys were stored hold the issue's UUID, which names nothing. */
export function linearIssueLabel(linearIssueId: string | null): string {
  if (!linearIssueId) return "Linear";
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(linearIssueId)
    ? "Open Linear issue"
    : linearIssueId;
}

export function SessionConnections({
  compact = false,
  linearIssueId,
  linearIssueUrl,
  pullRequests,
  quiet = false,
}: SessionConnectionsProps) {
  const linkedPullRequests = (pullRequests ?? []).filter(isLinkedPullRequest);
  const showLinearLink = !!linearIssueUrl;

  if (!showLinearLink && linkedPullRequests.length === 0) {
    return null;
  }

  return (
    <div
      className={cn("flex flex-wrap items-center gap-1.5", compact ? "type-annotation" : "text-xs")}
    >
      {showLinearLink ? (
        <ConnectionBadge
          href={linearIssueUrl}
          icon={<LinearGlyph />}
          label={linearIssueLabel(linearIssueId)}
          quiet={quiet}
        />
      ) : null}

      {linkedPullRequests.map((pullRequest, index) => (
        <ConnectionBadge
          key={pullRequest.id}
          href={pullRequest.pullRequestUrl}
          icon={<GithubGlyph />}
          label={pullRequestLabel(pullRequest, index, linkedPullRequests.length)}
          quiet={quiet}
        />
      ))}
    </div>
  );
}

type ConnectionBadgeProps = {
  href: string;
  icon: ReactNode;
  label: string;
  quiet: boolean;
};

function ConnectionBadge({ href, icon, label, quiet }: ConnectionBadgeProps) {
  const classes = cn(
    "inline-flex max-w-full items-center gap-1.5 font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
    "ui-touch-target min-h-6 text-xs",
    quiet
      ? "text-muted hover:text-foreground"
      : "rounded-content text-foreground hover:text-accent",
    !quiet && "underline decoration-border underline-offset-4",
    "cursor-pointer",
  );

  return (
    <Link
      href={href}
      target={href.startsWith("http") ? "_blank" : undefined}
      rel={href.startsWith("http") ? "noreferrer" : undefined}
      className={classes}
    >
      <span className="h-3 w-3 text-current">{icon}</span>
      <span className="truncate">{label}</span>
    </Link>
  );
}

function LinearGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
      <path d="M1.5 9.5c.3 2.6 2.3 4.7 4.9 5L1.5 9.5zM1.5 7.2l7.3 7.3c.6-.1 1.2-.3 1.8-.5L2 5.4c-.2.6-.4 1.2-.5 1.8zM2.9 3.5l9.7 9.7c.5-.3 1-.7 1.4-1.1L4 2.1c-.4.4-.8.9-1.1 1.4zM5.5 1.3c-.6.3-1.1.7-1.6 1.1l9.7 9.7c.4-.5.8-1 1.1-1.6L5.5 1.3zM14.5 6.2C13.9 3.2 11.3 1 8.1 1c-.1 0-.3 0-.4 0l6.8 6.9c0-.2 0-.4 0-.6 0-.4 0-.7 0-1.1z" />
    </svg>
  );
}

function GithubGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 .2a8 8 0 0 0-2.53 15.59c.4.08.55-.17.55-.39v-1.36c-2.23.48-2.7-1.08-2.7-1.08-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.23 1.89.87 2.35.67.07-.52.28-.87.5-1.07-1.78-.2-3.64-.89-3.64-3.97 0-.88.31-1.6.83-2.16-.08-.2-.36-1.02.08-2.13 0 0 .67-.22 2.2.83a7.63 7.63 0 0 1 4 0c1.53-1.05 2.2-.83 2.2-.83.44 1.11.16 1.93.08 2.13.52.56.83 1.28.83 2.16 0 3.08-1.86 3.76-3.64 3.97.29.25.54.73.54 1.48v2.19c0 .22.15.47.55.39A8 8 0 0 0 8 .2z" />
    </svg>
  );
}
