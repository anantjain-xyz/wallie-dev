import { PageContainer } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function AgentLoading() {
  return (
    <PageContainer className="space-y-5 pt-5 sm:pt-10">
      <p className="sr-only" role="status">
        Loading agent
      </p>
      <SkeletonBlock className="h-4 w-28" />
      <SkeletonBlock className="h-9 w-64" />
      <div className="ui-sheet px-4 py-3">
        <SkeletonBlock className="h-5 w-full max-w-lg" />
      </div>
      <div className="ui-sheet space-y-3 p-4 sm:p-5">
        <SkeletonBlock className="h-4 w-40" />
        <SkeletonBlock className="h-64 w-full" />
      </div>
    </PageContainer>
  );
}
