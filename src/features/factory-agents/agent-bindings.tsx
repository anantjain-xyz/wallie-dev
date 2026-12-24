import Link from "next/link";

import { ExecutionProfileFields } from "@/components/shared/execution-profile-fields";
import { ButtonLink } from "@/components/ui/button";
import { SectionPanel } from "@/components/ui/page-sections";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { releaseLabel } from "@/lib/factory-definitions/release-labels";

import type { PublishedAgentBindings } from "./agent-pages-data";

function RepositoryNames({ repositories }: { repositories: { id: string; name: string }[] }) {
  return repositories.length ? (
    <ul className="space-y-1 [overflow-wrap:anywhere]">
      {repositories.map((repository) => (
        <li key={repository.id}>{repository.name}</li>
      ))}
    </ul>
  ) : (
    "None"
  );
}

/**
 * The read-only "Release settings" panel under step 2: what the release gives
 * this agent to run with. Sits after the step's sheet, inside the same section.
 */
export function AgentBindings({
  bindings,
  archived,
  grantHref,
  publishedPromptNumber,
  readinessHref,
  releaseNumber,
  usesFactoryDefault,
}: {
  bindings: PublishedAgentBindings | null;
  archived: boolean;
  grantHref: string | null;
  publishedPromptNumber: number | undefined;
  readinessHref: string | null;
  releaseNumber: number | null;
  usesFactoryDefault: boolean;
}) {
  const release = releaseNumber === null ? null : releaseLabel(releaseNumber);
  if (!bindings)
    return (
      <SectionPanel anchorId="published-bindings" readOnly title="Release settings">
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <p className="type-secondary text-muted">
            {release
              ? `${release} does not pin this agent, so it has no release settings.`
              : "Settings appear here once a release pins this agent."}
          </p>
        </div>
      </SectionPanel>
    );

  const { grant, profile, repositories, skills, tools } = bindings;
  const authority = profile.credentialAuthority;
  const grantVersionChanged =
    authority.kind === "service" && grant && grant.version !== authority.grantVersion;
  const grantIssue = grant?.status
    ? `The execution grant is ${grant.status.toLowerCase()}.`
    : grantVersionChanged
      ? "The current execution grant version differs from the release."
      : null;
  const revision = publishedPromptNumber
    ? `revision ${publishedPromptNumber}${usesFactoryDefault ? " (factory default)" : ""}`
    : "the pinned revision";
  return (
    <SectionPanel
      actions={
        readinessHref ? (
          <ButtonLink className="ui-button" href={readinessHref}>
            Check execution readiness
          </ButtonLink>
        ) : undefined
      }
      anchorId="published-bindings"
      readOnly
      tagline={`${release ?? "Release"} · what ${revision} runs with in new sessions`}
      title="Release settings"
    >
      <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
        <div className="space-y-2 border-b border-border pb-4">
          <p className="type-secondary text-muted">
            {archived
              ? "This factory is archived. Readiness not checked on this page."
              : readinessHref
                ? "Readiness isn’t checked here. See Runtime & Releases for credentials and repository access."
                : "Readiness isn’t checked here. A workspace owner or admin can check credentials and repository access in Runtime & Releases."}
          </p>
          {[profile.unavailableReason, grantIssue].filter(Boolean).map((issue) => (
            <p className="type-secondary text-danger" key={issue}>
              Known configuration issue: {issue}
            </p>
          ))}
        </div>
        <MetadataList>
          <ExecutionProfileFields profile={profile} />
          <MetadataItem
            label="Credential authority"
            value={
              authority.kind === "human"
                ? "Session creator"
                : (grant?.principal ?? "Service principal")
            }
          />
          {authority.kind === "service" && (
            <MetadataItem
              label="Execution grant"
              value={
                <div className="space-y-2 [overflow-wrap:anywhere]">
                  <p>
                    {grant?.principal && !grantVersionChanged
                      ? `${grant.principal} · ${grant.repository ?? "Writable repository unavailable"} · Grant v${authority.grantVersion}`
                      : `Grant details unavailable · v${authority.grantVersion}`}
                  </p>
                  {grantHref && (
                    <Link
                      className="underline underline-offset-4 hover:text-accent"
                      href={grantHref}
                    >
                      View grant in Governance
                    </Link>
                  )}
                </div>
              }
            />
          )}
          <MetadataItem
            label="Writable repositories"
            value={<RepositoryNames repositories={repositories.writable} />}
          />
          <MetadataItem
            label="Read-only repositories"
            value={<RepositoryNames repositories={repositories.context} />}
          />
          <MetadataItem
            label="Skills"
            value={
              skills.length ? (
                <ul className="space-y-1 [overflow-wrap:anywhere]">
                  {skills.map((skill) => (
                    <li key={skill.id}>
                      {skill.name} · v{skill.version}
                    </li>
                  ))}
                </ul>
              ) : (
                "None"
              )
            }
          />
          <MetadataItem
            label="MCP tools"
            value={
              tools.length ? (
                <ul className="space-y-1 [overflow-wrap:anywhere]">
                  {tools.map((tool) => (
                    <li key={tool.serverId}>
                      {tool.name && tool.name !== tool.serverSlug ? (
                        <>
                          {tool.name} · v{tool.revisionNumber}
                          <p className="type-annotation text-muted" translate="no">
                            {tool.serverSlug} · {tool.operations.join(", ")}
                          </p>
                        </>
                      ) : (
                        <span translate="no">
                          {tool.serverSlug} · v{tool.revisionNumber} · {tool.operations.join(", ")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                "None"
              )
            }
          />
        </MetadataList>
      </div>
    </SectionPanel>
  );
}
