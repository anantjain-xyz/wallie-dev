import { PageContainer } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function ImprovementLoading() {
  return (
    <PageContainer className="space-y-5">
      <p className="sr-only" role="status">
        Loading improvement…
      </p>
      <SkeletonBlock className="h-4 w-32" />
      <SkeletonBlock className="h-9 w-full max-w-xl" />
      <SkeletonBlock className="h-9 w-full max-w-lg" />
      <div className="ui-sheet space-y-3 p-5">
        <SkeletonBlock className="h-6 w-full max-w-xl" />
        <SkeletonBlock className="h-5 w-full max-w-96" />
      </div>
      <div className="ui-sheet space-y-3 p-5">
        <SkeletonBlock className="h-5 w-full" />
        <SkeletonBlock className="h-5 w-full max-w-lg" />
      </div>
    </PageContainer>
  );
}
