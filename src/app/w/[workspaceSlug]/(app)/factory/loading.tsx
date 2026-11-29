import { PageContainer } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function FactoryOverviewLoading() {
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <div className="space-y-6" data-route-loading="">
        <p className="sr-only" role="status">
          Loading factory overview
        </p>
        <div className="space-y-2">
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-9 w-56" />
          <SkeletonBlock className="h-4 w-full max-w-md" />
        </div>
        <div className="ui-sheet grid gap-4 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
          <SkeletonBlock className="h-20 w-full" />
          <SkeletonBlock className="h-20 w-full" />
          <SkeletonBlock className="h-20 w-full" />
          <SkeletonBlock className="h-20 w-full" />
        </div>
      </div>
    </PageContainer>
  );
}
