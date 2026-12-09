import type { ReactNode } from "react";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { SkeletonBlock } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Route-level `loading.tsx` shell. The `data-route-loading` marker keeps route
 * progress and the entrance animation waiting until the real page replaces it.
 * Pass `title` only when the loaded page always shows that exact heading;
 * otherwise a placeholder bar stands in for it.
 */
export function RouteLoadingPage({
  children,
  className = "pt-5 sm:pt-10",
  container: Container = PageContainer,
  label,
  title,
}: {
  children: ReactNode;
  className?: string;
  container?: (props: { children: ReactNode; className?: string }) => ReactNode;
  label: string;
  title?: string;
}) {
  return (
    <Container className={className}>
      <section data-route-loading aria-busy="true" aria-label={label} role="status">
        {title ? (
          <PageHeader className="mb-6" title={title} />
        ) : (
          <div aria-hidden="true" className="mb-6 space-y-2">
            <SkeletonBlock className="h-8 w-64 max-w-full" />
            <SkeletonBlock className="h-4 w-40" />
          </div>
        )}
        <div aria-hidden="true" className="space-y-6">
          {children}
        </div>
      </section>
    </Container>
  );
}

const rowWidths = ["w-7/12", "w-5/12", "w-8/12", "w-6/12", "w-9/12", "w-4/12"];

/** Toolbar row of filter/selector controls. */
export function ControlsSkeleton({ widths = ["w-36", "w-28"] }: { widths?: string[] }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {widths.map((width, index) => (
        <SkeletonBlock className={cn("h-11 md:h-9", width)} key={index} />
      ))}
    </div>
  );
}

/** A bordered sheet of list rows: title bar plus a shorter meta line. */
export function ListSheetSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="ui-sheet divide-y divide-border">
      {Array.from({ length: rows }, (_, row) => (
        <div className="space-y-2 px-4 py-3.5 sm:px-5" key={row}>
          <SkeletonBlock className={cn("h-4", rowWidths[row % rowWidths.length])} />
          <SkeletonBlock className="h-3 w-28" />
        </div>
      ))}
    </div>
  );
}

/** A section heading followed by a content sheet. */
export function SectionSkeleton({
  children,
  headingWidth = "w-40",
}: {
  children?: ReactNode;
  headingWidth?: string;
}) {
  return (
    <div className="space-y-3">
      <SkeletonBlock className={cn("h-6", headingWidth)} />
      {children ?? (
        <div className="ui-sheet space-y-3 p-4 sm:p-5">
          <SkeletonBlock className="h-4 w-full max-w-xl" />
          <SkeletonBlock className="h-4 w-9/12" />
          <SkeletonBlock className="h-4 w-6/12" />
        </div>
      )}
    </div>
  );
}
