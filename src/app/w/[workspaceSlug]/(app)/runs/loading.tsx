import {
  ControlsSkeleton,
  ListSheetSkeleton,
  RouteLoadingPage,
} from "@/components/ui/route-loading";

export default function RunsLoading() {
  return (
    <RouteLoadingPage label="Loading runs" title="Runs">
      <ControlsSkeleton widths={["w-36", "w-28", "w-28", "w-24"]} />
      <ListSheetSkeleton rows={8} />
    </RouteLoadingPage>
  );
}
