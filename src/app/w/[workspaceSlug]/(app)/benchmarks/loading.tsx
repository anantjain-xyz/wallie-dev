import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

/*
 * Shared by the catalog and the suite page: the filter row, the verdict, the
 * workflow strip and one table sheet, so the layout does not jump when the
 * data arrives.
 */
export default function LoadingBenchmarks() {
  return (
    <RouteLoadingPage label="Loading benchmarks" title="Benchmarks">
      <div className="space-y-8">
        <div className="flex flex-wrap gap-2 rounded-panel border border-(--panel-edge) bg-panel p-3 shadow-(--shadow-panel)">
          <SkeletonBlock className="h-9 w-60 rounded-full" />
          <SkeletonBlock className="h-9 w-16 rounded-full" />
          <SkeletonBlock className="h-9 w-24 rounded-full" />
          <SkeletonBlock className="h-9 w-20 rounded-full" />
        </div>
        <SkeletonBlock className="h-20 w-full rounded-panel" />
        <div className="space-y-4">
          <SkeletonBlock className="h-5 w-48" />
          <SkeletonBlock className="h-16 w-full rounded-panel" />
        </div>
        <div className="space-y-4">
          <SkeletonBlock className="h-5 w-32" />
          <div className="ui-sheet space-y-3 p-4 sm:p-5">
            <SkeletonBlock className="h-4 w-full" />
            <SkeletonBlock className="h-4 w-11/12" />
            <SkeletonBlock className="h-4 w-10/12" />
            <SkeletonBlock className="h-4 w-9/12" />
          </div>
        </div>
      </div>
    </RouteLoadingPage>
  );
}
