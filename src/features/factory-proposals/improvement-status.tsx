import { Status } from "@/components/ui/status";
import { utcDateTime } from "@/lib/utc-format";

import { listedProposalStatus, type ListedProposal } from "./improvement-lifecycle";

const reviewActions = {
  comment: "Commented",
  investigate: "Marked for investigation",
  revise: "Requested revision",
  dismiss: "Dismissed",
};

export function ImprovementTime({ instant }: { instant: string }) {
  return (
    <time className="type-annotation text-muted" dateTime={instant}>
      {utcDateTime.format(new Date(instant))} UTC
    </time>
  );
}

/** A list row's statuses: a blocking fact (invalid, release changed) before the discussion state. */
export function ImprovementStatus(
  proposal: Pick<ListedProposal, "baseCurrent" | "disposition" | "status">,
) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {listedProposalStatus(proposal).map((status) => (
        <Status compact key={status.label} {...status} />
      ))}
    </div>
  );
}

export function ReviewEventLabel({ action }: { action: keyof typeof reviewActions }) {
  return <span className="type-label text-foreground">{reviewActions[action]}</span>;
}
