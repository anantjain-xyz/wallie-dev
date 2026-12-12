import {
  ListSheetSkeleton,
  RouteLoadingPage,
  SectionSkeleton,
} from "@/components/ui/route-loading";

export default function FactoryDefinitionLoading() {
  return (
    <RouteLoadingPage label="Loading Runtime & Releases" title="Runtime & Releases">
      <SectionSkeleton>
        <ListSheetSkeleton rows={3} />
      </SectionSkeleton>
      <SectionSkeleton>
        <ListSheetSkeleton rows={2} />
      </SectionSkeleton>
    </RouteLoadingPage>
  );
}
