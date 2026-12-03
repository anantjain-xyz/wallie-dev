import "server-only";

import { formatDuration, formatUtcDate, formatUtcDateTime } from "@/components/insights/format";
import { FactList, type Fact } from "@/components/insights/lists";
import { Timeline } from "@/components/insights/timeline";
import { ContentSection } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import { ProjectionControls } from "@/features/factory-overview/projection-controls";
import { projectionHealthSchema } from "@/features/factory-overview/projection-health-contracts";
import {
  projectionRebuildLabels,
  projectionStatuses,
} from "@/features/factory-overview/projection-health-labels";
import type { AuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";

import {
  coverageLanes,
  coverageText,
  flowOf,
  recordingStartDay,
  type Periods,
} from "./analytics-model";
import { SheetFoot, SheetNote, TextLink } from "./analytics-ui";

async function readHealth(
  supabase: AuthenticatedWorkspaceContext["supabase"],
  workspaceId: string,
  factoryId: string,
) {
  const result = await Promise.resolve(
    supabase
      .rpc("get_factory_flow_projection_health", {
        p_workspace_id: workspaceId,
        p_factory_id: factoryId,
      })
      .abortSignal(AbortSignal.timeout(5_000)),
  ).catch(() => null);
  return result && !result.error ? projectionHealthSchema.safeParse(result.data).data : undefined;
}

/**
 * "Data health": whether the numbers above are complete and current. Last on
 * the page; the freshness caption under the filter row links here.
 */
export async function ReportingHealth({
  supabase,
  workspaceId,
  factoryId,
  periods: periodsRead,
  showSinceHref,
}: {
  supabase: AuthenticatedWorkspaceContext["supabase"];
  workspaceId: string;
  factoryId: string;
  /**
   * Null while the outcome reads failed: coverage is then not shown. A pending
   * read is awaited alongside the health read, so a slow report never delays
   * the projection status and controls' own timeout.
   */
  periods: Periods | null | Promise<Periods | null>;
  /** The page starting on the given day (YYYY-MM-DD). */
  showSinceHref: (day: string) => string;
}) {
  const [health, periods] = await Promise.all([
    readHealth(supabase, workspaceId, factoryId),
    periodsRead,
  ]);
  const status = health
    ? projectionStatuses[health.status]
    : { label: "Health unavailable", value: "needs_attention" as const };
  const rebuild = health?.rebuild;
  const primary = periods?.primary ?? null;
  const flow = primary ? flowOf(primary) : null;
  const lanes = primary ? coverageLanes(primary) : null;
  const sinceDay =
    primary && flow ? recordingStartDay(primary.window, flow.coverage.lifecycleFrom) : null;
  const facts: Fact[] = health
    ? [
        {
          label: "Last update",
          value: health.sourceSnapshotAt
            ? formatUtcDateTime(health.sourceSnapshotAt)
            : "Not built yet",
        },
        {
          label: "Waiting to be processed",
          value:
            health.lagSeconds === null ? "nothing" : `${formatDuration(health.lagSeconds)} behind`,
        },
        {
          label: "Recording since",
          value: flow?.coverage.lifecycleFrom
            ? formatUtcDate(flow.coverage.lifecycleFrom)
            : "unavailable",
        },
        ...(rebuild && rebuild.state !== "idle"
          ? [
              {
                label: "Rebuild",
                value: `${projectionRebuildLabels[rebuild.state]}${
                  rebuild.state === "completed" && rebuild.completedAt
                    ? ` ${formatUtcDateTime(rebuild.completedAt)}`
                    : rebuild.requestedAt
                      ? `, requested ${formatUtcDateTime(rebuild.requestedAt)}`
                      : ""
                }`,
              },
            ]
          : []),
        ...(health.pausedAt
          ? [{ label: "Paused since", value: formatUtcDateTime(health.pausedAt) }]
          : []),
        ...(health.failedAt
          ? [{ label: "Last failure", value: formatUtcDateTime(health.failedAt) }]
          : []),
        ...(health.retryAfter
          ? [{ label: "Next retry", value: formatUtcDateTime(health.retryAfter) }]
          : []),
      ]
    : [];
  const axisStart = periods?.comparison?.window.from ?? primary?.window.from;
  const axisEnd = primary?.window.to;
  return (
    <ContentSection
      actions={<Status compact label={status.label} value={status.value} />}
      className="scroll-mt-4"
      description="Whether the numbers above are complete and up to date."
      headingId="data-health-heading"
      id="data-health"
      title="Data health"
    >
      <div className="ui-sheet min-w-0 divide-y divide-border" id="reporting-health" tabIndex={-1}>
        {!health ? (
          <SheetNote>
            Processing details couldn’t load. Reload this page to try again; session work and
            recording continue.
          </SheetNote>
        ) : (
          <div className="space-y-2 p-4 sm:p-5">
            <FactList items={facts} layout="inline" />
            {health.paused && rebuild?.state === "queued" ? (
              <p className="text-xs text-muted">
                The queued rebuild starts after processing resumes.
              </p>
            ) : null}
          </div>
        )}
        {lanes && axisStart && axisEnd && primary ? (
          <div className="space-y-2 p-4 sm:p-5">
            <h3 className="text-sm font-semibold">What each report covers</h3>
            <Timeline
              end={axisEnd}
              label="Recording coverage against the reporting periods"
              lanes={lanes.map((lane) => ({
                key: lane.key,
                label: lane.label,
                value: coverageText({ from: axisStart, to: axisEnd }, lane.from),
                spans:
                  lane.from && Date.parse(lane.from) < Date.parse(axisEnd)
                    ? [
                        {
                          start:
                            Date.parse(lane.from) > Date.parse(axisStart) ? lane.from : axisStart,
                          end: axisEnd,
                          tone: "good" as const,
                          label: `${lane.label} recorded`,
                        },
                      ]
                    : [],
              }))}
              markers={
                periods?.comparison
                  ? [{ at: primary.window.from, label: "This period starts" }]
                  : []
              }
              start={axisStart}
            />
          </div>
        ) : null}
        {sinceDay ? (
          <SheetFoot
            links={
              <TextLink href={showSinceHref(sinceDay)}>
                {`Show since ${formatUtcDate(sinceDay)}`}
              </TextLink>
            }
          >
            <p>
              Recording began inside this period, so earlier days have no data. Start the period on
              the first recorded day to read only recorded days.
            </p>
          </SheetFoot>
        ) : null}
        {health?.canManage ? (
          <ProjectionControls
            factoryId={factoryId}
            key={`${workspaceId}:${factoryId}`}
            paused={health.paused}
            rebuilding={rebuild?.state === "queued" || rebuild?.state === "building"}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
    </ContentSection>
  );
}
