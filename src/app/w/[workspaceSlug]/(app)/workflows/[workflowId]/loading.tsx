import { PAGE_WIDTH_WITH_NAV } from "@/components/ui/page-sections";
import { RouteLoadingPage, SectionSkeleton } from "@/components/ui/route-loading";

export default function WorkflowEditorLoading() {
  return (
    <RouteLoadingPage className={PAGE_WIDTH_WITH_NAV} label="Loading workflow">
      <SectionSkeleton headingWidth="w-48" />
      <SectionSkeleton headingWidth="w-32" />
    </RouteLoadingPage>
  );
}
