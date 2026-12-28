import { Suspense } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { Button } from "@/components/ui/button";
import type { WorkspaceGitHubData } from "@/features/github/data";
import {
  loadLinkableGitHubInstallations,
  loadPendingGitHubInstallationChoices,
  mergeLinkableGitHubInstallations,
  type LinkableGitHubInstallation,
} from "@/features/github/linkable-installations";
import { logServerFailure } from "@/lib/http/server-failure";

/**
 * The page slot for {@link GitHubLinkExistingForm}: offered only to a workspace
 * manager while this workspace has no installation and the GitHub App is
 * configured. The lists stream in and never hold up the page. Install and Find on
 * GitHub still work when one cannot be read. Only a failed read of what GitHub just
 * listed is reported: the page tells the user to choose from it.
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
        choices={loadPendingGitHubInstallationChoices(workspaceId).catch((error: unknown) => {
          logServerFailure("github-link pending choices read", error);
          return null;
        })}
        installations={loadLinkableGitHubInstallations(workspaceId).catch(() => [])}
        source={source}
        workspaceId={workspaceId}
      />
    </Suspense>
  );
}

type Installations = LinkableGitHubInstallation[] | Promise<LinkableGitHubInstallation[]>;

/**
 * "Already installed on GitHub? Link it": a server-rendered native disclosure.
 * It lists installations the user already uses in their other workspaces and
 * any that GitHub just listed for them (`choices`, which also opens it), and
 * ends with Find on GitHub, which asks GitHub for every installation of this
 * App the user owns or administers. Each action is a plain same-origin form
 * posting to `/api/github/link`, so this adds no client code to the page.
 */
export async function GitHubLinkExistingForm({
  choices = [],
  installations,
  open,
  source,
  workspaceId,
}: {
  /** Installations GitHub listed for this user's pending pick, or null when they can't be read. */
  choices?: LinkableGitHubInstallation[] | Promise<LinkableGitHubInstallation[] | null>;
  installations: Installations;
  /** Fixtures only: render the disclosure open. */
  open?: boolean;
  source: "onboarding" | "settings";
  workspaceId: string;
}) {
  const [pending, linkable] = await Promise.all([choices, installations]);
  const listed = mergeLinkableGitHubInstallations(pending ?? [], linkable);
  return (
    <details className="ui-disclosure" open={open || pending === null || pending.length > 0}>
      <summary className="ui-disclosure-summary type-secondary min-h-11 text-muted">
        <ChevronDownIcon className="ui-disclosure-icon" />
        <span className="ui-disclosure-label">Already installed on GitHub? Link it</span>
      </summary>
      <div className="ui-disclosure-body space-y-3">
        <p className="type-secondary max-w-[64ch] text-muted">
          Link an installation that is already on GitHub instead of installing again. GitHub first
          confirms that you own the account or administer the organization. This workspace then sees
          every repository the installation can access.
        </p>
        {pending === null ? (
          <p className="type-secondary text-danger" role="alert">
            Couldn’t load the installations GitHub listed for you. Reload the page to try again.
          </p>
        ) : null}
        {listed.length > 0 ? (
          <ul className="ui-sheet divide-y divide-border">
            {listed.map((installation) => (
              <li key={installation.installationId}>
                <form
                  action="/api/github/link"
                  className="flex flex-wrap items-center gap-3 p-3"
                  method="post"
                >
                  <input name="workspaceId" type="hidden" value={workspaceId} />
                  <input name="installationId" type="hidden" value={installation.installationId} />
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
                  <Button
                    aria-label={`Link ${installation.targetName}`}
                    className="ui-button ml-auto shrink-0"
                    type="submit"
                  >
                    Link
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        ) : null}
        <form action="/api/github/link" className="flex flex-wrap items-center gap-3" method="post">
          <input name="workspaceId" type="hidden" value={workspaceId} />
          <input name="intent" type="hidden" value="pick" />
          <input name="source" type="hidden" value={source} />
          <p className="type-secondary min-w-0 flex-1 basis-48 text-muted">
            {listed.length > 0 ? "Not listed? " : null}GitHub can list the installations of this app
            that you own or administer.
          </p>
          <Button className="ui-button ml-auto shrink-0" type="submit">
            Find on GitHub
          </Button>
        </form>
      </div>
    </details>
  );
}
