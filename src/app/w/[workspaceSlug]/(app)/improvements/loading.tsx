import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function ImprovementsLoading() {
  return (
    <RouteLoadingPage className="" label="Loading improvements">
      <div className="ui-sheet space-y-4 p-5">
        <SkeletonBlock className="h-6 w-full max-w-xl" />
        <SkeletonBlock className="h-5 w-full max-w-96" />
      </div>
    </RouteLoadingPage>
  );
}
