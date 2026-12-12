import { SkeletonBlock } from "@/components/ui/skeleton";

/**
 * Route fallback for workspace setup. Mirrors the setup page: the page title,
 * the thin step progress row, and one step card, so nothing jumps when the
 * page arrives.
 */
export function OnboardingLoading() {
  return (
    <div className="min-h-[100svh] bg-sheet text-foreground dark:bg-canvas">
      <main
        className="mx-auto w-full max-w-[944px] pb-[max(2rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.875rem,env(safe-area-inset-top))] sm:pl-[max(1.5rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] sm:pt-[max(1.5rem,env(safe-area-inset-top))]"
        id="main-content"
      >
        <section aria-busy="true" aria-label="Loading setup" data-route-loading role="status">
          <div aria-hidden="true">
            <div className="mb-2 flex min-h-12 items-start sm:mb-4">
              <SkeletonBlock className="mt-1.5 h-8 w-72 max-w-full" />
            </div>
            <div className="mb-4 flex min-h-12 items-center border-y border-border px-2">
              <SkeletonBlock className="h-4 w-36" />
            </div>
            <div className="ui-sheet min-w-0 space-y-3 px-4 py-4 sm:px-8 sm:py-6">
              <SkeletonBlock className="h-8 w-64 max-w-full sm:h-10" />
              <SkeletonBlock className="h-4 w-full max-w-lg" />
              <SkeletonBlock className="!mt-6 h-4 w-full max-w-md" />
              <SkeletonBlock className="h-4 w-7/12" />
              <SkeletonBlock className="!mt-5 h-11 w-40" />
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
