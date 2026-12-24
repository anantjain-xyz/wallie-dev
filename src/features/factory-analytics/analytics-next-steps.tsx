import { NextSteps } from "@/components/insights/lists";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";

import type { NextStepModel } from "./analytics-model";

/** "What to do next": the follow-ups the numbers above point to, most urgent first. */
export function AnalyticsNextSteps({ steps }: { steps: readonly NextStepModel[] }) {
  if (!steps.length) return null;
  return (
    <ContentSection
      description="The follow-ups the numbers above point to, most urgent first."
      headingId="next-steps-heading"
      id="next-steps"
      title="What to do next"
    >
      <div className="ui-sheet min-w-0">
        <NextSteps
          items={steps.map((step) => ({
            key: step.key,
            title: step.title,
            detail: step.detail,
            action: (
              <ButtonLink
                className="ui-button inline-flex h-8 items-center px-3 text-[13px] whitespace-nowrap"
                href={step.action.href}
                prefetch={false}
              >
                {step.action.label}
              </ButtonLink>
            ),
          }))}
        />
      </div>
    </ContentSection>
  );
}
