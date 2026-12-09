import {
  ListSheetSkeleton,
  RouteLoadingPage,
  SectionSkeleton,
} from "@/components/ui/route-loading";

export default function MemoryLoading() {
  return (
    <RouteLoadingPage className="" label="Loading memory">
      <SectionSkeleton headingWidth="w-36">
        <ListSheetSkeleton rows={2} />
      </SectionSkeleton>
      <SectionSkeleton headingWidth="w-24">
        <ListSheetSkeleton rows={5} />
      </SectionSkeleton>
    </RouteLoadingPage>
  );
}
