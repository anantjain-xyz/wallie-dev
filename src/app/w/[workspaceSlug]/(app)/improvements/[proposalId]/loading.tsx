import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function ImprovementLoading() {
  return (
    <RouteLoadingPage className="" label="Loading improvement">
      <div className="ui-sheet space-y-3 p-5">
        <SkeletonBlock className="h-6 w-full max-w-xl" />
        <SkeletonBlock className="h-5 w-full max-w-96" />
      </div>
      <div className="ui-sheet space-y-3 p-5">
        <SkeletonBlock className="h-5 w-full" />
        <SkeletonBlock className="h-5 w-full max-w-lg" />
      </div>
    </RouteLoadingPage>
  );
}
