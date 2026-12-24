import Link from "next/link";

import { Button, ButtonLink } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import {
  inReleaseLabel,
  pinRevisionLabel,
  releaseLabel,
} from "@/lib/factory-definitions/release-labels";

/**
 * Where an agent stands in the factory's release. Serializable, so the page
 * can hand it to the editor (a client component).
 */
export type AgentReleaseState = {
  /** The current release's activation number; null when nothing is published. */
  releaseNumber: number | null;
  /**
   * The revision of this agent the release runs (`revision` null when it is not
   * readable), or null when the release does not pin this agent.
   */
  inRelease: { revision: number | null; href: string | null } | null;
  /** Opens Runtime & Releases at "Agent & skills" with the latest revision selected. */
  pinHref: string | null;
  /** Who can change the release: false shows "Ask a workspace owner or admin…". */
  canPin: boolean;
  archived: boolean;
  isDefault: boolean;
  workflowsHref: string;
};

type Latest = { revision: number; empty: boolean };

/**
 * The body of "Put it into use" (and of the readers' "In use"): one sheet that
 * states what the release runs and carries the one next step. `editing` is set
 * on the agent page for people who can save prompts: `unsavedRevision` is the
 * number the working copy would be saved as, while there are unsaved edits.
 */
export function AgentUseStatus({
  editing,
  latest,
  state,
}: {
  editing?: { unsavedRevision: number | null };
  latest: Latest | null;
  state: AgentReleaseState;
}) {
  const { archived, canPin, inRelease, isDefault, pinHref, releaseNumber } = state;
  const release = releaseNumber === null ? null : releaseLabel(releaseNumber);
  const unsaved = editing?.unsavedRevision ?? null;
  const current = Boolean(latest && unsaved === null && inRelease?.revision === latest.revision);

  // `pin` is the revision step 2 offers to pin; `ready` says whether it can be pinned now.
  let title: string;
  let detail: string;
  let pin: { revision: number; ready: boolean } | null = null;
  if (archived) {
    title = "This factory is archived";
    detail = "It keeps prompt history but cannot publish changes.";
  } else if (unsaved !== null) {
    title = "Save your edits first";
    detail = `Your edits become revision ${unsaved} when you save. Then you can pin it.`;
    pin = { revision: unsaved, ready: false };
  } else if (!latest) {
    title = "No saved revision";
    detail = "Save a prompt to put this agent into use.";
  } else if (current) {
    title = `New sessions run revision ${latest.revision}`;
    detail = `${release} pins the latest saved revision of this agent.`;
  } else if (latest.empty && latest.revision === 1) {
    title = "Nothing to pin yet";
    detail = "Save a prompt first.";
    pin = { revision: latest.revision, ready: false };
  } else {
    title = `Revision ${latest.revision} is saved but not in the release`;
    detail = !release
      ? "No release has been published yet."
      : !inRelease
        ? `${release} uses another agent.`
        : inRelease.revision === null
          ? `${release} pins a revision of this agent that isn’t available here.`
          : `New sessions still run revision ${inRelease.revision} from ${release}.`;
    pin = { revision: latest.revision, ready: true };
  }
  const showPin = Boolean(editing && pin);
  if (showPin && pin?.ready && canPin)
    detail = `${detail} Pinning opens Agent & skills with revision ${pin.revision} selected; it goes live when you publish.`;
  const fallback =
    isDefault && !archived && releaseNumber === null
      ? "For runs without a pinned prompt, this factory uses Revision 1 of its default agent, even if a newer prompt is saved."
      : null;

  return (
    <div className="ui-sheet min-w-0 divide-y divide-border">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 p-4 sm:p-5">
        <div className="min-w-0 space-y-1">
          {current && release ? (
            <p className="flex flex-wrap items-center gap-2 font-medium text-foreground">
              <Status compact label={inReleaseLabel(releaseNumber)} value="complete" />
              <span>{title}</span>
            </p>
          ) : (
            <p className="font-medium text-foreground">{title}</p>
          )}
          <p className="type-secondary max-w-[60ch] text-muted">{detail}</p>
          {fallback ? <p className="type-secondary max-w-[60ch] text-muted">{fallback}</p> : null}
          {showPin && pin?.ready && !canPin ? (
            <p className="type-secondary max-w-[60ch] text-muted">
              Ask a workspace owner or admin to pin revision {pin.revision}.
            </p>
          ) : null}
        </div>
        {showPin && pin && canPin ? (
          pin.ready && pinHref ? (
            <ButtonLink className="ui-button ui-button-primary shrink-0" href={pinHref}>
              {pinRevisionLabel(pin.revision, "page")}
            </ButtonLink>
          ) : (
            <Button className="ui-button shrink-0" disabled type="button">
              {pinRevisionLabel(pin.revision, "page")}
            </Button>
          )
        ) : null}
      </div>
      <p className="type-secondary px-4 py-3 text-muted sm:px-5">
        Workflow steps choose their own agent prompt revision.{" "}
        <Link className="text-accent underline underline-offset-2" href={state.workflowsHref}>
          Open Workflows
        </Link>
      </p>
    </div>
  );
}
