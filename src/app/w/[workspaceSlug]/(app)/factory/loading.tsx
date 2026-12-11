import { PAGE_HEADER_TITLE_CLASS, PageContainer } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";

/** The loaded page's shape: one status sheet, then three short lists of tabs. */
const sectionRows = [2, 4, 2];

export default function FactoryOverviewLoading() {
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <div data-route-loading="">
        <p className="sr-only" role="status">
          Loading factory overview
        </p>
        <header className="mb-8 space-y-2 sm:mb-10">
          <h1 className={PAGE_HEADER_TITLE_CLASS}>Overview</h1>
          <SkeletonBlock className="h-5 w-full max-w-md" />
        </header>
        <div className="min-w-0 space-y-10">
          <div className="space-y-4">
            <SkeletonBlock className="h-6 w-40" />
            <div className="ui-sheet space-y-3 p-4 sm:p-5">
              <SkeletonBlock className="h-5 w-48" />
              <SkeletonBlock className="h-4 w-full max-w-lg" />
              <SkeletonBlock className="h-16 w-full" />
            </div>
          </div>
          {sectionRows.map((rows, section) => (
            <div className="space-y-4" key={section}>
              <SkeletonBlock className="h-6 w-36" />
              <div className="ui-sheet divide-y divide-border">
                {Array.from({ length: rows }, (_, row) => (
                  <div className="p-4" key={row}>
                    <SkeletonBlock className="h-4 w-full max-w-xl" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </PageContainer>
  );
}
