import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";

/*
 * Shared by the catalog and the suite page: the filter row, the verdict, the
 * workflow strip and one table sheet, so the layout does not jump when the
 * data arrives.
 */
export default function LoadingBenchmarks() {
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader className="mb-6 sm:mb-6" title="Benchmarks" />
      <div aria-busy="true" className="space-y-8" role="status">
        <span className="sr-only">Loading benchmarks…</span>
        <div className="flex flex-wrap gap-2 border-y border-border py-3">
          <SkeletonBlock className="h-9 w-60" />
          <SkeletonBlock className="h-9 w-16" />
          <SkeletonBlock className="h-9 w-24" />
          <SkeletonBlock className="h-9 w-20" />
        </div>
        <SkeletonBlock className="h-20 w-full" />
        <div className="space-y-4">
          <SkeletonBlock className="h-5 w-48" />
          <SkeletonBlock className="h-16 w-full" />
        </div>
        <div className="space-y-4">
          <SkeletonBlock className="h-5 w-32" />
          <div className="ui-sheet space-y-3 p-4 sm:p-5">
            <SkeletonBlock className="h-4 w-full" />
            <SkeletonBlock className="h-4 w-11/12" />
            <SkeletonBlock className="h-4 w-10/12" />
            <SkeletonBlock className="h-4 w-9/12" />
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
