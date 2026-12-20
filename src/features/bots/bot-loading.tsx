import { SkeletonBlock } from "@/components/ui/skeleton";

/** The Wallie tab's loading state, shaped like the chat header and a short thread. */
export function BotLoadingSkeleton({ label }: { label: string }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-4 sm:px-8 sm:pt-8">
      <section aria-busy="true" aria-label={label} data-route-loading role="status">
        <div aria-hidden="true" className="space-y-6">
          <div className="flex items-start gap-3 border-b border-border pb-3">
            <SkeletonBlock className="size-7" />
            <div className="flex-1 space-y-2">
              <SkeletonBlock className="h-8 w-40" />
              <SkeletonBlock className="h-4 w-72 max-w-full" />
            </div>
          </div>
          <SkeletonBlock className="ms-auto h-10 w-2/3" />
          <div className="space-y-2">
            <SkeletonBlock className="h-4 w-11/12" />
            <SkeletonBlock className="h-4 w-9/12" />
            <SkeletonBlock className="h-4 w-10/12" />
          </div>
          <SkeletonBlock className="h-24 w-full" />
        </div>
      </section>
    </div>
  );
}
