import { RouteLoadingPage } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function ConnectorsLoading() {
  return (
    <RouteLoadingPage label="Loading connectors" title="Connectors">
      <div className="ui-sheet grid gap-4 p-4 sm:p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)]">
        <SkeletonBlock className="h-10 w-full max-w-xs" />
        <SkeletonBlock className="h-10 w-full" />
        <SkeletonBlock className="col-span-full h-24 w-full" />
      </div>
    </RouteLoadingPage>
  );
}
