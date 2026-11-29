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
  controlsArea: "shrink-0 px-4 pt-2 pb-1 pipeline-wide:px-8 pipeline-wide:pb-4 pipeline-wide:pt-10",
  header: "mb-3 items-center sm:mb-3 pipeline-wide:mb-6",
  controls: cn(
    FILTER_BAR_CLASS,
    "items-end [@media(min-width:40rem)_and_(max-height:32rem)]:py-0.5",
  ),
  searchFeedback: "min-h-5 pt-1 text-xs text-muted",
  stageTabs: "shrink-0 px-4 pb-2 pipeline-wide:hidden",
  board:
    "min-h-0 flex-1 px-4 pb-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pipeline-wide:overflow-auto pipeline-wide:overscroll-contain pipeline-wide:px-6 pipeline-wide:pb-12",
  grid: "pipeline-board grid w-full grid-cols-1 items-start gap-4 pipeline-wide:[grid-template-columns:repeat(var(--pipeline-stage-count),minmax(280px,1fr))]",
  lane: "ui-sheet min-w-0 flex-col border-t-2 border-t-border-strong",
  laneHeader: "border-b border-border px-3.5 py-3",
  laneSummary: "mt-1 text-xs leading-[18px] text-muted",
  laneRow: "min-w-0 px-3.5 py-2.5",
} as const;
