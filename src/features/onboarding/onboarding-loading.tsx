import { SkeletonBlock } from "@/components/ui/skeleton";

/**
 * Route fallback for workspace setup. Mirrors the setup page: the page title,
 * the step list (a rail beside the card on lg, a progress row above it below
 * lg), and one step card, so nothing jumps when the page arrives.
 */
export function OnboardingLoading() {
  return (
    <div className="min-h-[100svh] bg-page text-foreground">
      <main
        className="mx-auto w-full max-w-[944px] lg:max-w-[1160px] pb-[max(2rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.875rem,env(safe-area-inset-top))] sm:pl-[max(1.5rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] sm:pt-[max(1.5rem,env(safe-area-inset-top))]"
        id="main-content"
        tabIndex={-1}
      >
        <section aria-busy="true" aria-label="Loading setup" data-route-loading role="status">
          <div aria-hidden="true">
            <div className="mb-2 flex min-h-12 items-start sm:mb-4">
              <SkeletonBlock className="mt-1.5 h-8 w-72 max-w-full" />
            </div>
            <div className="grid gap-y-4 lg:grid-cols-[184px_minmax(0,1fr)] lg:gap-x-8">
              <div className="flex min-h-[4.5rem] flex-col justify-center gap-2.5 rounded-panel border border-(--panel-edge) bg-panel px-3 shadow-(--shadow-panel) lg:hidden">
                <SkeletonBlock className="h-4 w-36" />
                <SkeletonBlock className="h-1 w-full" />
              </div>
              <div className="space-y-2.5 px-3 py-1.5 max-lg:hidden">
                {Array.from({ length: 7 }, (_, index) => (
                  <SkeletonBlock className="h-5 w-28" key={index} />
                ))}
              </div>
              <div className="ui-sheet min-w-0 space-y-3 px-4 py-4 sm:px-8 sm:py-6">
                <SkeletonBlock className="h-8 w-64 max-w-full sm:h-10" />
                <SkeletonBlock className="h-4 w-full max-w-lg" />
                <SkeletonBlock className="!mt-6 h-4 w-full max-w-md" />
                <SkeletonBlock className="h-4 w-7/12" />
                <SkeletonBlock className="!mt-5 h-11 w-40 rounded-full" />
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
