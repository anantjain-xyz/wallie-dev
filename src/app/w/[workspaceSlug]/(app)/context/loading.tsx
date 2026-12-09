import {
  ListSheetSkeleton,
  RouteLoadingPage,
  SectionSkeleton,
} from "@/components/ui/route-loading";

export default function ContextLoading() {
  return (
    <RouteLoadingPage label="Loading context">
      <SectionSkeleton headingWidth="w-24">
        <ListSheetSkeleton rows={5} />
      </SectionSkeleton>
    </RouteLoadingPage>
  );
}
