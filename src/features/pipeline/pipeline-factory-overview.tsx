import type { ReactNode } from "react";

import { ButtonLink } from "@/components/ui/button";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import { pipelineLaneKey } from "@/features/pipeline/model";
import type { PipelineBoardLane } from "@/features/pipeline/types";
import type { BrowseFactory } from "@/lib/factories/browse";
import { workspaceBasePath } from "@/lib/routes";

export function PipelineFactoryOverview({
  busy,
  factories,
  filtersActive,
  lanes,
  renderStage,
  workspaceSlug,
}: {
  busy: boolean;
  factories: readonly BrowseFactory[];
  filtersActive: boolean;
  lanes: readonly PipelineBoardLane[];
  renderStage: (lane: PipelineBoardLane) => ReactNode;
  workspaceSlug: string;
}) {
  const groups = new Map<string, { factory: BrowseFactory; lanes: PipelineBoardLane[] }>();
  for (const factory of factories) groups.set(factory.id, { factory, lanes: [] });
  for (const lane of lanes) {
    if (!lane.factory) continue;
    groups.get(lane.factory.id)?.lanes.push(lane);
  }
  const visibleGroups = [...groups.values()].filter(
    (group) => !filtersActive || group.lanes.some((lane) => lane.totalCount > 0),
  );
  return (
    <div aria-busy={busy} aria-label="All factories overview" className="space-y-6" role="region">
      {visibleGroups.length === 0 ? (
        <p className="ui-sheet border-dashed px-6 py-12 text-center text-sm text-muted">
          {filtersActive ? "No matching sessions" : "No active factories available"}
        </p>
      ) : null}
      {visibleGroups.map(({ factory, lanes }) => {
        const headingId = `overview-factory-${factory.id}`;
        const stages = lanes.filter((lane) => lane.totalCount > 0);
        const showPipeline = new Set(lanes.map((lane) => lane.pipeline.id)).size > 1;
        return (
          <section aria-labelledby={headingId} key={factory.id}>
            <header className="mb-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="type-section-title [overflow-wrap:anywhere]" id={headingId}>
                  {factory.name}
                </h2>
              </div>
              <ButtonLink
                aria-label={`Open board for ${factory.name}`}
                className="ui-button min-h-11 shrink-0 border-border-control px-3 md:min-h-9"
                href={withFactoryQuery(workspaceBasePath(workspaceSlug), factory.id)}
              >
                Open board
              </ButtonLink>
            </header>
            <div className="ui-sheet divide-y divide-border">
              {stages.length === 0 ? (
                <p className="px-3.5 py-3 type-body text-muted">No unarchived sessions</p>
              ) : (
                stages.map((lane) => {
                  const key = pipelineLaneKey(lane);
                  const stageHeadingId = `overview-stage-${key}`;
                  const pipelineLabelId = `${stageHeadingId}-pipeline`;
                  return (
                    <section
                      aria-labelledby={
                        showPipeline ? `${stageHeadingId} ${pipelineLabelId}` : stageHeadingId
                      }
                      className="grid min-w-0 lg:grid-cols-[9rem_minmax(0,1fr)]"
                      data-pipeline-lane={key}
                      key={key}
                    >
                      <div className="flex items-baseline justify-between gap-2 border-b border-border bg-control-hover px-3.5 py-2.5 lg:border-e lg:border-b-0">
                        <div className="min-w-0 [overflow-wrap:anywhere]">
                          <h3
                            className="type-body font-semibold text-foreground"
                            id={stageHeadingId}
                          >
                            {lane.name}
                          </h3>
                          {showPipeline ? (
                            <span className="block text-xs text-muted" id={pipelineLabelId}>
                              {lane.pipeline.name}
                            </span>
                          ) : null}
                        </div>
                        <span className="shrink-0 text-xs tabular-nums text-muted">
                          {lane.totalCount}
                        </span>
                      </div>
                      <div className="min-w-0">{renderStage(lane)}</div>
                    </section>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
