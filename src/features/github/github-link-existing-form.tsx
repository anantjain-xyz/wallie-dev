import { Suspense } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import type { WorkspaceGitHubData } from "@/features/github/data";
import {
  loadLinkableGitHubInstallations,
  type LinkableGitHubInstallation,
} from "@/features/github/linkable-installations";

/**
 * The page slot for {@link GitHubLinkExistingForm}: offered only to a workspace
 * manager while this workspace has no installation and the GitHub App is
 * configured. The list streams in and never holds up the page; if it cannot be
 * read, the Install button still works and the link is simply not offered.
 */
export function GitHubLinkExisting({
  canManage,
  github,
  source,
  workspaceId,
}: {
  canManage: boolean;
  github: Pick<WorkspaceGitHubData, "installation" | "missingAppKeys">;
  source: "onboarding" | "settings";
  workspaceId: string;
}) {
  if (!canManage || github.installation || github.missingAppKeys.length > 0) return null;
  return (
    <Suspense fallback={null}>
      <GitHubLinkExistingForm
        installations={loadLinkableGitHubInstallations(workspaceId).catch(() => [])}
        source={source}
        workspaceId={workspaceId}
      />
    </Suspense>
  );
}

/**
 * "Already installed for another workspace? Link it": a server-rendered native
 * disclosure listing installations the user already uses in their other
 * workspaces. Each one is a plain same-origin form posting to
 * `/api/github/link`, so this adds no client code to the page. Renders nothing
 * when there is nothing to link.
 */
export async function GitHubLinkExistingForm({
  installations,
  open,
  source,
  workspaceId,
}: {
  installations: LinkableGitHubInstallation[] | Promise<LinkableGitHubInstallation[]>;
  /** Fixtures only: render the disclosure open. */
  open?: boolean;
  source: "onboarding" | "settings";
  workspaceId: string;
}) {
  const linkable = await installations;
  if (linkable.length === 0) return null;
  return (
    <details className="ui-disclosure" open={open}>
      <summary className="ui-disclosure-summary type-secondary min-h-11 text-muted">
        <ChevronDownIcon className="ui-disclosure-icon" />
        <span className="ui-disclosure-label">
          Already installed for another workspace? Link it
        </span>
      </summary>
      <div className="ui-disclosure-body space-y-3">
        <p className="type-secondary max-w-[64ch] text-muted">
          Use an installation you already connected to Wallie instead of installing again. GitHub
          first confirms that you own the account or administer the organization. This workspace
          then sees every repository the installation can access.
        </p>
        <ul className="divide-y divide-border rounded-content border border-border bg-sheet">
          {linkable.map((installation) => (
            <li key={installation.installationId}>
              <form
                action="/api/github/link"
                className="flex flex-wrap items-center gap-3 p-3"
                method="post"
              >
                <input name="workspaceId" type="hidden" value={workspaceId} />
                <input
                  name="installationId"
                  type="hidden"
                  value={String(installation.installationId)}
                />
                <input name="source" type="hidden" value={source} />
                <div className="min-w-0 flex-1 basis-48">
                  <p
                    className="font-semibold text-foreground [overflow-wrap:anywhere]"
                    translate="no"
                  >
                    {installation.targetName}
                  </p>
                  <p className="type-secondary text-muted [overflow-wrap:anywhere]">
                    GitHub {installation.targetType.toLowerCase()}
                    {installation.workspaceNames.length
                      ? ` · Used in ${installation.workspaceNames.join(", ")}`
                      : null}
                  </p>
                </div>
                <button
                  aria-label={`Link ${installation.targetName}`}
                  className="ui-button ml-auto shrink-0"
                  type="submit"
                >
                  Link
                </button>
              </form>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
