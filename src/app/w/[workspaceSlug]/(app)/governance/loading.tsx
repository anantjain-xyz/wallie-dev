import {
  ListSheetSkeleton,
  RouteLoadingPage,
  SectionSkeleton,
} from "@/components/ui/route-loading";

export default function GovernanceLoading() {
  return (
    <RouteLoadingPage label="Loading access" title="Access">
      <SectionSkeleton headingWidth="w-44">
        <ListSheetSkeleton rows={3} />
      </SectionSkeleton>
      <SectionSkeleton headingWidth="w-44">
        <ListSheetSkeleton rows={3} />
      </SectionSkeleton>
      <SectionSkeleton headingWidth="w-28">
        <ListSheetSkeleton rows={2} />
      </SectionSkeleton>
    </RouteLoadingPage>
  );
}
