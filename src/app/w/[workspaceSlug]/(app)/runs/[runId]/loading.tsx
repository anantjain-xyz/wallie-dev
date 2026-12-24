import { PAGE_WIDTH_WITH_NAV } from "@/components/ui/page-sections";
import { RouteLoadingPage, SectionSkeleton } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default function RunDetailLoading() {
  return (
    <RouteLoadingPage className={cn("pt-5 sm:pt-10", PAGE_WIDTH_WITH_NAV)} label="Loading run">
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        {[0, 1, 2, 3].map((item) => (
          <div className="space-y-1.5" key={item}>
            <SkeletonBlock className="h-3 w-16" />
            <SkeletonBlock className="h-4 w-28" />
          </div>
        ))}
      </div>
      <SectionSkeleton headingWidth="w-28" />
      <SectionSkeleton headingWidth="w-36">
        <SkeletonBlock className="h-72 w-full rounded-panel" />
      </SectionSkeleton>
    </RouteLoadingPage>
  );
}
