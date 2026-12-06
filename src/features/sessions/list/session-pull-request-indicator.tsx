import type { SessionPullRequest } from "@/features/sessions/types";

/**
 * Server-rendered, non-interactive PR marker for the phone row's meta line;
 * the whole row already opens the session. Links stay in
 * `SessionConnections` (desktop cell) and on the detail page. Kept out of the
 * shared client module so the detail route's bundle does not grow.
 */
export function SessionPullRequestIndicator({
  pullRequests,
}: {
  pullRequests: Pick<SessionPullRequest, "id" | "pullRequestNumber" | "pullRequestUrl">[];
}) {
  const linked = pullRequests.filter((pullRequest) => pullRequest.pullRequestUrl);
  const [first] = linked;
  if (!first) return null;
  const label = first.pullRequestNumber ? `PR #${first.pullRequestNumber}` : "PR";

  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1">
      <svg aria-hidden="true" className="h-3 w-3 shrink-0" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 .2a8 8 0 0 0-2.53 15.59c.4.08.55-.17.55-.39v-1.36c-2.23.48-2.7-1.08-2.7-1.08-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.23 1.89.87 2.35.67.07-.52.28-.87.5-1.07-1.78-.2-3.64-.89-3.64-3.97 0-.88.31-1.6.83-2.16-.08-.2-.36-1.02.08-2.13 0 0 .67-.22 2.2.83a7.63 7.63 0 0 1 4 0c1.53-1.05 2.2-.83 2.2-.83.44 1.11.16 1.93.08 2.13.52.56.83 1.28.83 2.16 0 3.08-1.86 3.76-3.64 3.97.29.25.54.73.54 1.48v2.19c0 .22.15.47.55.39A8 8 0 0 0 8 .2z" />
      </svg>
      <span className="min-w-0 truncate">
        {label}
        {linked.length > 1 ? ` +${linked.length - 1}` : null}
      </span>
    </span>
  );
}
