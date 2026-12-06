import { FILTER_BAR_CLASS } from "@/components/ui/filter-controls";
import { sessionsCanvasClass } from "@/features/sessions/components/sessions-workbench";
import { cn } from "@/lib/utils";

/** Shared geometry keeps the route fallback and loaded board in the same scroll mode. */
export const pipelineLayout = {
  page: cn(
    sessionsCanvasClass,
    "flex flex-col pipeline-wide:h-[calc(100svh-var(--shell-scroll-padding)-env(safe-area-inset-bottom))] pipeline-wide:min-h-0",
  ),
  emptyPage: "mx-auto w-full max-w-[1080px] px-4 pb-24 pt-8 sm:px-8 sm:pt-10",
  controlsArea:
    "shrink-0 px-4 pt-2 pb-2 sm:pb-1 pipeline-wide:px-8 pipeline-wide:pb-4 pipeline-wide:pt-10",
  // Phones drop the empty actions row (the shell owns the factory picker) and the title gap.
  header: "mb-1 items-center max-sm:[&>div:empty]:hidden sm:mb-3 pipeline-wide:mb-6",
  // Phones keep search and the status control on one borderless row.
  controls: cn(
    FILTER_BAR_CLASS,
    "items-end max-sm:border-0 max-sm:py-0 [@media(min-width:40rem)_and_(max-height:32rem)]:py-0.5",
  ),
  /** Lets an unfiltered, icon-only status control share the search row on phones. */
  searchInline: "max-sm:[&>form]:basis-56",
  searchFeedback: "min-h-5 pt-1 text-xs text-muted max-sm:min-h-0 max-sm:empty:pt-0",
  stageTabs: "shrink-0 pipeline-wide:hidden",
  stageStrip: "flex overflow-x-auto overscroll-x-contain border-y border-border",
  stageTab:
    "relative flex min-h-14 min-w-[5.5rem] max-w-[16rem] flex-[1_0_auto] flex-col items-start justify-center px-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
  board:
    "min-h-0 flex-1 pb-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pipeline-wide:overflow-auto pipeline-wide:overscroll-contain pipeline-wide:px-6 pipeline-wide:pb-12",
  grid: "pipeline-board grid w-full grid-cols-1 items-start gap-4 pipeline-wide:[grid-template-columns:repeat(var(--pipeline-stage-count),minmax(280px,1fr))]",
  // Below pipeline-wide the single lane runs edge to edge under the stage strip.
  lane: "ui-sheet min-w-0 flex-col pipeline-narrow:rounded-none pipeline-narrow:border-x-0 pipeline-narrow:border-t-0",
  // The stage strip already names the selected lane and its counts on phones.
  laneHeader: "border-b border-border px-3.5 py-3 pipeline-narrow:hidden",
  laneSummary: "mt-1 text-xs leading-[18px] text-muted",
  laneRow: "min-w-0 px-3.5 py-2.5 pipeline-narrow:px-4",
} as const;
