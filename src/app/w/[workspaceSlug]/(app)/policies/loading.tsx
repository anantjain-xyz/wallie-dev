import { RouteLoadingPage, SectionSkeleton } from "@/components/ui/route-loading";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function PoliciesLoading() {
  return (
    <RouteLoadingPage label="Loading policies" title="Policies">
      <SkeletonBlock className="h-14 w-full rounded-panel" />
      <SectionSkeleton headingWidth="w-36" />
      <SectionSkeleton headingWidth="w-36" />
      <SectionSkeleton headingWidth="w-44" />
    </RouteLoadingPage>
  );
}
