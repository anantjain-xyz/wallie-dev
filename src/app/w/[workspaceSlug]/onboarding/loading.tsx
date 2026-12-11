import { RouteLoadingPage, SectionSkeleton } from "@/components/ui/route-loading";

export default function WorkspaceOnboardingLoading() {
  return (
    <RouteLoadingPage label="Loading setup">
      <SectionSkeleton headingWidth="w-48" />
      <SectionSkeleton headingWidth="w-36" />
    </RouteLoadingPage>
  );
}
