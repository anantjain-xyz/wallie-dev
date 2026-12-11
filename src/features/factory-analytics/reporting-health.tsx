import "server-only";

import { Suspense } from "react";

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
  deploymentGapWarning,
  deploymentSetupHint,
  flowOf,
  recordingStartDay,
  type Periods,
} from "./analytics-model";
import { SectionDisclosure, SheetFoot, SheetNote, TextLink } from "./analytics-ui";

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
  periods,
  showSinceHref,
}: {
  supabase: AuthenticatedWorkspaceContext["supabase"];
  workspaceId: string;
  factoryId: string;
  /**
   * Null while the outcome reads failed: coverage is then not shown. A pending
   * read fills in the coverage parts on its own; the status, processing facts
   * and controls render from the health read alone, so a slow report never
   * delays operator recovery.
   */
  periods: Periods | null | Promise<Periods | null>;
  /** The page starting on the given day (YYYY-MM-DD). */
  showSinceHref: (day: string) => string;
}) {
  const health = await readHealth(supabase, workspaceId, factoryId);
  const status = health
    ? projectionStatuses[health.status]
    : { label: "Health unavailable", value: "needs_attention" as const };
  const rebuild = health?.rebuild;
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
  const summary = !health
    ? "Processing details couldn’t load"
    : health.sourceSnapshotAt
      ? `${status.label}, last update ${formatUtcDateTime(health.sourceSnapshotAt)}`
      : `${status.label}, not built yet`;
  return (
    <SectionDisclosure summary={summary} title="Data health">
      <ContentSection
        actions={<Status compact label={status.label} value={status.value} />}
        className="scroll-mt-4"
        description="Whether the numbers above are complete and up to date."
        headingId="data-health-heading"
        id="data-health"
        title="Data health"
      >
        <div
          className="ui-sheet min-w-0 divide-y divide-border"
          id="reporting-health"
          tabIndex={-1}
        >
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
          <Suspense
            fallback={
              <div className="p-4 sm:p-5">
                <p className="text-xs text-muted" role="status">
                  Loading recording coverage…
                </p>
              </div>
            }
          >
            <RecordingCoverage
              periods={periods}
              showRecordingSince={Boolean(health)}
              showSinceHref={showSinceHref}
            />
          </Suspense>
          {health?.canManage ? (
            <ProjectionControls
              evaluatedAt={health.evaluatedAt}
              factoryId={factoryId}
              key={`${workspaceId}:${factoryId}`}
              paused={health.paused}
              rebuilding={rebuild?.state === "queued" || rebuild?.state === "building"}
              workspaceId={workspaceId}
            />
          ) : null}
        </div>
      </ContentSection>
    </SectionDisclosure>
  );
}

/** What needs the report periods: when recording began and what each report covers. */
async function RecordingCoverage({
  periods: periodsRead,
  showRecordingSince,
  showSinceHref,
}: {
  periods: Periods | null | Promise<Periods | null>;
  showRecordingSince: boolean;
  showSinceHref: (day: string) => string;
}) {
  const periods = await periodsRead;
  const primary = periods?.primary ?? null;
  const flow = primary ? flowOf(primary) : null;
  const lanes = primary ? coverageLanes(primary) : null;
  const deploymentWarning = primary ? deploymentGapWarning(primary) : null;
  const deploymentsNotConnected = lanes?.some((lane) => lane.notConnected) ?? false;
  const sinceDay =
    primary && flow ? recordingStartDay(primary.window, flow.coverage.lifecycleFrom) : null;
  const axisStart = periods?.comparison?.window.from ?? primary?.window.from;
  const axisEnd = primary?.window.to;
  const timeline = lanes && axisStart && axisEnd && primary;
  if (!showRecordingSince && !timeline && !sinceDay) return null;
  return (
    <>
      {showRecordingSince || timeline ? (
        <div className="space-y-2 p-4 sm:p-5">
          {showRecordingSince ? (
            <FactList
              items={[
                {
                  label: "Recording since",
                  value: flow?.coverage.lifecycleFrom
                    ? formatUtcDate(flow.coverage.lifecycleFrom)
                    : "unavailable",
                },
              ]}
              layout="inline"
            />
          ) : null}
          {timeline ? (
            <>
              <h3 className="text-sm font-semibold">What each report covers</h3>
              <Timeline
                end={axisEnd}
                label="Recording coverage against the reporting periods"
                lanes={lanes.map((lane) => ({
                  key: lane.key,
                  label: lane.label,
                  value: lane.notConnected
                    ? "not connected"
                    : coverageText({ from: axisStart, to: axisEnd }, lane.from),
                  spans:
                    !lane.notConnected && lane.from && Date.parse(lane.from) < Date.parse(axisEnd)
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
              {deploymentsNotConnected ? (
                <p className="text-xs text-muted">
                  {`No deployment source is connected, so deploy times aren’t recorded. ${deploymentSetupHint}`}
                </p>
              ) : null}
              {deploymentWarning ? (
                <p className="text-xs font-medium text-warning" role="status">
                  {deploymentWarning}
                </p>
              ) : null}
            </>
          ) : null}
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
    </>
  );
}
