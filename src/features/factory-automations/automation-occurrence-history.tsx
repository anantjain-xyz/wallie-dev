import Link from "next/link";

import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type { AutomationHistory } from "@/lib/factory-automations/operator-contracts";
import { workspaceSessionDetailPath } from "@/lib/routes";

import { automationStatuses } from "./automation-labels";

type Reason = NonNullable<AutomationHistory["occurrences"][number]["reason"]>;
const reasons: Record<Reason, string> = {
  paused: "Automation paused",
  capacity: "Waiting for capacity",
  authority_changing: "Execution authority is changing",
  automation_archived: "Automation archived",
  revision_changed: "Published revision changed",
  event_no_match: "Event did not match",
  recursive_event: "Recursive event blocked",
  invalid_cause: "Triggering session unavailable",
  invalid_assignment: "Target or execution access unavailable",
  budget_exhausted: "Execution budget exhausted",
  retry_exhausted: "Retry limit reached",
  factory_unavailable: "Factory unavailable",
};

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

function OccurrenceTime({ value }: { value: string }) {
  return <time dateTime={value}>{formatter.format(new Date(value))}</time>;
}

export function AutomationOccurrenceHistory({
  history,
  workspaceSlug,
  revisionHref,
  firstHref,
  nextHref,
}: {
  history: AutomationHistory | null;
  workspaceSlug: string;
  revisionHref: (revisionId: string) => string;
  firstHref?: string;
  nextHref?: string;
}) {
  return (
    <ContentSection
      description="Every event this automation received and what happened to it."
      headingId="automation-history-h"
      id="automation-event-history"
      title="Event history"
    >
      {history ? (
        history.occurrences.length ? (
          <ol className="ui-sheet min-w-0 divide-y divide-border" aria-label="Automation events">
            {history.occurrences.map((occurrence) => {
              const status = automationStatuses[occurrence.status];
              return (
                <li
                  key={occurrence.id}
                  className="grid min-w-0 gap-x-4 gap-y-2 p-4 text-sm sm:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                    <Status compact label={status.label} value={status.value} />
                    {occurrence.sessionNumber !== null ? (
                      <Link
                        className="font-medium text-accent underline underline-offset-2"
                        href={workspaceSessionDetailPath(workspaceSlug, occurrence.sessionNumber)}
                      >
                        Session #{occurrence.sessionNumber}
                      </Link>
                    ) : null}
                    {occurrence.reason ? (
                      <span className="text-foreground">{reasons[occurrence.reason]}</span>
                    ) : null}
                  </div>
                  <div className="type-secondary flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 text-muted">
                    {occurrence.revisionId ? (
                      <Link
                        className="text-accent underline underline-offset-2"
                        href={revisionHref(occurrence.revisionId)}
                      >
                        Revision {occurrence.revisionNumber}
                      </Link>
                    ) : (
                      <span>Revision {occurrence.revisionNumber}</span>
                    )}
                    <span>
                      Received <OccurrenceTime value={occurrence.recordedAt} />
                    </span>
                    <span>
                      {occurrence.attemptCount}{" "}
                      {occurrence.attemptCount === 1 ? "attempt" : "attempts"}
                    </span>
                    {occurrence.nextAttemptAt && occurrence.reason !== "paused" ? (
                      <span>
                        Next check <OccurrenceTime value={occurrence.nextAttemptAt} />
                      </span>
                    ) : null}
                    {occurrence.settledAt ? (
                      <span>
                        Decided <OccurrenceTime value={occurrence.settledAt} />
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <EmptyState
            density="compact"
            description={
              firstHref
                ? "You’ve reached the oldest event for this automation."
                : "When this automation fires, each occurrence will be recorded here."
            }
            illustration={firstHref ? "page-end" : "deliveries-idle"}
            title={firstHref ? "No older events." : "No events recorded yet."}
          />
        )
      ) : (
        <p className="ui-sheet p-4 text-sm text-danger sm:px-5" role="alert">
          Couldn’t load event history. Refresh this page to try again.
        </p>
      )}
      {firstHref || nextHref ? (
        <nav aria-label="Event history pages" className="flex flex-wrap gap-2">
          {firstHref ? (
            <ButtonLink className="ui-button" href={firstHref}>
              Newest events
            </ButtonLink>
          ) : null}
          {nextHref ? (
            <ButtonLink className="ui-button" href={nextHref}>
              Older events
            </ButtonLink>
          ) : null}
        </nav>
      ) : null}
    </ContentSection>
  );
}

/** "1 waiting" for the "On this page" badge, from the first page of events. */
export function automationWaitingCount(history: AutomationHistory | null) {
  return history?.occurrences.filter(({ status }) => status === "pending").length ?? 0;
}
