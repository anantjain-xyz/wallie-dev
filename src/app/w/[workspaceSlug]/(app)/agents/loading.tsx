import { ListSheetSkeleton, RouteLoadingPage } from "@/components/ui/route-loading";

export default function AgentsLoading() {
  return (
    <RouteLoadingPage label="Loading agents">
      <ListSheetSkeleton rows={3} />
    </RouteLoadingPage>
  );
}
