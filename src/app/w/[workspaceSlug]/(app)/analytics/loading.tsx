import { ControlsSkeleton, RouteLoadingPage, SectionSkeleton } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function AnalyticsLoading() {
  return (
    <RouteLoadingPage className="" label="Loading analytics" title="Analytics">
      <ControlsSkeleton widths={["w-36", "w-28", "w-28"]} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((tile) => (
          <div className="ui-sheet space-y-2 p-4" key={tile}>
            <SkeletonBlock className="h-3 w-20" />
            <SkeletonBlock className="h-7 w-16" />
          </div>
        ))}
      </div>
      <SectionSkeleton headingWidth="w-32">
        <SkeletonBlock className="h-56 w-full rounded-panel" />
      </SectionSkeleton>
      <SectionSkeleton headingWidth="w-52" />
    </RouteLoadingPage>
  );
}
