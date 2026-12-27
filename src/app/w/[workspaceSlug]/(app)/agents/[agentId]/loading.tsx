import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function AgentLoading() {
  return (
    <RouteLoadingPage label="Loading agent">
      <div className="ui-sheet px-4 py-3">
        <SkeletonBlock className="h-5 w-full max-w-lg" />
      </div>
      <div className="ui-sheet space-y-3 p-4 sm:p-5">
        <SkeletonBlock className="h-4 w-40" />
        <SkeletonBlock className="h-64 w-full" />
      </div>
    </RouteLoadingPage>
  );
}
