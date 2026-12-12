import type { ComponentType } from "react";

import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

import type { OnboardingStepProps } from "./types";

/** Code-split loaders for each setup step, shared by the step renderer and preloads. */
export const onboardingStepLoaders = {
  github: () => import("./github-step"),
  repository: () => import("./repository-step"),
  pipeline: () => import("./pipeline-step"),
  linear: () => import("./linear-step"),
  sandbox: () => import("./sandbox-step"),
  runtime: () => import("./runtime-step"),
  verify: () => import("./verify-step"),
} satisfies Record<
  WorkspaceOnboardingStep,
  () => Promise<{ default: ComponentType<OnboardingStepProps> }>
>;

/**
 * Starts downloading a setup step's code before it renders, for example while
 * the workspace is being created, so the step appears without a loading state.
 */
export function preloadOnboardingStep(step: WorkspaceOnboardingStep) {
  void onboardingStepLoaders[step]().catch(() => {
    // Speculative preload failures must not surface as unhandled rejections;
    // the step's own loader retries and reports errors when it renders.
  });
}
