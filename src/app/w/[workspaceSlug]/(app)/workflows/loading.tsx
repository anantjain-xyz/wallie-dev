import {
  ControlsSkeleton,
  ListSheetSkeleton,
  RouteLoadingPage,
} from "@/components/ui/route-loading";

export default function WorkflowsLoading() {
  return (
    <RouteLoadingPage label="Loading workflows" title="Workflows">
      <ControlsSkeleton widths={["w-36", "w-full max-w-80"]} />
      <ListSheetSkeleton rows={4} />
    </RouteLoadingPage>
  );
}
