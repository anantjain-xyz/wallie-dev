import { ListSheetSkeleton, RouteLoadingPage } from "@/components/ui/route-loading";

export default function AutomationsLoading() {
  return (
    <RouteLoadingPage label="Loading automations" title="Automations">
      <ListSheetSkeleton rows={3} />
    </RouteLoadingPage>
  );
}
