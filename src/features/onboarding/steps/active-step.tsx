"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { getOnboardingStepRailItems } from "@/features/onboarding/flow";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

import GitHubStep from "./github-step";
import { onboardingStepLoaders, preloadOnboardingStep } from "./step-loaders";
import { StepLoading } from "./step-loading";
import type { OnboardingStepProps } from "./types";

function createDeferredStep(step: WorkspaceOnboardingStep) {
  return dynamic(onboardingStepLoaders[step], {
    loading: () => <StepLoading step={step} />,
    ssr: step !== "pipeline",
  });
}

const deferredSteps = {
  // A new workspace opens setup on the GitHub step right after the create form
  // navigates here. Shipping it with the page avoids a second round trip and a
  // loading placeholder. A preload from the create form cannot help: the
  // bundler gives each route its own chunks for the same dynamic import.
  github: GitHubStep,
  repository: createDeferredStep("repository"),
  pipeline: createDeferredStep("pipeline"),
  linear: createDeferredStep("linear"),
  sandbox: createDeferredStep("sandbox"),
  runtime: createDeferredStep("runtime"),
  verify: createDeferredStep("verify"),
} satisfies Record<WorkspaceOnboardingStep, React.ComponentType<OnboardingStepProps>>;

export class StepErrorBoundary extends Component<
  {
    children: ReactNode;
    onRetry: () => void;
    step: WorkspaceOnboardingStep;
  },
  { error: Error | null }
> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Deferred onboarding step failed", { error, info, step: this.props.step });
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        className="min-h-[420px] rounded-content border border-danger/20 bg-danger-soft p-5"
        role="alert"
      >
        <h3 className="text-[14px] font-semibold text-danger">This setup step couldn’t load</h3>
        <Button
          className="ui-button mt-4"
          onClick={() => {
            this.setState({ error: null });
            this.props.onRetry();
          }}
          type="button"
        >
          Reload step
        </Button>
      </div>
    );
  }
}

type RailItems = ReturnType<typeof getOnboardingStepRailItems>;

export function nextPreloadableStep(
  step: WorkspaceOnboardingStep,
  items: RailItems,
): WorkspaceOnboardingStep | null {
  const activeIndex = items.findIndex((item) => item.id === step);
  return (
    items
      .slice(activeIndex + 1)
      .find((item) => item.displayState !== "blocked" && item.displayState !== "skipped")?.id ??
    null
  );
}

export function ActiveOnboardingStep(
  props: OnboardingStepProps & { items: RailItems; step: WorkspaceOnboardingStep },
) {
  return <ActiveOnboardingStepInner key={props.step} {...props} />;
}

function ActiveOnboardingStepInner({
  items,
  step,
  ...props
}: OnboardingStepProps & { items: RailItems; step: WorkspaceOnboardingStep }) {
  const [retryStep, setRetryStep] = useState<React.ComponentType<OnboardingStepProps> | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const ActiveStep = retryStep ?? deferredSteps[step];

  useEffect(() => {
    const nextStep = nextPreloadableStep(step, items);
    if (!nextStep) return;
    preloadOnboardingStep(nextStep);
  }, [items, step]);

  return (
    <StepErrorBoundary
      key={retryToken}
      onRetry={() => {
        setRetryStep(() => createDeferredStep(step));
        setRetryToken((token) => token + 1);
      }}
      step={step}
    >
      <ActiveStep {...props} />
    </StepErrorBoundary>
  );
}
