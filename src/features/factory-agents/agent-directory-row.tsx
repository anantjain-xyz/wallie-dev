import { ButtonLink } from "@/components/ui/button";
import { ListRow } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import { inReleaseLabel } from "@/lib/factory-definitions/release-labels";

import { AgentPill } from "./agent-pill";
import type { AgentDirectoryRow as AgentRow } from "./agent-pages-data";
import { formatRevisionDate } from "./agent-revision-labels";

/**
 * One agent in the directory: the name is the row's link, the pills say where
 * the agent stands in the release, and the right side shows its latest
 * revision. An agent whose only revision is empty offers "Write its prompt".
 */
export function AgentDirectoryRow({
  agent,
  canEditPrompt,
  href,
  releaseNumber,
  usesFactoryDefault,
  writeHref,
}: {
  agent: AgentRow;
  canEditPrompt: boolean;
  href: string;
  releaseNumber: number | null;
  usesFactoryDefault: boolean;
  writeHref: string;
}) {
  const latest = agent.latestRevision;
  const pinned = agent.pinnedRevisionNumber;
  const inRelease = releaseNumber !== null && pinned !== null;
  const unpinnedLatest = inRelease && latest && latest.number > pinned ? latest.number : null;
  const emptyPrompt = Boolean(latest?.empty && latest.number === 1);
  const runsUntilPinned = agent.is_default && (releaseNumber === null || usesFactoryDefault);

  return (
    <ListRow
      details={[
        <span className="type-annotation font-mono" key="slug">
          {agent.slug}
        </span>,
        ...(emptyPrompt
          ? [
              runsUntilPinned
                ? "Created with this factory. New sessions use it until a release pins another agent. Its prompt is empty."
                : "Its prompt is empty.",
            ]
          : []),
      ]}
      href={href}
      name={agent.name}
      status={
        <>
          {inRelease ? (
            <Status
              compact
              label={`${inReleaseLabel(releaseNumber)} · Revision ${pinned}`}
              value="complete"
            />
          ) : null}
          {agent.is_default ? <AgentPill>Factory default</AgentPill> : null}
          {unpinnedLatest ? (
            <span className="type-annotation shrink-0 rounded-full bg-accent-soft px-1.5 py-px font-medium text-accent">
              Revision {unpinnedLatest} not pinned
            </span>
          ) : null}
        </>
      }
      trailing={
        emptyPrompt && canEditPrompt ? (
          <ButtonLink
            className={agent.is_default ? "ui-button ui-button-primary" : "ui-button"}
            href={writeHref}
          >
            Write its prompt
          </ButtonLink>
        ) : latest ? (
          <p className="type-secondary text-muted">
            Revision {latest.number} ·{" "}
            <time dateTime={latest.createdAt}>{formatRevisionDate(latest.createdAt)}</time>
          </p>
        ) : undefined
      }
    />
  );
}
