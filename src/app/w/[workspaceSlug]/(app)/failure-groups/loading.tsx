import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function FailureGroupsLoading() {
  return (
    <RouteLoadingPage className="" label="Loading failure groups">
      <div className="ui-sheet space-y-4 p-5">
        <SkeletonBlock className="h-9 w-full max-w-xl" />
        <SkeletonBlock className="h-5 w-full max-w-96" />
        <SkeletonBlock className="h-5 w-full max-w-72" />
      </div>
    </RouteLoadingPage>
  );
}
