import { SkeletonBlock } from "@/components/ui/skeleton";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import { cn } from "@/lib/utils";

// Close to each step's first render at desktop and phone widths, so the
// card does not jump when the step's code arrives. Long steps stop at about
// one screen of content.
const stepLoadingLayout = {
  github: { minHeight: "min-h-52 sm:min-h-28", panel: false },
  repository: { minHeight: "min-h-40", panel: false },
  pipeline: { minHeight: "min-h-[480px]", panel: true },
  linear: { minHeight: "min-h-36", panel: false },
  sandbox: { minHeight: "min-h-[440px]", panel: true },
  runtime: { minHeight: "min-h-[440px]", panel: true },
  verify: { minHeight: "min-h-72", panel: true },
} satisfies Record<WorkspaceOnboardingStep, { minHeight: string; panel: boolean }>;

/** Placeholder for a setup step's content inside the step card, while its code loads. */
export function StepLoading({ step }: { step: WorkspaceOnboardingStep }) {
  const layout = stepLoadingLayout[step];
  return (
    <div
      aria-busy="true"
      aria-label="Loading setup step…"
      className={cn("space-y-3", layout.minHeight)}
      data-step-loading={step}
      role="status"
    >
      <SkeletonBlock className="h-4 w-full max-w-md" />
      <SkeletonBlock className="h-4 w-7/12" />
      {layout.panel ? <SkeletonBlock className="!mt-5 h-36 w-full" /> : null}
      <SkeletonBlock className="!mt-5 h-11 w-40 rounded-full" />
    </div>
  );
}
