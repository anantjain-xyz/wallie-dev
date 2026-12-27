import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function ScorersLoading() {
  return (
    <RouteLoadingPage label="Loading scorers">
      <div className="ui-sheet space-y-4 p-4 sm:p-5">
        <SkeletonBlock className="h-6 w-44" />
        <SkeletonBlock className="h-4 w-full max-w-80" />
      </div>
    </RouteLoadingPage>
  );
}
