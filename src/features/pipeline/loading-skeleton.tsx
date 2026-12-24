import type { CSSProperties } from "react";

import { PageHeader } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";
import { FILTER_CONTROL_CLASS, FILTER_SEARCH_CLASS } from "@/components/ui/filter-controls";
import { pipelineLayout } from "@/features/pipeline/layout";
import { cn } from "@/lib/utils";

const LANE_MIN_WIDTH_PX = 280;
const cardTitleWidths = ["w-10/12", "w-8/12", "w-11/12"];

function PipelineCardSkeleton({ index }: { index: number }) {
  return (
    <article className={pipelineLayout.laneRow}>
      <SkeletonBlock className={`h-4 ${cardTitleWidths[index % cardTitleWidths.length]}`} />
      <div className="mt-2 flex items-center justify-between gap-3">
        <SkeletonBlock className="h-4 w-28 max-w-1/2" />
        <SkeletonBlock className="h-3 w-20 max-w-1/3" />
      </div>
    </article>
  );
}

function PipelineLaneSkeleton({ index, mobileVisible }: { index: number; mobileVisible: boolean }) {
  return (
    <section
      className={cn(pipelineLayout.lane, mobileVisible ? "flex" : "hidden pipeline-wide:flex")}
    >
      <header className={pipelineLayout.laneHeader}>
        <div className="flex items-baseline justify-between gap-3">
          <SkeletonBlock className="h-[23px] w-24" />
          <SkeletonBlock className="h-3 w-5" />
        </div>
        <SkeletonBlock className="mt-1 h-4 w-8/12" />
      </header>

      <div className="divide-y divide-border">
        <PipelineCardSkeleton index={index} />
      </div>
    </section>
  );
}

export function PipelineLoadingSkeleton({
  showFactorySelector = true,
  stageCount = 3,
}: {
  showFactorySelector?: boolean;
  stageCount?: number;
}) {
  const lanes = Math.max(1, stageCount);

  return (
    <div className={pipelineLayout.page}>
      <section
        data-route-loading
        aria-busy="true"
        aria-label="Loading Sessions Board"
        className="flex min-h-0 flex-1 flex-col"
        role="status"
      >
        <div className={pipelineLayout.controlsArea}>
          <div aria-hidden="true">
            <PageHeader
              actions={
                showFactorySelector ? (
                  <SkeletonBlock className={cn(FILTER_CONTROL_CLASS, "w-36 pointer-coarse:h-11")} />
                ) : undefined
              }
              actionsRightOnDesktop
              className={pipelineLayout.header}
              title={
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <SkeletonBlock className="h-8 w-28" />
                  <div className="flex min-h-11 items-center sm:min-h-9 pointer-coarse:min-h-11">
                    <SkeletonBlock className="h-8 w-[108px]" />
                  </div>
                </div>
              }
              titleAsChild
            />
          </div>

          <div aria-hidden="true" className={pipelineLayout.controls}>
            <div className={cn(FILTER_SEARCH_CLASS, "max-w-[44rem] max-sm:basis-56")}>
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <SkeletonBlock
                  className={cn(FILTER_CONTROL_CLASS, "min-w-0 flex-1 pointer-coarse:h-11")}
                />
                <SkeletonBlock
                  className={cn(FILTER_CONTROL_CLASS, "w-16 shrink-0 pointer-coarse:h-11")}
                />
              </div>
            </div>
            <SkeletonBlock
              className={cn(FILTER_CONTROL_CLASS, "w-28 max-sm:w-11 pointer-coarse:h-11")}
            />
          </div>
          <div aria-hidden="true" className={pipelineLayout.searchFeedback} />
        </div>

        <div aria-hidden="true" className={pipelineLayout.stageTabs}>
          <div className={pipelineLayout.stageStrip}>
            <div className={pipelineLayout.stageTrack}>
              {Array.from({ length: lanes }, (_, index) => (
                <div key={index} className={cn(pipelineLayout.stageTab, "gap-1")}>
                  <SkeletonBlock className="h-4 w-14" />
                  <SkeletonBlock className="h-3 w-16" />
                </div>
              ))}
            </div>
          </div>
        </div>

        <div aria-hidden="true" className={pipelineLayout.board}>
          <div
            className={pipelineLayout.grid}
            style={
              {
                "--pipeline-lane-min": `${LANE_MIN_WIDTH_PX}px`,
                "--pipeline-stage-count": lanes,
              } as CSSProperties
            }
          >
            {Array.from({ length: lanes }, (_, index) => (
              <PipelineLaneSkeleton key={index} index={index} mobileVisible={index === 0} />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
