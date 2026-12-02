import { PageContainer } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";

export default function AgentsLoading() {
  return (
    <PageContainer className="space-y-5 pt-5 sm:pt-10">
      <p className="sr-only" role="status">
        Loading agents
      </p>
      <SkeletonBlock className="h-9 w-40" />
      <SkeletonBlock className="h-4 w-full max-w-md" />
      <div className="ui-sheet divide-y divide-border">
        {[0, 1, 2].map((row) => (
          <div className="space-y-2 px-4 py-4 sm:px-5" key={row}>
            <SkeletonBlock className="h-5 w-44" />
            <SkeletonBlock className="h-3 w-28" />
          </div>
        ))}
      </div>
    </PageContainer>
  );
}
