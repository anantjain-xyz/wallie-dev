import { SectionPanel } from "@/components/ui/page-sections";
import type { previewFactoryAutomationSchedule } from "@/lib/factory-automations/schedule-service";

export type AutomationScheduleEvidence = Awaited<
  ReturnType<typeof previewFactoryAutomationSchedule>
>;

export function automationTimeFormatter(timeZone?: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

/**
 * The read-only "Next scheduled times" panel under the schedule fields. It
 * shows the saved revision's calendar; catch-up and the last resume belong to
 * "Status", where pausing and resuming happen.
 */
export function AutomationSchedulePreview({
  preview,
  tagline,
  timeZone,
}: {
  preview: AutomationScheduleEvidence;
  tagline?: string;
  timeZone: string;
}) {
  const formatter = preview?.available ? automationTimeFormatter(timeZone) : null;
  const title =
    preview?.available && !(preview.current && !preview.archived && !preview.paused)
      ? "Upcoming calendar matches"
      : "Next scheduled times";

  return (
    <SectionPanel
      anchorId="automation-schedule"
      readOnly
      tagline={tagline ? `${tagline} · ${timeZone}` : timeZone}
      title={title}
    >
      <div className="ui-sheet min-w-0 p-4 text-sm sm:p-5">
        {!preview ? (
          <p className="text-danger" role="alert">
            Could not load the schedule. Refresh this page to try again.
          </p>
        ) : !preview.available ? (
          <p className="text-danger">This schedule or time zone is unavailable.</p>
        ) : preview.next.length ? (
          <ul className="space-y-1 text-muted">
            {preview.next.map((instant) => (
              <li key={instant}>
                <time dateTime={instant}>{formatter?.format(new Date(instant)) ?? instant}</time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No matches in the next eight years.</p>
        )}
      </div>
    </SectionPanel>
  );
}

/** Stands in for the schedule preview before the first save. */
export function AutomationSchedulePreviewPending() {
  return (
    <SectionPanel anchorId="automation-schedule" readOnly title="Next scheduled times">
      <p className="ui-sheet min-w-0 p-4 text-sm text-muted sm:p-5">
        Save the draft to see the next scheduled times.
      </p>
    </SectionPanel>
  );
}
